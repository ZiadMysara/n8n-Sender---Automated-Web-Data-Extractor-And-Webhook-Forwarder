import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { CONFIG } from '../src/config.js';
import { PipelineRegistry } from '../src/modules/registry.js';
import { StorageManager } from '../src/shared/storage.js';
import { Scheduler } from '../src/background/scheduler.js';
import { createDemoServer } from '../demo/mock-server.js';

/**
 * Installs a lightweight in-memory `chrome` API mock so extension modules
 * (StorageManager, Scheduler, Extractors) can run inside Node.js tests.
 */
function installChromeMock() {
  const localStore = {};
  const sessionStore = {};
  const alarmsStore = new Map();

  globalThis.chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : Object.keys(keys || {});
          const out = {};
          for (const k of list) {
            if (localStore[k] !== undefined) out[k] = localStore[k];
          }
          if (cb) cb(out);
          return Promise.resolve(out);
        },
        set(obj, cb) {
          Object.assign(localStore, obj);
          if (cb) cb();
          return Promise.resolve();
        }
      },
      session: {
        get(keys) {
          const list = Array.isArray(keys) ? keys : Object.keys(keys || {});
          const out = {};
          for (const k of list) {
            if (sessionStore[k] !== undefined) out[k] = sessionStore[k];
          }
          return Promise.resolve(out);
        },
        set(obj) {
          Object.assign(sessionStore, obj);
          return Promise.resolve();
        }
      }
    },
    alarms: {
      create(name, info) {
        alarmsStore.set(name, info);
        return Promise.resolve();
      },
      clear(name) {
        const deleted = alarmsStore.delete(name);
        return Promise.resolve(deleted);
      },
      get(name) {
        return Promise.resolve(alarmsStore.get(name) || null);
      },
      _store: alarmsStore
    }
  };
}

/**
 * Creates a simulated Content Proxy backed by the Demo Server router.
 */
function createContentProxy(baseUrl, dispatch) {
  return {
    async ping() {
      return {
        success: true,
        loaded: true,
        url: `${baseUrl}/`,
        capturedToken: true
      };
    },

    async getCsrfTokenScan() {
      const res = await dispatch({ method: 'GET', url: '/' });
      const html = res.body.toString('utf8');
      const match = html.match(/name="csrf-token"\s+content="([^"]+)"/i);
      return match ? match[1] : null;
    },

    async extractDomData() {
      const res = await dispatch({ method: 'GET', url: '/' });
      const html = res.body.toString('utf8');

      const headerMatches = [...html.matchAll(/<th>([^<]+)<\/th>/g)].map((m) =>
        m[1].trim()
      );
      const rowBlocks = [...html.matchAll(/<tr>\s*(<td>[\s\S]*?<\/td>)\s*<\/tr>/g)];
      const rows = rowBlocks.map((block) => {
        const cells = [...block[1].matchAll(/<td>([^<]+)<\/td>/g)].map((c) =>
          c[1].trim()
        );
        const obj = {};
        headerMatches.forEach((h, i) => {
          obj[h] = cells[i] || '';
        });
        return obj;
      });

      return {
        success: true,
        pageUrl: `${baseUrl}/`,
        pageTitle: 'Demo Operations Portal',
        rows
      };
    },

    async fetch(options) {
      const headers = { ...(options.extraHeaders || {}) };
      if (options.csrfToken) {
        headers['x-csrf-token'] = options.csrfToken;
      }
      if (options.method && options.method !== 'GET') {
        headers['content-type'] = 'application/json';
      }

      const res = await dispatch({
        method: options.method || 'GET',
        url: options.url,
        headers,
        body:
          options.body && options.method !== 'GET'
            ? JSON.stringify(options.body)
            : Buffer.alloc(0)
      });

      if (res.statusCode < 200 || res.statusCode >= 300) {
        return { success: false, error: `HTTP ${res.statusCode}` };
      }

      if (options.responseType === 'blob') {
        return {
          success: true,
          base64: res.body.toString('base64'),
          size: res.body.length,
          mimeType: res.headers['Content-Type'] || 'text/csv'
        };
      }

      const data = JSON.parse(res.body.toString('utf8'));
      return { success: true, data, status: res.statusCode };
    }
  };
}

test('Single unified configuration (src/config.js) loads cleanly and registers all pipelines', () => {
  installChromeMock();
  assert.equal(CONFIG.app.name, 'n8n Sender');
  assert.ok(CONFIG.targetSite.baseUrl.startsWith('http'));
  assert.ok(CONFIG.n8n.webhookUrl.includes('/webhook/'));
  assert.equal(CONFIG.pipelines.length, 3);

  const registry = new PipelineRegistry(CONFIG);
  const all = registry.getAllTools();
  assert.equal(all.length, 3);
  assert.deepEqual(
    all.map((t) => t.type),
    ['dom-table', 'api-json', 'async-export']
  );
});

test('End-to-end extraction & n8n webhook delivery across all 3 pipeline types', async () => {
  installChromeMock();
  const { dispatch, receivedWebhooks } = createDemoServer();
  const baseUrl = 'http://localhost:8787';

  const registry = new PipelineRegistry(CONFIG);
  const proxy = createContentProxy(baseUrl, dispatch);

  // 1. Test DOM Table Scraper Pipeline -> n8n Webhook
  const domTool = registry.getTool('live_page_table');
  const domConn = await domTool.testConnection(proxy);
  assert.equal(domConn.success, true);

  const domResult = await domTool.extract(proxy);
  assert.equal(domResult.success, true);
  assert.equal(domResult.rowCount, 4);
  assert.equal(domResult.webhookPayload.rows[0]['Order ID'], 'ORD-9041');

  const domHookRes = await dispatch({
    method: 'POST',
    url: '/webhook/n8n-ingest',
    headers: {
      'Content-Type': 'application/json',
      'X-Pipeline-Id': domTool.metadata.id,
      'X-Pipeline-Type': domTool.metadata.type,
      'X-Report-Date': domResult.reportDate,
      'X-File-Name': domResult.fileName
    },
    body: JSON.stringify(domResult.webhookPayload)
  });
  assert.equal(domHookRes.statusCode, 200);

  // 2. Test Authenticated REST API Pipeline -> n8n Webhook
  const apiTool = registry.getTool('api_metrics_snapshot');
  const apiResult = await apiTool.extract(proxy, { date: '2026-05-15' });
  assert.equal(apiResult.success, true);
  assert.equal(apiResult.webhookPayload.data.reportDate, '2026-05-15');
  assert.equal(apiResult.webhookPayload.data.kpis.activeAccounts, 12840);

  const apiHookRes = await dispatch({
    method: 'POST',
    url: '/webhook/n8n-ingest',
    headers: {
      'Content-Type': 'application/json',
      'X-Pipeline-Id': apiTool.metadata.id,
      'X-Pipeline-Type': apiTool.metadata.type
    },
    body: JSON.stringify(apiResult.webhookPayload)
  });
  assert.equal(apiHookRes.statusCode, 200);

  // 3. Test 3-Step Async Export Pipeline -> File Download -> n8n Binary Webhook
  const asyncTool = registry.getTool('async_daily_report');
  const asyncResult = await asyncTool.extract(proxy, { date: '2026-05-14' });
  assert.equal(asyncResult.success, true);
  assert.equal(asyncResult.deliveryMode, 'file-url');
  assert.ok(asyncResult.downloadCandidates.length >= 1);

  const fileFetch = await proxy.fetch({
    url: asyncResult.downloadCandidates[0],
    method: 'GET',
    responseType: 'blob'
  });
  assert.equal(fileFetch.success, true);
  const csvText = Buffer.from(fileFetch.base64, 'base64').toString('utf8');
  assert.ok(csvText.includes('Timestamp,Region,Service,ActiveUsers'));
  assert.ok(csvText.includes('2026-05-14T00:00:00Z,eu-west-1,api-gateway'));

  const asyncHookRes = await dispatch({
    method: 'POST',
    url: '/webhook/n8n-ingest',
    headers: {
      'Content-Type': 'text/csv',
      'X-Pipeline-Id': asyncTool.metadata.id,
      'X-Pipeline-Type': asyncTool.metadata.type,
      'X-File-Name': asyncResult.fileName
    },
    body: Buffer.from(fileFetch.base64, 'base64')
  });
  assert.equal(asyncHookRes.statusCode, 200);

  // Verify all 3 deliveries arrived in the Mock n8n Webhook Inbox
  assert.equal(receivedWebhooks.length, 3);
  assert.deepEqual(
    receivedWebhooks.map((w) => w.headers['x-pipeline-id']),
    ['async_daily_report', 'api_metrics_snapshot', 'live_page_table']
  );
});

test('Scheduler and StorageManager persist schedules, overrides, and audit history', async () => {
  installChromeMock();

  const scheduler = new Scheduler(() => {});
  await scheduler.readyPromise;

  await scheduler.addSchedule('live_page_table', '09:30', true);
  const schedules = await scheduler.getAllSchedules();
  assert.equal(schedules.live_page_table.time, '09:30');
  assert.ok(globalThis.chrome.alarms._store.has('schedule_live_page_table'));

  await scheduler.removeSchedule('live_page_table');
  assert.equal(globalThis.chrome.alarms._store.has('schedule_live_page_table'), false);

  await StorageManager.addExtractionLog('api_metrics_snapshot', 'success', {
    webhookStatus: 200
  });
  const history = await StorageManager.getExtractionHistory();
  assert.equal(history.length, 1);
  assert.equal(history[0].pipelineId, 'api_metrics_snapshot');

  await StorageManager.saveRuntimeOverrides({
    webhookUrl: 'http://localhost:5678/webhook/custom'
  });
  const effective = await StorageManager.getEffectiveSettings();
  assert.equal(effective.webhookUrl, 'http://localhost:5678/webhook/custom');

  await StorageManager.clearRuntimeOverrides();
  const restored = await StorageManager.getEffectiveSettings();
  assert.equal(restored.webhookUrl, CONFIG.n8n.webhookUrl);
});

test('Repository enforces a single configuration file (src/config.js) and clean URLs', () => {
  const rootDir = path.resolve('.');
  const secretLikePatterns = [
    /PRIVATE KEY-----/,
    /Bearer\s+[A-Za-z0-9._-]{30,}/,
    /https?:\/\/10\.\d+\.\d+\.\d+/,
    /https?:\/\/192\.168\.\d+\.\d+/
  ];

  const configFiles = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        if (/config\.(js|json|yaml|yml|toml)$/i.test(entry.name)) {
          configFiles.push(path.relative(rootDir, fullPath).replace(/\\/g, '/'));
        }
        if (/\.(js|json|html|css|md)$/i.test(entry.name)) {
          if (fullPath.endsWith('run-tests.js')) continue;
          const content = fs.readFileSync(fullPath, 'utf8');
          for (const pattern of secretLikePatterns) {
            assert.equal(
              pattern.test(content),
              false,
              `Disallowed private/secret pattern ${pattern} found in ${fullPath}`
            );
          }
        }
      }
    }
  }

  walk(rootDir);
  assert.deepEqual(configFiles, ['src/config.js']);
});
