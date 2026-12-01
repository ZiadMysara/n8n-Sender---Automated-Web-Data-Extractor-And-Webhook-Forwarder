// Content Script Proxy
// Runs inside the target website tab to execute authenticated same-origin requests,
// scan session/CSRF tokens, and extract live DOM tables/elements.

if (!window.__N8N_SENDER_PROXY_LOADED__) {
  window.__N8N_SENDER_PROXY_LOADED__ = true;

  let capturedToken = null;
  let authConfig = {
    csrfHeaderNames: ['x-csrf-token', 'x-xsrf-token', 'csrf-token'],
    userIdHeaderNames: ['x-user-id', 'x-account-id'],
    tokenRegex: '^[a-zA-Z0-9_-]{16,128}$',
    storageKeyRegex: 'csrf|xsrf|token'
  };

  console.log('%c[n8n Sender Proxy] active', 'color: #ff6d5a; font-weight: bold;', location.href);

  function bgLog(level, message, data = null) {
    const prefix = '[n8n Sender Proxy]';
    if (level === 'error') {
      console.error(prefix, message, data || '');
    } else if (level === 'warn') {
      console.warn(prefix, message, data || '');
    } else {
      console.log(prefix, message, data || '');
    }

    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
      if (typeof chrome.runtime.sendMessage !== 'function') return;

      chrome.runtime.sendMessage(
        { action: 'LOG', level, message, data },
        () => {
          try {
            void chrome.runtime.lastError;
          } catch (_) {}
        }
      );
    } catch (_) {
      // Extension context may be invalidated during reload; ignore safely
    }
  }

  function extractToken(value, source = 'unknown') {
    if (!value) return null;

    const str = String(value).trim();
    const exactRegex = new RegExp(authConfig.tokenRegex || '^[a-zA-Z0-9_-]{16,128}$');

    if (exactRegex.test(str)) {
      bgLog('info', `CSRF token candidate found from ${source}`, {
        prefix: str.slice(0, 6) + '...'
      });
      return str;
    }

    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (new RegExp(authConfig.storageKeyRegex || 'csrf|xsrf|token', 'i').test(k)) {
            if (typeof v === 'string' && exactRegex.test(v.trim())) {
              return v.trim();
            }
          }
        }
      }
    } catch (_) {
      // Not JSON
    }

    return null;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;

    if (event.data && event.data.type === 'N8N_SENDER_CSRF_TOKEN') {
      capturedToken = event.data.token;

      bgLog('info', 'CSRF token captured via MAIN world bridge', {
        source: event.data.source,
        tokenPrefix: String(capturedToken).slice(0, 6) + '...'
      });

      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
        chrome.runtime.sendMessage(
          {
            action: 'CSRF_CAPTURED',
            token: capturedToken,
            source: event.data.source
          },
          () => {
            try {
              void chrome.runtime.lastError;
            } catch (_) {}
          }
        );
      } catch (_) {}
    }
  });

  function scanCsrfToken() {
    if (capturedToken) {
      return capturedToken;
    }

    const keyPattern = new RegExp(authConfig.storageKeyRegex || 'csrf|xsrf|token', 'i');

    // 1. Scan <meta> tags
    try {
      const metas = document.querySelectorAll('meta');
      for (const meta of metas) {
        const name = (
          meta.getAttribute('name') ||
          meta.getAttribute('property') ||
          ''
        ).toLowerCase();
        if (keyPattern.test(name)) {
          const token = extractToken(meta.content, `meta:${name}`);
          if (token) return token;
        }
      }
    } catch (e) {
      bgLog('warn', 'Meta CSRF scan failed', e.message);
    }

    // 2. Scan hidden <input> fields
    try {
      const inputs = document.querySelectorAll('input[type="hidden"]');
      for (const input of inputs) {
        const name = (input.name || input.id || '').toLowerCase();
        if (keyPattern.test(name)) {
          const token = extractToken(input.value, `hidden:${name}`);
          if (token) return token;
        }
      }
    } catch (e) {
      bgLog('warn', 'Hidden input CSRF scan failed', e.message);
    }

    // 3. Scan localStorage and sessionStorage
    try {
      const storages = [
        ['localStorage', window.localStorage],
        ['sessionStorage', window.sessionStorage]
      ];

      for (const [storageName, storage] of storages) {
        if (!storage) continue;
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (keyPattern.test(key)) {
            const token = extractToken(storage.getItem(key), `${storageName}:${key}`);
            if (token) return token;
          }
        }
      }
    } catch (e) {
      bgLog('warn', 'Web storage CSRF scan failed', e.message);
    }

    // 4. Scan document.cookie
    try {
      const cookies = (document.cookie || '').split(';');
      for (const entry of cookies) {
        const [rawName, ...rest] = entry.split('=');
        const name = (rawName || '').trim();
        if (keyPattern.test(name)) {
          const val = decodeURIComponent(rest.join('=').trim());
          const token = extractToken(val, `cookie:${name}`);
          if (token) return token;
        }
      }
    } catch (e) {
      bgLog('warn', 'Cookie CSRF scan failed', e.message);
    }

    // 5. Scan inline scripts for common CSRF assignments
    try {
      const scripts = document.querySelectorAll('script:not([src])');
      const inlinePattern = /csrf[_-]?token['":\s=]+['"]([a-zA-Z0-9_-]{16,128})['"]/i;
      for (const script of Array.from(scripts).slice(0, 150)) {
        const match = (script.textContent || '').match(inlinePattern);
        if (match && match[1]) {
          return match[1];
        }
      }
    } catch (_) {}

    return null;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function handleFetchRequest(options) {
    const {
      url,
      method = 'GET',
      body = null,
      csrfToken = null,
      userId = null,
      responseType = 'json',
      extraHeaders = {}
    } = options || {};

    if (!url) {
      throw new Error('FETCH_REQUEST missing url');
    }

    const fullUrl = url.startsWith('http')
      ? url
      : new URL(url, window.location.origin).href;

    const headers = {
      Accept:
        responseType === 'blob'
          ? 'application/octet-stream, */*'
          : 'application/json, text/plain, */*',
      'X-Requested-With': 'XMLHttpRequest'
    };

    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
    }

    if (csrfToken) {
      const csrfHeaders = authConfig.csrfHeaderNames || ['x-csrf-token'];
      for (const headerName of csrfHeaders) {
        headers[headerName] = csrfToken;
      }
    }

    if (userId) {
      const userHeaders = authConfig.userIdHeaderNames || ['x-user-id'];
      if (userHeaders[0]) {
        headers[userHeaders[0]] = userId;
      }
    }

    for (const [key, value] of Object.entries(extraHeaders || {})) {
      headers[key] = value;
    }

    const fetchOptions = {
      method,
      headers,
      credentials: 'include'
    };

    if (body && method !== 'GET' && method !== 'HEAD') {
      fetchOptions.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    const response = await fetch(fullUrl, fetchOptions);

    if (!response.ok) {
      let errorText = '';
      try {
        errorText = await response.text();
      } catch (_) {}
      throw new Error(
        `HTTP ${response.status} ${response.statusText} - ${errorText.slice(0, 300)}`
      );
    }

    const contentType = response.headers.get('content-type') || '';

    if (responseType === 'blob') {
      const blob = await response.blob();
      const base64 = await blobToBase64(blob);
      return {
        success: true,
        base64,
        size: blob.size,
        mimeType: blob.type || contentType || 'application/octet-stream'
      };
    }

    const text = await response.text();
    let data = text;
    if (responseType === 'json' || contentType.includes('application/json')) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = text;
      }
    }

    return {
      success: true,
      data,
      status: response.status,
      contentType
    };
  }

  function extractDomData({ tableSelector = 'table', itemSelector = '', fields = {} } = {}) {
    const rows = [];

    // Mode A: Custom item + field CSS selector mapping
    if (itemSelector && fields && Object.keys(fields).length > 0) {
      const items = document.querySelectorAll(itemSelector);
      items.forEach((itemEl) => {
        const record = {};
        for (const [fieldName, selector] of Object.entries(fields)) {
          const target = selector ? itemEl.querySelector(selector) : itemEl;
          record[fieldName] = target ? target.textContent.trim() : '';
        }
        if (Object.values(record).some((v) => v !== '')) {
          rows.push(record);
        }
      });

      return {
        success: true,
        rows,
        pageUrl: location.href,
        pageTitle: document.title
      };
    }

    // Mode B: HTML <table> extraction
    const table = document.querySelector(tableSelector);
    if (!table) {
      return {
        success: false,
        error: `No HTML table matched selector "${tableSelector}" on ${location.href}`
      };
    }

    const headerCells = Array.from(table.querySelectorAll('thead th, tr:first-child th'));
    const headers = headerCells.map((th, idx) => {
      const clean = th.textContent.trim().replace(/\s+/g, ' ');
      return clean || `column_${idx + 1}`;
    });

    const bodyRows = table.querySelectorAll('tbody tr');
    const trList =
      bodyRows.length > 0
        ? Array.from(bodyRows)
        : Array.from(table.querySelectorAll('tr')).slice(headerCells.length > 0 ? 1 : 0);

    for (const tr of trList) {
      const cells = Array.from(tr.querySelectorAll('td, th'));
      if (cells.length === 0) continue;

      const rowObj = {};
      cells.forEach((cell, idx) => {
        const key = headers[idx] || `column_${idx + 1}`;
        rowObj[key] = cell.textContent.trim().replace(/\s+/g, ' ');
      });

      if (Object.values(rowObj).some((val) => val !== '')) {
        rows.push(rowObj);
      }
    }

    return {
      success: true,
      rows,
      pageUrl: location.href,
      pageTitle: document.title
    };
  }

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (!request || !request.action) return false;

    if (request.action === 'SET_AUTH_CONFIG') {
      if (request.authConfig && typeof request.authConfig === 'object') {
        authConfig = { ...authConfig, ...request.authConfig };
      }
      sendResponse({ success: true });
      return false;
    }

    if (request.action === 'PING') {
      sendResponse({
        success: true,
        loaded: true,
        url: location.href,
        title: document.title,
        time: new Date().toISOString(),
        capturedToken: Boolean(capturedToken || scanCsrfToken())
      });
      return false;
    }

    if (request.action === 'GET_CSRF_SCAN') {
      const token = scanCsrfToken();
      if (token) capturedToken = token;
      sendResponse({
        success: true,
        token,
        capturedToken: Boolean(token),
        url: location.href
      });
      return false;
    }

    if (request.action === 'EXTRACT_DOM_DATA') {
      try {
        const result = extractDomData(request.data || {});
        sendResponse(result);
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
      return false;
    }

    if (request.action === 'FETCH_REQUEST') {
      handleFetchRequest(request.data)
        .then((result) => sendResponse(result))
        .catch((error) => {
          bgLog('error', 'FETCH_REQUEST failed', error.message);
          sendResponse({
            success: false,
            error: error.message
          });
        });
      return true;
    }

    return false;
  });

  bgLog('info', 'n8n Sender Proxy ready');
}
