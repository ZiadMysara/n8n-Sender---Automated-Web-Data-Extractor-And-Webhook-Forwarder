/**
 * ============================================================================
 * n8n Sender — Single Unified Configuration File
 * ============================================================================
 *
 * Fill in this ONE file and reload the Chrome Extension — everything else
 * (tab matching, authenticated proxy injection, CSRF/session token capture,
 * extraction pipelines, scheduling, local downloads, and n8n webhook delivery)
 * configures itself automatically.
 */

export const CONFIG = {
  // --------------------------------------------------------------------------
  // 1. Application Metadata
  // --------------------------------------------------------------------------
  app: {
    name: 'n8n Sender',
    version: '2.0.0'
  },

  // --------------------------------------------------------------------------
  // 2. Target Website Configuration
  //    The web application/portal where you are logged in and want to extract
  //    data from. Defaults to the included local demo portal (localhost:8787).
  // --------------------------------------------------------------------------
  targetSite: {
    name: 'Demo Operations Portal',
    baseUrl: 'http://localhost:8787',
    // Optional URL glob pattern (defaults to `${baseUrl}/*` if omitted)
    matchPattern: 'http://localhost:8787/*',
    // Optional health/ping endpoint used by "Test Connection" (set '' to skip)
    healthEndpoint: '/api/system/health'
  },

  // --------------------------------------------------------------------------
  // 3. n8n Webhook Configuration
  //    Default n8n Webhook endpoint that receives extracted data/files.
  //    Individual pipelines below can override `webhookUrl` if needed.
  // --------------------------------------------------------------------------
  n8n: {
    webhookUrl: 'http://localhost:8787/webhook/n8n-ingest',
    // Optional authentication header sent to your n8n Webhook node
    // e.g. authHeaderName: 'X-Webhook-Secret', authHeaderValue: 'your-secret'
    // Keep real secrets out of public commits!
    authHeaderName: '',
    authHeaderValue: '',
    // Any static custom headers to attach to every n8n webhook request
    customHeaders: {},
    maxRetries: 3,
    retryDelayMs: 2000
  },

  // --------------------------------------------------------------------------
  // 4. Local File Download Options
  //    Controls whether extracted datasets/files are also saved locally via
  //    Chrome's Download Manager in addition to being sent to n8n.
  // --------------------------------------------------------------------------
  downloads: {
    saveLocalCopy: true,
    rootFolder: 'n8n_Sender_Exports'
  },

  // --------------------------------------------------------------------------
  // 5. Automatic Session & CSRF Token Capture
  //    Works automatically with standard web apps (cookies + CSRF headers).
  // --------------------------------------------------------------------------
  auth: {
    requireCsrfToken: false,
    csrfHeaderNames: ['x-csrf-token', 'x-xsrf-token', 'csrf-token'],
    userIdHeaderNames: ['x-user-id', 'x-account-id'],
    // Regex used when scanning meta tags, hidden inputs, or web storage
    tokenRegex: '^[a-zA-Z0-9_-]{16,128}$',
    storageKeyRegex: 'csrf|xsrf|token',
    windowVarNames: ['csrfToken', '_csrf', '__CSRF_TOKEN__', 'XSRF_TOKEN'],
    // Path substring to watch for direct file download URLs in webRequest
    fileDownloadPathHint: '/api/files/download'
  },

  // --------------------------------------------------------------------------
  // 6. Extraction Pipelines
  //    Add, edit, or remove pipelines here. Supported `type` values:
  //      - 'dom-table'    : Scrapes HTML tables or CSS selectors from the page
  //      - 'api-json'     : Calls an authenticated REST API & sends JSON/CSV
  //      - 'async-export' : Triggers a multi-step report export job, polls
  //                         until ready, downloads the file, and sends to n8n
  // --------------------------------------------------------------------------
  pipelines: [
    // Pipeline 1: Live Webpage Table Scraper (works on any HTML table!)
    {
      id: 'live_page_table',
      type: 'dom-table',
      enabled: true,
      name: 'Live Page Table Scraper',
      icon: '📋',
      description: 'Extracts structured rows from webpage tables and sends JSON/CSV to n8n',
      // Optional per-pipeline override (falls back to targetSite.matchPattern)
      matchUrl: '',
      // Optional per-pipeline webhook override (falls back to n8n.webhookUrl)
      webhookUrl: '',
      downloadFolder: 'PageTables',
      filePrefix: 'PageTable',
      outputFormat: 'json', // 'json' or 'csv'
      defaultSchedule: {
        enabled: false,
        time: '08:00',
        timezone: 'UTC'
      },
      domConfig: {
        // CSS selector for the target table (falls back to first visible table)
        tableSelector: '#orders-table, table[data-export], table',
        // Optional row/field selector mode if extracting cards/lists instead of <table>
        itemSelector: '',
        fields: {}
      }
    },

    // Pipeline 2: Authenticated REST API Extractor
    {
      id: 'api_metrics_snapshot',
      type: 'api-json',
      enabled: true,
      name: 'API Metrics Snapshot',
      icon: '📡',
      description: 'Fetches authenticated JSON metrics via browser session and forwards to n8n',
      matchUrl: '',
      webhookUrl: '',
      downloadFolder: 'ApiSnapshots',
      filePrefix: 'MetricsSnapshot',
      defaultSchedule: {
        enabled: false,
        time: '08:30',
        timezone: 'UTC'
      },
      apiConfig: {
        // Supports {{date}}, {{startDate}}, {{endDate}}, {{timestamp}} placeholders
        endpoint: '/api/metrics/summary?date={{date}}&_ts={{timestamp}}',
        method: 'GET',
        headers: {},
        bodyTemplate: null
      }
    },

    // Pipeline 3: Multi-Step Async Export Job Pipeline
    // Preserves full enterprise workflow: Query -> Trigger Export -> Poll Job -> Send File
    {
      id: 'async_daily_report',
      type: 'async-export',
      enabled: true,
      name: 'Async Report Export',
      icon: '📦',
      description: 'Runs a 3-step async export job, polls completion, and streams the file to n8n',
      matchUrl: '',
      webhookUrl: '',
      downloadFolder: 'AsyncReports',
      filePrefix: 'DailyOperationsReport',
      fileExtension: 'csv',
      contentType: 'text/csv',
      dateMode: 'yesterday', // 'yesterday' | 'last7days' | 'today'
      defaultSchedule: {
        enabled: false,
        time: '01:00',
        timezone: 'UTC'
      },
      asyncConfig: {
        requireCsrfToken: true,
        endpoints: {
          health: '/api/system/health',
          initialQuery: '/api/reports/query',
          triggerExport: '/api/reports/export?format=csv',
          pollActivities: '/api/jobs/activities',
          fileDownload: '/api/files/download'
        },
        pollIntervalMs: 1500,
        maxPollAttempts: 30,
        expectedFileMarkers: ['daily-ops('],
        reportTitlePrefix: 'Daily-Ops',
        exportColumns: [
          'Timestamp',
          'Region',
          'Service',
          'ActiveUsers',
          'ThroughputMbps',
          'ErrorRatePct',
          'Status'
        ],
        queryPayloadTemplate: {
          reportType: 'daily_operations',
          granularity: 'hourly',
          filters: {
            includeAllRegions: true,
            environments: ['prod-eu', 'prod-us']
          }
        }
      }
    }
  ]
};

export default CONFIG;
