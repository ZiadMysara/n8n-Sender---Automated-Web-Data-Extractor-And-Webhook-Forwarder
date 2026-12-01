// MAIN-world Token Bridge
// Observes outgoing same-page fetch/XHR headers and standard global/storage
// locations to capture CSRF tokens automatically without manual user setup.

(function () {
  if (window.__N8N_SENDER_TOKEN_BRIDGE__) {
    return;
  }
  window.__N8N_SENDER_TOKEN_BRIDGE__ = true;

  const runtimeCfg = window.__N8N_SENDER_AUTH_CONFIG__ || {};
  const headerNames = (
    runtimeCfg.csrfHeaderNames || ['x-csrf-token', 'x-xsrf-token', 'csrf-token']
  ).map((h) => String(h).toLowerCase());
  const tokenRegex = new RegExp(runtimeCfg.tokenRegex || '^[a-zA-Z0-9_-]{16,128}$');
  const storageKeyRegex = new RegExp(runtimeCfg.storageKeyRegex || 'csrf|xsrf|token', 'i');
  const windowVarNames = runtimeCfg.windowVarNames || [
    'csrfToken',
    '_csrf',
    '__CSRF_TOKEN__',
    'XSRF_TOKEN'
  ];

  function extractToken(value) {
    if (!value) return null;
    const str = String(value).trim();
    if (tokenRegex.test(str)) return str;
    return null;
  }

  function emit(token, source) {
    const cleanToken = extractToken(token);
    if (!cleanToken) return;

    window.postMessage(
      {
        type: 'N8N_SENDER_CSRF_TOKEN',
        token: cleanToken,
        source
      },
      '*'
    );
  }

  function scanStorage(storage, storageName) {
    try {
      if (!storage) return;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (storageKeyRegex.test(key)) {
          emit(storage.getItem(key), `${storageName}:${key}`);
        }
      }
    } catch (_) {}
  }

  scanStorage(window.localStorage, 'localStorage');
  scanStorage(window.sessionStorage, 'sessionStorage');

  try {
    for (const varName of windowVarNames) {
      if (window[varName]) {
        emit(window[varName], `window.${varName}`);
      }
    }
  } catch (_) {}

  // Observe window.fetch headers
  try {
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = function (input, init) {
        try {
          let headers = null;
          if (init && init.headers) {
            headers = new Headers(init.headers);
          } else if (input instanceof Request) {
            headers = input.headers;
          }
          if (headers) {
            for (const hName of headerNames) {
              const val = headers.get(hName);
              if (val) {
                emit(val, `fetch:${hName}`);
                break;
              }
            }
          }
        } catch (_) {}
        return originalFetch.apply(this, arguments);
      };
    }
  } catch (_) {}

  // Observe XMLHttpRequest headers
  try {
    const originalSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    if (typeof originalSetHeader === 'function') {
      XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        try {
          if (headerNames.includes(String(name || '').toLowerCase())) {
            emit(value, `xhr:${name}`);
          }
        } catch (_) {}
        return originalSetHeader.apply(this, arguments);
      };
    }
  } catch (_) {}
})();
