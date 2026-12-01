# ⚡ n8n Sender — Automated Web Data Extractor & Webhook Forwarder

**n8n Sender** is a generic, Manifest V3 Chrome Extension that extracts structured data, authenticated REST API snapshots, and multi-step asynchronous report exports from **any website** and delivers them straight to **n8n webhooks** — manually or on an automated daily schedule.

Everything in the extension is driven by **one single configuration file (`src/config.js`)**. Fill in your target website URL, your n8n webhook URL, and your desired extraction pipelines once, load the extension, and everything works out of the box.

---

## 🎯 Problem Statement

Many operational dashboards, SaaS admin panels, and legacy enterprise portals do not expose public API tokens for external automation tools like **n8n** — or they sit behind interactive SSO, MFA, short-lived session cookies, and dynamic CSRF tokens. Users end up manually logging in, running queries, waiting for CSV/Excel exports to finish, downloading files, and uploading them into downstream workflows every day.

## 💡 Solution

**n8n Sender** runs inside your already-authenticated Chrome browser session:

1. **Reuses Live Browser Sessions Safely**: Executes same-origin requests via an isolated Content Proxy (`credentials: 'include'`) and automatically captures CSRF/session headers via a `MAIN`-world token bridge and `chrome.webRequest` listener.
2. **Supports Any Website via 3 Built-In Pipeline Modes**:
   - **`dom-table`** — Scrapes HTML `<table>` rows or custom CSS selectors from any open webpage into clean JSON/CSV.
   - **`api-json`** — Calls authenticated JSON endpoints with dynamic date placeholders (`{{date}}`, `{{startDate}}`, `{{endDate}}`).
   - **`async-export`** — Orchestrates multi-step asynchronous export jobs (`initialQuery` → `triggerExport` → `pollActivities` → `fileDownload`) and streams the generated binary/CSV/Excel file directly to n8n.
3. **Single-File Configuration**: Add or modify pipelines solely in `src/config.js` without touching `manifest.json`, service worker code, or UI code.

---

## ✨ Key Features

- **Single Source of Truth (`src/config.js`)** — Configure target site, n8n webhook URL, optional auth headers, local download folders, and unlimited pipelines in one file.
- **Three Universal Extraction Engines** — `DomTableExtractor`, `ApiJsonExtractor`, and `AsyncExportExtractor` built on a clean OOP `BaseExtractor` interface.
- **Automatic CSRF & Session Token Discovery** — Detects tokens across outgoing `fetch`/`XMLHttpRequest` headers, `<meta>` tags, hidden `<input>` fields, `localStorage`, `sessionStorage`, cookies, and global variables.
- **Reliable n8n Webhook Delivery** — Sends structured JSON payloads or binary files (`Blob`) directly from the MV3 Service Worker (bypassing restrictive page CSP/CORS rules) with automatic retries and rich metadata headers (`X-Pipeline-Id`, `X-Pipeline-Type`, `X-Report-Date`, `X-File-Name`, `X-Extracted-At`).
- **Built-In Daily Scheduler** — Persistent `chrome.alarms` scheduling with automatic 15-minute self-healing maintenance.
- **Optional Local Archival** — Automatically saves timestamped copies under `Downloads/n8n_Sender_Exports/<Folder>/<Date>/` when enabled.
- **Popup Control Center & Live Activity Dashboard** — Check connection diagnostics, ping your n8n webhook, trigger one-click deliveries, manage schedules, and inspect/filter/export up to 500 real-time logs.
- **Self-Contained Local Sandbox** — Ships with a zero-dependency Node.js demo portal + mock n8n webhook receiver (`demo/mock-server.js`) and an importable n8n workflow template (`examples/n8n-workflow-example.json`).

---

## 🏗️ Architecture & Workflow

```mermaid
flowchart TD
    CFG["src/config.js (Single Config)"] --> REG["PipelineRegistry"]
    CFG --> SW["MV3 Service Worker"]
    UI["Popup UI / Daily chrome.alarms"] --> SW
    SW --> PROXY["Content Script Proxy (web-proxy.js)"]
    BRIDGE["MAIN World Token Bridge (token-bridge.js)"] --> PROXY
    PROXY --> DOM["DOM Table / Selector Scraper"]
    PROXY --> API["Authenticated REST API Fetch"]
    PROXY --> ASYNC["3-Step Async Export Job & Poller"]
    DOM --> SW
    API --> SW
    ASYNC --> SW
    SW --> DL["Chrome Downloads Manager (Optional Local Copy)"]
    SW --> N8N["n8n Webhook Endpoint (JSON or Binary File + Metadata Headers)"]
    SW --> LOGS["Real-Time Activity & Logs Dashboard"]
```

### End-to-End Execution Flow

```text
Trigger (Manual Click in Popup OR Scheduled Daily Alarm)
  ↓
Locate Open Target Website Tab & Ensure Content Proxy + Token Bridge
  ↓
Capture / Scan Active Session & CSRF Headers
  ↓
Run Configured Pipeline (dom-table | api-json | async-export)
  ↓
Save Timestamped Local Copy via Chrome Downloads (if saveLocalCopy: true)
  ↓
POST Payload / Binary File + Metadata Headers to n8n Webhook (with Retries)
  ↓
Record Audit History, Update Status Badge & Stream Logs to Dashboard
```

---

## 🛠️ Technologies

- **JavaScript (ES2022 Modules)** — Zero runtime npm dependencies
- **Chrome Extension Manifest V3** — `service_worker`, `scripting`, `alarms`, `downloads`, `storage`, `webRequest`, `notifications`
- **HTML5 & CSS3** — Responsive dark-mode Popup UI and full-page Logs Dashboard
- **Node.js (`>= 18`)** — Built-in HTTP sandbox server (`node:http`) and test runner (`node:test`)
- **n8n** — Compatible with any self-hosted or cloud n8n Webhook node

---

## 📂 Project Structure

```text
n8n-sender/
├── manifest.json                         # Chrome Extension Manifest V3
├── package.json                          # Demo server & test scripts (zero external deps)
├── src/
│   ├── config.js                         # ⭐ SINGLE UNIFIED CONFIGURATION FILE
│   ├── background/
│   │   ├── service-worker.js             # Orchestration, webRequest, webhook sender
│   │   ├── scheduler.js                  # Daily chrome.alarms manager
│   │   └── downloader.js                 # Chrome Downloads archival helper
│   ├── content/
│   │   ├── web-proxy.js                  # Authenticated fetch & DOM scraper proxy
│   │   └── token-bridge.js               # MAIN-world fetch/XHR CSRF token observer
│   ├── modules/
│   │   ├── base-extractor.js             # Abstract extractor base class & helpers
│   │   ├── registry.js                   # Dynamic pipeline loader from src/config.js
│   │   └── extractors/
│   │       ├── dom-table-extractor.js    # HTML table & CSS selector scraper
│   │       ├── api-json-extractor.js     # Authenticated REST JSON extractor
│   │       └── async-export-extractor.js # Multi-step async export job & poller
│   ├── popup/
│   │   ├── popup.html / popup.css / popup.js       # Extension popup & settings UI
│   │   └── dashboard.html / dashboard.js           # Real-time activity & logs viewer
│   └── shared/
│       ├── constants.js                  # Shared storage & message keys
│       ├── logger.js                     # Structured console logger
│       └── storage.js                    # Chrome Storage & runtime overrides helper
├── icons/                                # Extension icons (16x16, 48x48, 128x128)
├── demo/
│   └── mock-server.js                    # Local demo portal + mock n8n webhook server
├── examples/
│   └── n8n-workflow-example.json         # Ready-to-import n8n Webhook workflow
└── tests/
    └── run-tests.js                      # Automated end-to-end & unit test suite
```

---

## 🚀 Quick Start & Installation

### Option A: Try Everything Locally in 60 Seconds (Built-In Sandbox)

1. **Start the local Demo Portal + Mock n8n Webhook Server**:
   ```bash
   npm run demo
   ```
   This launches a synthetic portal at `http://localhost:8787` and a mock n8n webhook receiver at `http://localhost:8787/webhook/n8n-ingest` (matching the default values in `src/config.js`).

2. **Load the Extension in Google Chrome / Edge / Brave**:
   - Open `chrome://extensions/`
   - Enable **Developer mode** (top-right toggle)
   - Click **Load unpacked** and select this repository folder

3. **Run Your First Extraction**:
   - Open `http://localhost:8787` in a Chrome tab
   - Click the **⚡ n8n Sender** extension icon in your toolbar
   - Click **Send** on any of the three pre-configured pipelines (`Live Page Table Scraper`, `API Metrics Snapshot`, or `Async Report Export`)
   - Watch the extracted payload or CSV file appear immediately in the **Mock n8n Webhook Inbox** on the demo page!

---

## ⚙️ Configuring for Your Own Website & n8n Instance

Open **`src/config.js`** — the **only** configuration file you need to edit:

```javascript
export const CONFIG = {
  targetSite: {
    name: 'My Web Dashboard',
    baseUrl: 'https://dashboard.example.com',
    matchPattern: 'https://dashboard.example.com/*',
    healthEndpoint: '' // Optional health check path
  },

  n8n: {
    webhookUrl: 'https://your-n8n.example.com/webhook/n8n-ingest',
    authHeaderName: '',  // Optional, e.g. 'X-Webhook-Secret'
    authHeaderValue: '', // Keep real secrets out of public commits!
    customHeaders: {},
    maxRetries: 3,
    retryDelayMs: 2000
  },

  downloads: {
    saveLocalCopy: true,
    rootFolder: 'n8n_Sender_Exports'
  },

  pipelines: [
    {
      id: 'sales_table',
      type: 'dom-table',
      enabled: true,
      name: 'Sales Table to n8n',
      icon: '📋',
      description: 'Scrapes the main sales table and posts JSON rows to n8n',
      domConfig: {
        tableSelector: 'table'
      }
    }
  ]
};
```

After editing `src/config.js`, click the **Reload (⟳)** button on the extension card in `chrome://extensions/` — no build step required.

### Importing the Example n8n Workflow

1. Open your n8n editor.
2. Click **Import from File** and select `examples/n8n-workflow-example.json`.
3. Activate the workflow (or click **Listen for test event**) and copy the Webhook URL into `n8n.webhookUrl` inside `src/config.js` (or test it live via the **⚙️ → 📡 Ping n8n** button in the extension popup).

---

## 🧪 Testing

Run the automated test suite (verifies single-config loading, `PipelineRegistry`, all three extraction engines end-to-end against the local HTTP server, mock n8n webhook delivery, `Scheduler`, and `StorageManager`):

```bash
npm test
```

---

## 🔮 Future Improvements

- Visual point-and-click CSS selector picker inside the target webpage
- Pagination walker for multi-page HTML tables and cursor-paginated APIs
- Cron expression support in addition to daily 24-hour schedules
- Export/import of custom pipeline definitions as JSON snippets from the popup UI

---

## 📄 License

Released under the [MIT License](./LICENSE).
