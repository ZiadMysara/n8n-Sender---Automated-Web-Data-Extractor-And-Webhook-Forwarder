import { Logger } from '../shared/logger.js';

const logger = new Logger('Popup');

const toolsList = document.getElementById('toolsList');
const historyList = document.getElementById('historyList');
const activeTargetUrl = document.getElementById('activeTargetUrl');
const activeWebhookUrl = document.getElementById('activeWebhookUrl');

const scheduleModal = document.getElementById('scheduleModal');
const scheduleTime = document.getElementById('scheduleTime');
const closeModal = document.getElementById('closeModal');
const cancelSchedule = document.getElementById('cancelSchedule');
const saveSchedule = document.getElementById('saveSchedule');
const removeScheduleBtn = document.getElementById('removeScheduleBtn');

const settingsBtn = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsModal = document.getElementById('closeSettingsModal');
const overrideTargetUrl = document.getElementById('overrideTargetUrl');
const overrideWebhookUrl = document.getElementById('overrideWebhookUrl');
const overrideSaveLocal = document.getElementById('overrideSaveLocal');
const testWebhookBtn = document.getElementById('testWebhookBtn');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const resetSettingsBtn = document.getElementById('resetSettingsBtn');
const webhookTestResult = document.getElementById('webhookTestResult');

const dashboardBtn = document.getElementById('dashboardBtn');
const testConnectionBtn = document.getElementById('testConnectionBtn');
const connectionStatus = document.getElementById('connectionStatus');

let currentToolId = null;
let toolStatuses = {};
let currentSettings = null;

document.addEventListener('DOMContentLoaded', async () => {
  await loadSettingsBanner();
  await loadTools();
  await loadHistory();
  await loadToolStatuses();
  setupEventListeners();
  setupStorageListener();
});

function setupEventListeners() {
  closeModal.addEventListener('click', () => scheduleModal.classList.add('hidden'));
  cancelSchedule.addEventListener('click', () => scheduleModal.classList.add('hidden'));
  saveSchedule.addEventListener('click', handleSaveSchedule);
  removeScheduleBtn.addEventListener('click', handleRemoveSchedule);

  settingsBtn.addEventListener('click', openSettingsModal);
  closeSettingsModal.addEventListener('click', () => settingsModal.classList.add('hidden'));
  testWebhookBtn.addEventListener('click', handleTestWebhook);
  saveSettingsBtn.addEventListener('click', handleSaveSettings);
  resetSettingsBtn.addEventListener('click', handleResetSettings);

  dashboardBtn.addEventListener('click', () => {
    chrome.tabs.create({
      url: chrome.runtime.getURL('src/popup/dashboard.html')
    });
  });

  testConnectionBtn.addEventListener('click', testConnection);
}

function setupStorageListener() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.toolStatuses) {
      toolStatuses = changes.toolStatuses.newValue || {};
      updateAllStatusUI();
    }
  });
}

async function loadSettingsBanner() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'GET_SETTINGS' });
    if (response?.success) {
      currentSettings = response.settings;
      activeTargetUrl.textContent = currentSettings.targetBaseUrl || 'Not configured';
      activeTargetUrl.title = currentSettings.targetBaseUrl || '';
      activeWebhookUrl.textContent = currentSettings.webhookUrl || 'Not configured';
      activeWebhookUrl.title = currentSettings.webhookUrl || '';
    }
  } catch (error) {
    logger.warn('Failed to load active settings', error);
  }
}

async function openSettingsModal() {
  webhookTestResult.textContent = '';
  await loadSettingsBanner();
  if (currentSettings) {
    overrideTargetUrl.value = currentSettings.targetBaseUrl || '';
    overrideWebhookUrl.value = currentSettings.webhookUrl || '';
    overrideSaveLocal.checked = Boolean(currentSettings.saveLocalCopy);
  }
  settingsModal.classList.remove('hidden');
}

async function handleTestWebhook() {
  testWebhookBtn.disabled = true;
  webhookTestResult.style.color = '#ffd400';
  webhookTestResult.textContent = 'Sending test ping to n8n webhook...';

  try {
    const response = await chrome.runtime.sendMessage({
      action: 'TEST_WEBHOOK',
      webhookUrl: overrideWebhookUrl.value.trim()
    });

    if (response?.success) {
      webhookTestResult.style.color = '#00ba7c';
      webhookTestResult.textContent = `✓ Webhook responded (HTTP ${response.status})`;
    } else {
      throw new Error(response?.error || 'Webhook ping failed');
    }
  } catch (error) {
    webhookTestResult.style.color = '#f4212e';
    webhookTestResult.textContent = `✗ ${error.message}`;
  } finally {
    testWebhookBtn.disabled = false;
  }
}

async function handleSaveSettings() {
  try {
    const overrides = {
      targetBaseUrl: overrideTargetUrl.value.trim(),
      webhookUrl: overrideWebhookUrl.value.trim(),
      saveLocalCopy: overrideSaveLocal.checked
    };

    const response = await chrome.runtime.sendMessage({
      action: 'SAVE_RUNTIME_OVERRIDES',
      overrides
    });

    if (response?.success) {
      await loadSettingsBanner();
      settingsModal.classList.add('hidden');
    }
  } catch (error) {
    webhookTestResult.style.color = '#f4212e';
    webhookTestResult.textContent = `Failed to save: ${error.message}`;
  }
}

async function handleResetSettings() {
  try {
    const response = await chrome.runtime.sendMessage({
      action: 'RESET_RUNTIME_OVERRIDES'
    });
    if (response?.success) {
      await loadSettingsBanner();
      overrideTargetUrl.value = currentSettings.targetBaseUrl || '';
      overrideWebhookUrl.value = currentSettings.webhookUrl || '';
      overrideSaveLocal.checked = Boolean(currentSettings.saveLocalCopy);
      webhookTestResult.style.color = '#00ba7c';
      webhookTestResult.textContent = 'Restored defaults from src/config.js';
    }
  } catch (error) {
    webhookTestResult.style.color = '#f4212e';
    webhookTestResult.textContent = error.message;
  }
}

async function loadTools() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'GET_TOOLS' });
    renderTools(response.tools);
  } catch (error) {
    logger.error('Failed to load pipelines', error);
    toolsList.innerHTML = '<p class="empty-state">Failed to load pipelines</p>';
  }
}

async function loadToolStatuses() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'GET_TOOL_STATUSES' });
    if (response?.success) {
      toolStatuses = response.statuses || {};
      updateAllStatusUI();
    }
  } catch (error) {
    logger.warn('Failed to load pipeline statuses', error);
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text ?? '');
  return div.innerHTML;
}

function renderTools(tools) {
  if (!tools || tools.length === 0) {
    toolsList.innerHTML =
      '<p class="empty-state">No pipelines enabled in src/config.js</p>';
    return;
  }

  toolsList.innerHTML = tools
    .map(
      (tool) => `
    <div class="tool-card" data-tool-id="${escapeHtml(tool.id)}">
      <div class="tool-header">
        <div class="tool-info">
          <div class="tool-icon">${escapeHtml(tool.icon)}</div>
          <div class="tool-details">
            <div class="tool-title-row">
              <h3>${escapeHtml(tool.name)}</h3>
              <span class="type-badge">${escapeHtml(tool.type)}</span>
            </div>
            <p>${escapeHtml(tool.description)}</p>
          </div>
        </div>
        <div class="tool-actions">
          <button class="btn btn-secondary btn-sm btn-schedule" title="Schedule daily delivery">
            📅
          </button>
          <button class="btn btn-primary btn-sm btn-extract">
            Send
          </button>
        </div>
      </div>
      <div class="tool-status" data-tool-id="${escapeHtml(tool.id)}">
        <span class="status-indicator"></span>
        <span class="status-text">Ready</span>
      </div>
    </div>
  `
    )
    .join('');

  document.querySelectorAll('.btn-extract').forEach((btn, index) => {
    btn.addEventListener('click', () => handleExtract(tools[index].id, btn));
  });

  document.querySelectorAll('.btn-schedule').forEach((btn, index) => {
    btn.addEventListener('click', () => handleOpenSchedule(tools[index].id));
  });

  updateAllStatusUI();
}

async function handleExtract(toolId, button) {
  try {
    button.disabled = true;
    button.innerHTML = '<span class="loading"></span> Sending...';
    updateToolStatusUI(toolId, 'extracting', 'Extracting & sending to n8n...');

    const response = await chrome.runtime.sendMessage({
      action: 'EXTRACT_REPORT',
      toolId
    });

    if (response?.success) {
      button.innerHTML = '✓ Sent';
      setTimeout(() => {
        button.innerHTML = 'Send';
        button.disabled = false;
      }, 2000);
      await loadHistory();
    } else {
      throw new Error(response?.error || 'Pipeline failed');
    }
  } catch (error) {
    logger.error('Pipeline execution failed', error);
    button.innerHTML = '⚠️ Retry';
    button.disabled = false;
    setTimeout(() => {
      button.innerHTML = 'Send';
    }, 3000);
  }
}

function handleOpenSchedule(toolId) {
  currentToolId = toolId;
  const existing = toolStatuses[toolId]?.scheduledTime;
  if (existing) {
    scheduleTime.value = existing;
  }
  scheduleModal.classList.remove('hidden');
}

async function handleSaveSchedule() {
  try {
    const time = scheduleTime.value;
    if (!time) return;

    const response = await chrome.runtime.sendMessage({
      action: 'ADD_SCHEDULE',
      toolId: currentToolId,
      time
    });

    if (response?.success) {
      await chrome.runtime.sendMessage({
        action: 'UPDATE_TOOL_STATUS',
        toolId: currentToolId,
        data: { scheduled: true, scheduledTime: time }
      });

      updateToolStatusUI(currentToolId, 'scheduled', `Scheduled daily at ${time}`);
      scheduleModal.classList.add('hidden');
    } else {
      throw new Error(response?.error || 'Failed to save schedule');
    }
  } catch (error) {
    logger.error('Failed to save schedule', error);
    alert('Failed to save schedule: ' + error.message);
  }
}

async function handleRemoveSchedule() {
  try {
    await chrome.runtime.sendMessage({
      action: 'REMOVE_SCHEDULE',
      toolId: currentToolId
    });

    await chrome.runtime.sendMessage({
      action: 'UPDATE_TOOL_STATUS',
      toolId: currentToolId,
      data: { scheduled: false, scheduledTime: null }
    });

    updateToolStatusUI(currentToolId, 'ready', 'Ready');
    scheduleModal.classList.add('hidden');
  } catch (error) {
    logger.error('Failed to remove schedule', error);
  }
}

function updateAllStatusUI() {
  for (const toolId of Object.keys(toolStatuses)) {
    const s = toolStatuses[toolId];
    if (!s) continue;

    let text = 'Ready';
    let statusKey = s.status || 'ready';

    if (s.status === 'extracting') {
      text = 'Extracting & sending to n8n...';
    } else if (s.status === 'success' && s.lastRun) {
      const time = new Date(s.lastRun).toLocaleTimeString();
      const hookTag = s.lastWebhookStatus === 'success' ? ' • n8n ✓' : '';
      text = `✓ Sent ${time}${hookTag}`;
    } else if (s.status === 'error' && s.lastError) {
      text = `⚠️ ${s.lastError.slice(0, 48)}`;
    }

    if (s.scheduled && s.scheduledTime && statusKey !== 'extracting') {
      text += ` • 📅 ${s.scheduledTime}`;
      if (statusKey === 'ready') statusKey = 'scheduled';
    }

    updateToolStatusUI(toolId, statusKey, text);
  }
}

function updateToolStatusUI(toolId, status, text) {
  const card = document.querySelector(`.tool-card[data-tool-id="${toolId}"]`);
  if (!card) return;

  const statusContainer = card.querySelector('.tool-status');
  if (!statusContainer) return;

  const indicator = statusContainer.querySelector('.status-indicator');
  const statusText = statusContainer.querySelector('.status-text');

  indicator.className = 'status-indicator';
  if (status === 'success') indicator.classList.add('success');
  else if (status === 'error') indicator.classList.add('error');
  else if (status === 'scheduled' || status === 'extracting') indicator.classList.add('scheduled');

  statusText.textContent = text;
}

async function loadHistory() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'GET_HISTORY' });
    renderHistory(response.history);
  } catch (error) {
    logger.error('Failed to load history', error);
    historyList.innerHTML = '<p class="empty-state">Failed to load history</p>';
  }
}

function renderHistory(history) {
  if (!history || history.length === 0) {
    historyList.innerHTML = '<p class="empty-state">No deliveries yet</p>';
    return;
  }

  historyList.innerHTML = history
    .slice(0, 10)
    .map((item) => {
      const time = new Date(item.timestamp).toLocaleString();
      const isOk = item.status === 'success';
      const statusIcon = isOk ? '✓' : '✗';
      const statusClass = isOk ? 'ok' : 'fail';
      const name = String(item.pipelineId || item.reportId || 'pipeline')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (l) => l.toUpperCase());

      return `
        <div class="history-item">
          <div class="history-info">
            <span class="history-name">${escapeHtml(name)}</span>
            <span class="history-time">${escapeHtml(time)}</span>
          </div>
          <span class="history-status ${statusClass}">${statusIcon}</span>
        </div>
      `;
    })
    .join('');
}

async function testConnection() {
  testConnectionBtn.disabled = true;
  testConnectionBtn.innerHTML = '🔄 Checking...';
  connectionStatus.innerHTML = '<span style="color: #ffd400;">⏳ Running diagnostics...</span>';

  try {
    const response = await chrome.runtime.sendMessage({
      action: 'TEST_CONNECTION_STATUS'
    });

    if (response?.success) {
      connectionStatus.innerHTML = response.result
        .map((r) => {
          const icon = r.status === 'ok' ? '✅' : r.status === 'warn' ? '⚠️' : '❌';
          const color =
            r.status === 'ok' ? '#00ba7c' : r.status === 'warn' ? '#ffd400' : '#f4212e';
          return `
            <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #2f3336;">
              <span>${icon} ${escapeHtml(r.name)}</span>
              <span style="color: ${color}; font-size: 11px;">${escapeHtml(r.message)}</span>
            </div>
          `;
        })
        .join('');
    } else {
      connectionStatus.innerHTML = `<span style="color: #f4212e;">Error: ${escapeHtml(
        response?.error || 'Unknown error'
      )}</span>`;
    }
  } catch (error) {
    connectionStatus.innerHTML = `<span style="color: #f4212e;">Error: ${escapeHtml(
      error.message
    )}</span>`;
  } finally {
    testConnectionBtn.disabled = false;
    testConnectionBtn.innerHTML = '🔍 Check Status';
  }
}
