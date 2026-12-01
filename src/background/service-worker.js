import { CONFIG } from '../config.js';
import { toolRegistry } from '../modules/registry.js';
import { CONSTANTS } from '../shared/constants.js';
import { StorageManager } from '../shared/storage.js';
import { Downloader } from './downloader.js';
import { Scheduler } from './scheduler.js';
import { Logger } from '../shared/logger.js';

const logger = new Logger('ServiceWorker');

let memoryAuth = {};
let cachedTargetBaseUrl = CONFIG.targetSite.baseUrl;

// Keep cachedTargetBaseUrl synced if runtime overrides change
StorageManager.getEffectiveSettings()
  .then((s) => {
    cachedTargetBaseUrl = s.targetBaseUrl || CONFIG.targetSite.baseUrl;
  })
  .catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[CONSTANTS.STORAGE_KEYS.RUNTIME_OVERRIDES]) {
    const nextOverrides = changes[CONSTANTS.STORAGE_KEYS.RUNTIME_OVERRIDES].newValue || {};
    cachedTargetBaseUrl = nextOverrides.targetBaseUrl || CONFIG.targetSite.baseUrl;
  }
});

function cleanObject(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([_, value]) => value !== undefined)
  );
}

function normalizeOriginPrefix(urlStr) {
  return String(urlStr || '').trim().replace(/\/+$/, '');
}

function isConfiguredTargetUrl(url) {
  if (!url) return false;
  const targetPrefix = normalizeOriginPrefix(cachedTargetBaseUrl || CONFIG.targetSite.baseUrl);
  if (targetPrefix && url.startsWith(targetPrefix)) {
    return true;
  }
  return Boolean(toolRegistry.getToolByUrl(url));
}

async function saveAuth(data, source) {
  try {
    const clean = cleanObject({
      ...data,
      csrfSource: source,
      csrfCapturedAt: Date.now()
    });

    memoryAuth = { ...memoryAuth, ...clean };
    await chrome.storage.session.set(clean);

    logger.info('Captured session auth metadata', {
      source,
      hasToken: Boolean(clean.csrfToken),
      userId: clean.userId || null
    });
  } catch (error) {
    logger.warn('saveAuth failed', error.message);
  }
}

async function saveFilePath(filePath, fullUrl, source) {
  try {
    const clean = cleanObject({
      capturedFilePath: filePath,
      capturedFileUrl: fullUrl,
      capturedFileAt: Date.now(),
      capturedFileSource: source
    });

    await chrome.storage.session.set(clean);
    logger.info('Captured export file path', { source, filePath });
  } catch (error) {
    logger.warn('saveFilePath failed', error.message);
  }
}

async function saveLog(level, source, message, data = null) {
  try {
    const stored = await chrome.storage.local.get([CONSTANTS.STORAGE_KEYS.DEBUG_LOGS]);
    const logs = stored[CONSTANTS.STORAGE_KEYS.DEBUG_LOGS] || [];

    logs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
      data
    });

    if (logs.length > 500) {
      logs.length = 500;
    }

    await chrome.storage.local.set({ [CONSTANTS.STORAGE_KEYS.DEBUG_LOGS]: logs });
  } catch (_) {
    // Ignore storage write errors during logging
  }
}

async function saveToolStatus(toolId, statusData) {
  try {
    const stored = await chrome.storage.local.get([CONSTANTS.STORAGE_KEYS.TOOL_STATUSES]);
    const statuses = stored[CONSTANTS.STORAGE_KEYS.TOOL_STATUSES] || {};

    statuses[toolId] = {
      ...(statuses[toolId] || {}),
      ...statusData,
      toolId,
      updatedAt: Date.now()
    };

    await chrome.storage.local.set({ [CONSTANTS.STORAGE_KEYS.TOOL_STATUSES]: statuses });
  } catch (error) {
    logger.warn('saveToolStatus failed', error.message);
  }
}

// Intercept outgoing headers on the configured target site to auto-capture CSRF / user headers
try {
  const csrfHeadersLower = (CONFIG.auth.csrfHeaderNames || []).map((h) => h.toLowerCase());
  const userHeadersLower = (CONFIG.auth.userIdHeaderNames || []).map((h) => h.toLowerCase());

  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      try {
        if (!details.url || !isConfiguredTargetUrl(details.url)) return;
        if (!details.requestHeaders) return;

        let csrfToken = null;
        let userId = null;

        for (const header of details.requestHeaders) {
          const name = (header.name || '').toLowerCase();
          if (csrfHeadersLower.includes(name) && header.value) {
            csrfToken = header.value;
          }
          if (userHeadersLower.includes(name) && header.value) {
            userId = header.value;
          }
        }

        if (csrfToken || userId) {
          saveAuth(
            {
              csrfToken: csrfToken || undefined,
              userId: userId || undefined
            },
            'webRequest'
          );
        }
      } catch (error) {
        logger.warn('webRequest header inspection error', error.message);
      }
    },
    { urls: ['http://*/*', 'https://*/*'] },
    ['requestHeaders', 'extraHeaders']
  );
} catch (error) {
  logger.error('Failed to register webRequest header listener', error);
}

// Intercept file download URLs on the configured target site
try {
  const pathHint = CONFIG.auth.fileDownloadPathHint || '/api/files/download';

  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      try {
        if (!details.url || !isConfiguredTargetUrl(details.url)) return;
        const url = new URL(details.url);
        if (url.pathname.includes(pathHint)) {
          const filePath = url.searchParams.get('filePath');
          if (filePath) {
            saveFilePath(filePath, details.url, 'webRequest-download');
          }
        }
      } catch (_) {}
    },
    { urls: ['http://*/*', 'https://*/*'] },
    []
  );
} catch (error) {
  logger.error('Failed to register webRequest file URL listener', error);
}

// Auto-inject proxy + token bridge when a tab matching targetSite finishes loading
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab?.url && isConfiguredTargetUrl(tab.url)) {
    ensureContentScript(tabId).catch(() => {});
  }
});

const scheduler = new Scheduler((pipelineId, options) => {
  handleExtraction(pipelineId, options).catch((error) => {
    logger.error('Scheduled extraction failed', error);
  });
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function notify(title, message) {
  try {
    const notificationOptions = {
      type: 'basic',
      title,
      message,
      priority: 1
    };

    if (chrome?.runtime?.getURL) {
      notificationOptions.iconUrl = chrome.runtime.getURL('icons/icon128.png');
    }

    chrome.notifications.create(notificationOptions, () => {
      void chrome.runtime.lastError;
    });
  } catch (_) {}
}

chrome.runtime.onInstalled.addListener(async () => {
  logger.info(`${CONFIG.app.name} installed`);
  await restoreSchedules();
  await initializeDefaultSchedules();
});

async function restoreSchedules() {
  try {
    const schedules = await StorageManager.get(CONSTANTS.STORAGE_KEYS.SCHEDULES, {});

    for (const [pipelineId, cfg] of Object.entries(schedules)) {
      if (cfg.enabled && cfg.time) {
        const [hours, minutes] = String(cfg.time).split(':').map(Number);
        const now = new Date();
        const scheduledTime = new Date();
        scheduledTime.setHours(hours || 0, minutes || 0, 0, 0);

        if (scheduledTime <= now) {
          scheduledTime.setDate(scheduledTime.getDate() + 1);
        }

        const alarmName = `schedule_${pipelineId}`;
        const existingAlarm = await chrome.alarms.get(alarmName);
        if (!existingAlarm) {
          await chrome.alarms.create(alarmName, {
            when: scheduledTime.getTime(),
            periodInMinutes: 24 * 60
          });
        }
      }
    }
  } catch (error) {
    logger.error('Failed to restore schedules', error);
  }
}

async function initializeDefaultSchedules() {
  try {
    const tools = toolRegistry.getAllTools();
    const currentSchedules = await StorageManager.get(CONSTANTS.STORAGE_KEYS.SCHEDULES, {});

    for (const tool of tools) {
      if (tool.defaultSchedule?.enabled && !currentSchedules[tool.id]) {
        await scheduler.addSchedule(tool.id, tool.defaultSchedule.time, true);
      }
    }
  } catch (error) {
    logger.error('Failed to initialize default schedules', error);
  }
}

chrome.alarms.create('schedule-maintenance', { periodInMinutes: 15 });

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'schedule-maintenance') {
    await restoreSchedules();
    await initializeDefaultSchedules();
    return;
  }

  if (alarm.name.startsWith('schedule_')) {
    const pipelineId = alarm.name.replace('schedule_', '');
    logger.info('Scheduled pipeline triggered', { pipelineId });
    saveLog('info', 'Scheduler', `Scheduled pipeline triggered: ${pipelineId}`);

    handleExtraction(pipelineId, { scheduled: true }).catch((error) => {
      logger.error('Scheduled extraction failed', error);
    });
  }
});

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (!request || !request.action) return false;

  switch (request.action) {
    case 'LOG': {
      const level = request.level || 'info';
      saveLog(level, 'ContentScript', request.message || '', request.data).catch(() => {});
      sendResponse({ success: true });
      return false;
    }

    case 'CSRF_CAPTURED': {
      saveAuth(
        {
          csrfToken: request.token,
          userId: request.userId || undefined
        },
        request.source || 'bridge'
      );
      sendResponse({ success: true });
      return false;
    }

    case 'FILE_PATH_CAPTURED': {
      saveFilePath(request.filePath, request.fullUrl, request.source || 'bridge');
      sendResponse({ success: true });
      return false;
    }

    case 'GET_AUTH': {
      chrome.storage.session
        .get(['csrfToken', 'userId', 'csrfCapturedAt', 'csrfSource'])
        .then((data) => {
          sendResponse({
            success: true,
            auth: { ...data, memoryAuth }
          });
        })
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'GET_TOOLS': {
      sendResponse({ success: true, tools: toolRegistry.getAllTools() });
      return false;
    }

    case 'GET_SETTINGS': {
      StorageManager.getEffectiveSettings()
        .then((settings) => sendResponse({ success: true, settings, configDefaults: CONFIG }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'SAVE_RUNTIME_OVERRIDES': {
      StorageManager.saveRuntimeOverrides(request.overrides || {})
        .then(() => StorageManager.getEffectiveSettings())
        .then((settings) => sendResponse({ success: true, settings }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'RESET_RUNTIME_OVERRIDES': {
      StorageManager.clearRuntimeOverrides()
        .then(() => StorageManager.getEffectiveSettings())
        .then((settings) => sendResponse({ success: true, settings }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'TEST_WEBHOOK': {
      sendWebhookTestPing(request.webhookUrl)
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'TEST_CONNECTION': {
      handleTestConnection(request.toolId)
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'EXTRACT_REPORT': {
      handleExtraction(request.toolId, request.filters || {})
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'ADD_SCHEDULE': {
      scheduler
        .addSchedule(request.toolId, request.time)
        .then((result) => {
          restoreSchedules();
          sendResponse(result);
        })
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'REMOVE_SCHEDULE': {
      scheduler
        .removeSchedule(request.toolId)
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'GET_SCHEDULES': {
      scheduler
        .getAllSchedules()
        .then((schedules) => sendResponse({ success: true, schedules }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'GET_HISTORY': {
      StorageManager.getExtractionHistory()
        .then((history) => sendResponse({ success: true, history }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'GET_TOOL_STATUSES': {
      chrome.storage.local
        .get([CONSTANTS.STORAGE_KEYS.TOOL_STATUSES])
        .then((data) => {
          sendResponse({
            success: true,
            statuses: data[CONSTANTS.STORAGE_KEYS.TOOL_STATUSES] || {}
          });
        })
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'UPDATE_TOOL_STATUS': {
      saveToolStatus(request.toolId, request.data)
        .then(() => sendResponse({ success: true }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'GET_LOGS': {
      chrome.storage.local
        .get([CONSTANTS.STORAGE_KEYS.DEBUG_LOGS])
        .then((data) => {
          sendResponse({
            success: true,
            logs: data[CONSTANTS.STORAGE_KEYS.DEBUG_LOGS] || []
          });
        })
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'CLEAR_LOGS': {
      chrome.storage.local
        .set({ [CONSTANTS.STORAGE_KEYS.DEBUG_LOGS]: [] })
        .then(() => sendResponse({ success: true }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    case 'TEST_CONNECTION_STATUS': {
      testConnectionStatus()
        .then((result) => sendResponse({ success: true, result }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    default:
      return false;
  }
});

async function testConnectionStatus() {
  const results = [];
  const settings = await StorageManager.getEffectiveSettings();
  const targetPrefix = normalizeOriginPrefix(settings.targetBaseUrl);

  try {
    results.push({ name: 'Service Worker', status: 'ok', message: 'Running' });

    const tabs = await chrome.tabs.query({});
    const targetTab = tabs.find((t) => t.url && t.url.startsWith(targetPrefix));

    if (targetTab) {
      results.push({
        name: 'Target Tab',
        status: 'ok',
        message: `Open (Tab ${targetTab.id})`
      });

      try {
        await ensureContentScript(targetTab.id);
        const pingResponse = await sendMessageToTab(targetTab.id, { action: 'PING' }, 5000);
        if (pingResponse?.success) {
          results.push({
            name: 'Content Proxy',
            status: 'ok',
            message: pingResponse.capturedToken ? 'Active + CSRF ready' : 'Active'
          });
        } else {
          results.push({
            name: 'Content Proxy',
            status: 'warn',
            message: 'Ready on next action'
          });
        }
      } catch (_) {
        results.push({
          name: 'Content Proxy',
          status: 'warn',
          message: 'Will inject on extraction'
        });
      }

      const session = await chrome.storage.session.get(['csrfToken', 'csrfCapturedAt']);
      if (session.csrfToken) {
        const age = Math.round((Date.now() - session.csrfCapturedAt) / 1000);
        results.push({
          name: 'CSRF Token',
          status: 'ok',
          message: `Captured (${age}s ago)`
        });
      } else {
        results.push({
          name: 'CSRF Token',
          status: CONFIG.auth.requireCsrfToken ? 'warn' : 'ok',
          message: CONFIG.auth.requireCsrfToken
            ? 'Interact with target page once'
            : 'Optional (session cookies active)'
        });
      }
    } else {
      results.push({
        name: 'Target Tab',
        status: 'error',
        message: `Open ${settings.targetBaseUrl} first`
      });
    }

    results.push({
      name: 'n8n Webhook',
      status: settings.webhookUrl ? 'ok' : 'error',
      message: settings.webhookUrl
        ? new URL(settings.webhookUrl).host
        : 'Missing webhookUrl in src/config.js'
    });

    const schedules = await StorageManager.get(CONSTANTS.STORAGE_KEYS.SCHEDULES, {});
    const scheduleCount = Object.keys(schedules).length;
    results.push({
      name: 'Active Schedules',
      status: scheduleCount > 0 ? 'ok' : 'warn',
      message: `${scheduleCount} scheduled pipeline(s)`
    });
  } catch (error) {
    results.push({
      name: 'Diagnostics Error',
      status: 'error',
      message: error.message
    });
  }

  return results;
}

async function handleTestConnection(toolId) {
  const tool = toolRegistry.getTool(toolId);
  const proxy = await getProxy(tool.metadata.matchUrl);
  const ping = await proxy.ping();
  const result = await tool.testConnection(proxy);
  return { success: true, ping, result };
}

function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeTextForMatch(text) {
  let value = String(text || '');
  for (let i = 0; i < 2; i++) {
    try {
      if (value.includes('%')) value = decodeURIComponent(value);
    } catch (_) {}
  }
  return value.replace(/\+/g, ' ').toLowerCase();
}

function candidateMatchesMarker(candidate, marker) {
  if (!marker) return true;
  return normalizeTextForMatch(candidate).includes(normalizeTextForMatch(marker));
}

function toAbsoluteUrl(url, baseOrigin) {
  if (!url) return null;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  return new URL(url, baseOrigin || CONFIG.targetSite.baseUrl).href;
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function downloadCandidatesWithRetry(
  candidates,
  fileName,
  reportDate,
  downloadFolder,
  baseOrigin,
  maxAttempts = 5
) {
  const safeDate = reportDate || getLocalDateString();
  const relativePath = `${downloadFolder}/${safeDate}/${fileName}`;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    for (const candidate of candidates) {
      const url = toAbsoluteUrl(candidate, baseOrigin);
      if (!url) continue;

      try {
        await Downloader.downloadUrl(url, relativePath);
        return true;
      } catch (error) {
        lastError = error;
        logger.warn('Local browser download attempt failed', {
          attempt,
          fileName,
          error: error.message
        });
      }
    }

    if (attempt < maxAttempts) {
      await sleep(2000);
    }
  }

  throw lastError || new Error('All local download attempts failed');
}

async function handleExtraction(toolId, filters = {}) {
  try {
    logger.info('=== Pipeline execution started ===', { toolId, filters });
    saveLog('info', 'ServiceWorker', 'Pipeline execution started', { toolId, filters });

    await saveToolStatus(toolId, {
      status: 'extracting',
      lastRunStart: Date.now(),
      lastError: null
    });

    const settings = await StorageManager.getEffectiveSettings();
    const tool = toolRegistry.getTool(toolId);
    const proxy = await getProxy(tool.metadata.matchUrl, settings.targetBaseUrl);

    const ping = await proxy.ping();
    logger.info('Target tab proxy connected', { tabUrl: ping?.url });

    const result = await tool.extract(proxy, filters);
    const reportDate = result.reportDate || getLocalDateString();
    const downloadFolder = tool.config?.downloadFolder || 'Exports';
    const webhookUrl = tool.config?.webhookUrl || settings.webhookUrl;

    // 1. Optional Local Copy Download
    if (settings.saveLocalCopy) {
      if (result.deliveryMode === 'file-url' && result.downloadCandidates?.length) {
        let candidates = result.downloadCandidates;
        if (result.reportMarker) {
          candidates = candidates.filter((c) => candidateMatchesMarker(c, result.reportMarker));
        }
        if (!candidates.length) {
          throw new Error('No download candidate matched the expected report marker.');
        }

        await downloadCandidatesWithRetry(
          candidates,
          result.fileName,
          reportDate,
          downloadFolder,
          settings.targetBaseUrl
        );
      } else if (result.textContent !== undefined) {
        await Downloader.downloadText(
          result.fileName,
          result.textContent,
          result.mimeType || 'application/json',
          `${downloadFolder}/${reportDate}`
        );
      } else if (result.fileData) {
        await Downloader.downloadBase64(
          result.fileName,
          result.fileData,
          result.mimeType || 'application/octet-stream',
          `${downloadFolder}/${reportDate}`
        );
      }
    }

    // 2. Forward Extracted Data / File to n8n Webhook
    let webhookSummary = null;
    if (webhookUrl) {
      webhookSummary = await forwardToN8nWebhook({
        proxy,
        tool,
        result,
        webhookUrl,
        settings,
        reportDate
      });
    } else {
      logger.warn('No webhookUrl configured; skipped n8n delivery');
      saveLog('warn', 'Webhook', 'Skipped n8n delivery (no webhookUrl configured)');
    }

    await StorageManager.addExtractionLog(toolId, 'success', {
      reportDate,
      fileName: result.fileName,
      webhookDelivered: Boolean(webhookSummary?.success),
      webhookStatus: webhookSummary?.status || null
    });

    await saveToolStatus(toolId, {
      status: 'success',
      lastRun: Date.now(),
      lastResult: {
        fileName: result.fileName,
        reportDate,
        webhookDelivered: Boolean(webhookSummary?.success)
      },
      lastError: null
    });

    notify('n8n Sender — Complete', `${tool.metadata.name} sent to n8n successfully`);
    saveLog('info', 'ServiceWorker', 'Pipeline completed & sent to n8n', {
      toolId,
      fileName: result.fileName,
      webhookStatus: webhookSummary?.status || null
    });

    return {
      success: true,
      result: {
        ...result,
        textContent: undefined,
        fileData: undefined,
        webhook: webhookSummary
      }
    };
  } catch (error) {
    logger.error('=== Pipeline execution failed ===', error);
    saveLog('error', 'ServiceWorker', 'Pipeline execution failed', {
      toolId,
      error: error.message
    });

    await saveToolStatus(toolId, {
      status: 'error',
      lastRun: Date.now(),
      lastError: error.message
    });

    await StorageManager.addExtractionLog(toolId, 'error', { error: error.message });
    notify('n8n Sender — Failed', error.message);
    throw error;
  }
}

async function forwardToN8nWebhook({
  proxy,
  tool,
  result,
  webhookUrl,
  settings,
  reportDate
}) {
  saveLog('info', 'Webhook', 'Forwarding extracted data to n8n webhook', {
    pipelineId: tool.metadata.id,
    webhookUrl,
    fileName: result.fileName
  });

  const headers = {
    ...(CONFIG.n8n.customHeaders || {}),
    'X-Pipeline-Id': tool.metadata.id,
    'X-Pipeline-Type': tool.metadata.type,
    'X-Report-Date': reportDate,
    'X-File-Name': result.fileName || '',
    'X-Extracted-At': new Date().toISOString()
  };

  if (settings.authHeaderName && settings.authHeaderValue) {
    headers[settings.authHeaderName] = settings.authHeaderValue;
  }

  let bodyToSend = null;

  if (result.deliveryMode === 'file-url') {
    const candidate = result.downloadCandidates?.[0];
    if (!candidate) {
      throw new Error('No file URL candidate available to forward to n8n');
    }

    const absoluteFileUrl = toAbsoluteUrl(candidate, settings.targetBaseUrl);
    let csrfToken = null;
    let userId = null;
    try {
      const session = await chrome.storage.session.get(['csrfToken', 'userId']);
      csrfToken = session.csrfToken || null;
      userId = session.userId || null;
    } catch (_) {}

    const fileFetch = await proxy.fetch({
      url: absoluteFileUrl,
      method: 'GET',
      csrfToken,
      userId,
      responseType: 'blob',
      timeoutMs: 120000
    });

    if (!fileFetch?.success || !fileFetch.base64) {
      throw new Error(fileFetch?.error || 'Failed to read exported file for n8n forwarding');
    }

    const bytes = base64ToUint8Array(fileFetch.base64);
    const mimeType = result.mimeType || fileFetch.mimeType || 'application/octet-stream';
    headers['Content-Type'] = mimeType;
    bodyToSend = new Blob([bytes], { type: mimeType });
  } else {
    headers['Content-Type'] = 'application/json';
    bodyToSend = JSON.stringify(result.webhookPayload ?? { data: result.textContent });
  }

  const maxRetries = CONFIG.n8n.maxRetries || 3;
  const retryDelay = CONFIG.n8n.retryDelayMs || 2000;
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(webhookUrl, {
        method: CONFIG.n8n.method || 'POST',
        headers,
        body: bodyToSend
      });

      const responseText = await response.text();
      let responseData = responseText;
      try {
        responseData = responseText ? JSON.parse(responseText) : null;
      } catch (_) {}

      if (!response.ok) {
        throw new Error(`n8n webhook HTTP ${response.status}: ${responseText.slice(0, 200)}`);
      }

      saveLog('info', 'Webhook', 'n8n webhook delivery succeeded', {
        status: response.status,
        attempt
      });

      await saveToolStatus(tool.metadata.id, {
        lastWebhookStatus: 'success',
        lastWebhookAt: Date.now()
      });

      return {
        success: true,
        status: response.status,
        data: responseData
      };
    } catch (error) {
      lastError = error;
      logger.warn(`Webhook attempt ${attempt}/${maxRetries} failed`, error.message);
      if (attempt < maxRetries) {
        await sleep(retryDelay);
      }
    }
  }

  const errMsg = lastError?.message || 'All n8n webhook delivery attempts failed';
  saveLog('error', 'Webhook', 'n8n webhook delivery failed', { error: errMsg });

  await saveToolStatus(tool.metadata.id, {
    lastWebhookStatus: 'error',
    lastWebhookError: errMsg,
    lastWebhookAt: Date.now()
  });

  throw new Error(errMsg);
}

async function sendWebhookTestPing(customWebhookUrl) {
  const settings = await StorageManager.getEffectiveSettings();
  const targetWebhook = customWebhookUrl || settings.webhookUrl;

  if (!targetWebhook) {
    throw new Error('No n8n Webhook URL configured');
  }

  const headers = {
    ...(CONFIG.n8n.customHeaders || {}),
    'Content-Type': 'application/json',
    'X-Pipeline-Id': 'test_ping',
    'X-Extracted-At': new Date().toISOString()
  };

  if (settings.authHeaderName && settings.authHeaderValue) {
    headers[settings.authHeaderName] = settings.authHeaderValue;
  }

  const response = await fetch(targetWebhook, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      event: 'n8n_sender_test_ping',
      source: CONFIG.app.name,
      version: CONFIG.app.version,
      timestamp: new Date().toISOString(),
      message: 'Test ping from n8n Sender Chrome Extension'
    })
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  saveLog('info', 'Webhook', 'Test webhook ping succeeded', {
    webhookUrl: targetWebhook,
    status: response.status
  });

  return {
    success: true,
    status: response.status,
    response: text.slice(0, 300)
  };
}

function sendToFrame(tabId, message, timeoutMs, frameId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for content proxy response'));
    }, timeoutMs);

    const options = frameId !== undefined ? { frameId } : {};

    chrome.tabs.sendMessage(tabId, message, options, (response) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

async function sendMessageToTab(tabId, message, timeoutMs = 30000) {
  try {
    return await sendToFrame(tabId, message, timeoutMs, 0);
  } catch (_) {
    return await sendToFrame(tabId, message, timeoutMs, undefined);
  }
}

async function ensureContentScript(tabId) {
  try {
    const pong = await sendMessageToTab(tabId, { action: 'PING' }, 3000);
    if (pong?.success) {
      await sendMessageToTab(
        tabId,
        { action: 'SET_AUTH_CONFIG', authConfig: CONFIG.auth },
        3000
      ).catch(() => {});
      return true;
    }
  } catch (_) {
    // Not injected yet; proceed with script injection
  }

  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    files: ['src/content/web-proxy.js']
  });

  // Pass auth configuration into MAIN world before loading token-bridge.js
  await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [0] },
      world: 'MAIN',
      func: (cfg) => {
        window.__N8N_SENDER_AUTH_CONFIG__ = cfg;
      },
      args: [CONFIG.auth]
    })
    .catch(() => {});

  await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [0] },
      world: 'MAIN',
      files: ['src/content/token-bridge.js']
    })
    .catch(() => {});

  await sleep(300);

  await sendMessageToTab(
    tabId,
    { action: 'SET_AUTH_CONFIG', authConfig: CONFIG.auth },
    5000
  ).catch(() => {});

  const pong = await sendMessageToTab(tabId, { action: 'PING' }, 5000);
  if (pong?.success) {
    return true;
  }

  throw new Error(
    'Content proxy did not respond. Reload the extension and refresh the target webpage.'
  );
}

async function getProxy(urlPattern, targetBaseOverride) {
  const settings = await StorageManager.getEffectiveSettings();
  const basePrefix = normalizeOriginPrefix(targetBaseOverride || settings.targetBaseUrl);

  const tabs = await chrome.tabs.query({});
  const targetTab = tabs.find(
    (tab) =>
      tab.url &&
      (tab.url.startsWith(basePrefix) ||
        (urlPattern && toolRegistry._matchUrl(tab.url, urlPattern)))
  );

  if (!targetTab) {
    throw new Error(
      `Target website tab is not open. Open ${basePrefix} in Chrome first.`
    );
  }

  await ensureContentScript(targetTab.id);

  return {
    tabId: targetTab.id,

    async ping() {
      return await sendMessageToTab(targetTab.id, { action: 'PING' }, 10000);
    },

    async fetch(options) {
      const timeoutMs = options.timeoutMs || 60000;
      const response = await sendMessageToTab(
        targetTab.id,
        { action: 'FETCH_REQUEST', data: options },
        timeoutMs
      );

      if (!response) {
        throw new Error('Empty response from content proxy');
      }
      return response;
    },

    async extractDomData(options) {
      return await sendMessageToTab(
        targetTab.id,
        { action: 'EXTRACT_DOM_DATA', data: options },
        30000
      );
    },

    async getCsrfTokenScan() {
      const response = await sendMessageToTab(
        targetTab.id,
        { action: 'GET_CSRF_SCAN' },
        15000
      );
      return response?.token || null;
    }
  };
}
