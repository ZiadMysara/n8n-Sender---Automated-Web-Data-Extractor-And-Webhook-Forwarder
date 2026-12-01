/**
 * Self-Contained Demo Portal & Mock n8n Webhook Receiver
 *
 * Provides a zero-dependency local environment (default: http://localhost:8787)
 * with synthetic data to test all three n8n Sender pipelines out of the box:
 *   1. Live HTML Table Scraping   (GET /)
 *   2. Authenticated REST API     (GET /api/metrics/summary)
 *   3. 3-Step Async File Export   (POST /api/reports/query -> /api/reports/export -> GET /api/jobs/activities -> GET /api/files/download)
 *   4. Mock n8n Webhook Endpoint  (POST /webhook/n8n-ingest & GET /webhook/inspect)
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { CONFIG } from '../src/config.js';

const DEMO_CSRF_TOKEN = 'demo_csrf_token_9f82a1b4c7d6e5f0a2b3c4d5';

const SYNTHETIC_ORDERS = [
  {
    orderId: 'ORD-9041',
    customerTier: 'Enterprise',
    region: 'eu-west-1',
    service: 'Cloud Analytics Pro',
    amountUsd: '1450.00',
    status: 'Completed'
  },
  {
    orderId: 'ORD-9042',
    customerTier: 'Growth',
    region: 'us-east-1',
    service: 'Realtime Stream API',
    amountUsd: '620.00',
    status: 'Completed'
  },
  {
    orderId: 'ORD-9043',
    customerTier: 'Starter',
    region: 'ap-south-1',
    service: 'Webhook Relay Add-on',
    amountUsd: '190.00',
    status: 'Processing'
  },
  {
    orderId: 'ORD-9044',
    customerTier: 'Enterprise',
    region: 'eu-central-1',
    service: 'Managed Data Warehouse',
    amountUsd: '3200.00',
    status: 'Completed'
  }
];

export function createDemoServer() {
  const exportJobs = new Map();
  const generatedFiles = new Map();
  const receivedWebhooks = [];

  function buildSyntheticCsv(reportDate) {
    const header =
      'Timestamp,Region,Service,ActiveUsers,ThroughputMbps,ErrorRatePct,Status';
    const rows = [
      `${reportDate}T00:00:00Z,eu-west-1,api-gateway,14820,412.5,0.02,Healthy`,
      `${reportDate}T06:00:00Z,us-east-1,auth-service,19340,528.1,0.01,Healthy`,
      `${reportDate}T12:00:00Z,ap-south-1,billing-worker,9410,276.4,0.04,Healthy`,
      `${reportDate}T18:00:00Z,eu-central-1,stream-processor,22150,689.0,0.01,Healthy`
    ];
    return [header, ...rows].join('\n');
  }

  function renderPortalHtml() {
    const rowsHtml = SYNTHETIC_ORDERS.map(
      (r) => `
        <tr>
          <td>${r.orderId}</td>
          <td>${r.customerTier}</td>
          <td>${r.region}</td>
          <td>${r.service}</td>
          <td>$${r.amountUsd}</td>
          <td>${r.status}</td>
        </tr>`
    ).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="csrf-token" content="${DEMO_CSRF_TOKEN}" />
  <title>Demo Operations Portal — n8n Sender Sandbox</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0d1117; color: #e6edf3; margin: 0; padding: 32px; }
    .wrap { max-width: 1040px; margin: 0 auto; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: rgba(255,109,90,0.18); color: #ff6d5a; font-size: 12px; font-weight: 600; }
    h1 { margin: 10px 0 6px; font-size: 26px; }
    p.lead { color: #8b949e; margin-top: 0; margin-bottom: 24px; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 20px; margin-bottom: 24px; }
    .card h2 { margin-top: 0; font-size: 17px; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #30363d; }
    th { color: #8b949e; font-weight: 600; background: #0d1117; }
    pre { background: #0d1117; border: 1px solid #30363d; border-radius: 8px; padding: 12px; overflow-x: auto; font-size: 12px; color: #79c0ff; max-height: 280px; }
    button { background: #ff6d5a; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="wrap">
    <span class="badge">Local Sandbox Environment</span>
    <h1>Operations &amp; Orders Portal</h1>
    <p class="lead">Open the <strong>n8n Sender</strong> Chrome Extension on this tab and click <strong>Send</strong> on any pipeline to extract data and deliver it to the mock n8n webhook.</p>

    <div class="card">
      <h2>Recent Subscription Orders (DOM Table Pipeline Target)</h2>
      <table id="orders-table" data-export="orders">
        <thead>
          <tr>
            <th>Order ID</th>
            <th>Tier</th>
            <th>Region</th>
            <th>Service</th>
            <th>Amount</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>

    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <h2 style="margin:0;">Mock n8n Webhook Inbox (<code>POST /webhook/n8n-ingest</code>)</h2>
        <button id="refreshInbox">Refresh Inbox</button>
      </div>
      <pre id="webhookInbox">Waiting for deliveries from n8n Sender...</pre>
    </div>
  </div>
  <script>
    window.csrfToken = "${DEMO_CSRF_TOKEN}";
    async function loadInbox() {
      const res = await fetch('/webhook/inspect', {
        headers: { 'X-CSRF-Token': window.csrfToken }
      });
      const data = await res.json();
      document.getElementById('webhookInbox').textContent =
        data.count === 0
          ? 'Waiting for deliveries from n8n Sender...'
          : JSON.stringify(data, null, 2);
    }
    document.getElementById('refreshInbox').addEventListener('click', loadInbox);
    setInterval(loadInbox, 2500);
    loadInbox();
  </script>
</body>
</html>`;
  }

  function jsonResponse(statusCode, payload) {
    return {
      statusCode,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
      },
      body: Buffer.from(JSON.stringify(payload, null, 2), 'utf8')
    };
  }

  /**
   * Core request router shared by the HTTP server and in-process test harness.
   */
  async function dispatch({ method = 'GET', url = '/', headers = {}, body = Buffer.alloc(0) }) {
    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers || {})) {
      normalizedHeaders[k.toLowerCase()] = v;
    }

    const rawBuffer = Buffer.isBuffer(body)
      ? body
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body || {}), 'utf8');

    const parsedUrl = new URL(url, 'http://localhost:8787');
    const pathname = parsedUrl.pathname;

    if (method === 'OPTIONS') {
      return {
        statusCode: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
        },
        body: Buffer.alloc(0)
      };
    }

    // 1. Portal Home Page
    if (method === 'GET' && pathname === '/') {
      return {
        statusCode: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'portal_session=synthetic_demo_session; Path=/; SameSite=Lax'
        },
        body: Buffer.from(renderPortalHtml(), 'utf8')
      };
    }

    // 2. System Health Endpoint
    if (method === 'GET' && pathname === '/api/system/health') {
      return jsonResponse(200, {
        status: 'ok',
        service: 'demo-operations-portal',
        serverTime: new Date().toISOString()
      });
    }

    // 3. Authenticated REST API Metrics Endpoint
    if (method === 'GET' && pathname === '/api/metrics/summary') {
      const requestedDate =
        parsedUrl.searchParams.get('date') || new Date().toISOString().split('T')[0];
      return jsonResponse(200, {
        reportDate: requestedDate,
        kpis: {
          activeAccounts: 12840,
          dailyOrders: 342,
          avgLatencyMs: 43.2,
          uptimePct: 99.98
        },
        regionalBreakdown: [
          { region: 'eu-west-1', requests: 482100, errorRatePct: 0.02 },
          { region: 'us-east-1', requests: 619400, errorRatePct: 0.01 },
          { region: 'ap-south-1', requests: 294800, errorRatePct: 0.03 }
        ]
      });
    }

    // 4. Async Pipeline Step 1: Initial Query
    if (method === 'POST' && pathname === '/api/reports/query') {
      let parsed = {};
      try {
        parsed = JSON.parse(rawBuffer.toString('utf8') || '{}');
      } catch (_) {}

      return jsonResponse(200, {
        iteratorId: 4012,
        sessionIteratorId: 4012,
        acceptedQuery: parsed.reportType || 'daily_operations'
      });
    }

    // 5. Async Pipeline Step 2: Trigger File Export Job
    if (method === 'POST' && pathname === '/api/reports/export') {
      let parsed = {};
      try {
        parsed = JSON.parse(rawBuffer.toString('utf8') || '{}');
      } catch (_) {}

      const jobUuid = crypto.randomUUID();
      const rawTitle = String(parsed.reportTitle || 'Daily-Ops(2026-01-01 000000)');
      const sanitizedTitle = rawTitle.replace(/:/g, '');
      const filePath = `${jobUuid}/${sanitizedTitle}.csv`;
      const reportDate =
        parsed.queryCondition?.timeRange?.endDate ||
        new Date().toISOString().split('T')[0];

      generatedFiles.set(filePath, buildSyntheticCsv(reportDate));

      const createdAt = Date.now();
      exportJobs.set(jobUuid, {
        activityId: jobUuid,
        createTime: new Date(createdAt).toISOString(),
        readyAt: createdAt + 400,
        filePath
      });

      return jsonResponse(200, {
        jobId: jobUuid,
        status: 'RUNNING'
      });
    }

    // 6. Async Pipeline Step 3: Poll Export Activities
    if (method === 'GET' && pathname === '/api/jobs/activities') {
      const now = Date.now();
      const activities = Array.from(exportJobs.values()).map((job) => {
        const isDone = now >= job.readyAt;
        return {
          activityId: job.activityId,
          createTime: job.createTime,
          status: isDone ? 'SUCCEED' : 'RUNNING',
          progress: isDone ? 100 : 55,
          reportFiles: isDone
            ? [
                {
                  display: job.filePath.split('/').pop(),
                  url: `/api/files/download?filePath=${encodeURIComponent(job.filePath)}`
                }
              ]
            : []
        };
      });

      return jsonResponse(200, activities);
    }

    // 7. Async Pipeline Step 4: Download Generated Export File
    if (method === 'GET' && pathname === '/api/files/download') {
      const rawParam = parsedUrl.searchParams.get('filePath') || '';
      const normalized = decodeURIComponent(rawParam.replace(/\+/g, ' ')).replace(/^\/+/, '');
      const csvContent = generatedFiles.get(normalized);

      if (!csvContent) {
        return jsonResponse(404, { error: `Export file not found: ${normalized}` });
      }

      const downloadName = normalized.split('/').pop() || 'export.csv';
      return {
        statusCode: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${downloadName}"`
        },
        body: Buffer.from(csvContent, 'utf8')
      };
    }

    // 8. Mock n8n Webhook Receiver
    if (method === 'POST' && pathname.startsWith('/webhook/')) {
      const contentType = normalizedHeaders['content-type'] || 'application/octet-stream';
      const rawText = rawBuffer.toString('utf8');

      let parsedBody = rawText;
      if (contentType.includes('application/json')) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch (_) {}
      }

      const entry = {
        id: crypto.randomUUID(),
        receivedAt: new Date().toISOString(),
        webhookPath: pathname,
        contentType,
        sizeBytes: rawBuffer.length,
        headers: {
          'x-pipeline-id': normalizedHeaders['x-pipeline-id'] || null,
          'x-pipeline-type': normalizedHeaders['x-pipeline-type'] || null,
          'x-report-date': normalizedHeaders['x-report-date'] || null,
          'x-file-name': normalizedHeaders['x-file-name'] || null,
          'x-extracted-at': normalizedHeaders['x-extracted-at'] || null
        },
        payloadPreview:
          typeof parsedBody === 'string' ? parsedBody.slice(0, 1000) : parsedBody
      };

      receivedWebhooks.unshift(entry);
      if (receivedWebhooks.length > 50) receivedWebhooks.length = 50;

      console.log(
        `[Mock n8n Webhook] Received ${entry.headers['x-pipeline-id'] || 'payload'} (${entry.sizeBytes} bytes)`
      );

      return jsonResponse(200, {
        status: 'received',
        deliveryId: entry.id,
        pipelineId: entry.headers['x-pipeline-id'],
        sizeBytes: entry.sizeBytes
      });
    }

    // 9. Inspect Mock n8n Webhook Inbox
    if (method === 'GET' && pathname === '/webhook/inspect') {
      return jsonResponse(200, {
        count: receivedWebhooks.length,
        deliveries: receivedWebhooks
      });
    }

    return jsonResponse(404, { error: 'Not Found', path: pathname });
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      try {
        const result = await dispatch({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks)
        });
        res.writeHead(result.statusCode, result.headers);
        res.end(result.body);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  return { server, dispatch, receivedWebhooks };
}

// Run standalone when invoked directly (`node demo/mock-server.js`)
const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  const defaultPort = Number(new URL(CONFIG.targetSite.baseUrl).port) || 8787;
  const { server } = createDemoServer();
  server.listen(defaultPort, '127.0.0.1', () => {
    console.log('============================================================');
    console.log(' n8n Sender — Demo Portal & Mock n8n Server running!');
    console.log(` Portal URL       : http://localhost:${defaultPort}`);
    console.log(` Mock n8n Webhook : http://localhost:${defaultPort}/webhook/n8n-ingest`);
    console.log(` Webhook Inspector: http://localhost:${defaultPort}/webhook/inspect`);
    console.log('============================================================');
  });
}
