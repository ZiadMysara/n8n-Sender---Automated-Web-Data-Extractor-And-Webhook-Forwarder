import { CONFIG } from '../config.js';

// Global constants derived from the single unified configuration file (src/config.js)
export const CONSTANTS = {
  MESSAGES: {
    EXTRACT_REPORT: 'EXTRACT_REPORT',
    GET_CSRF_TOKEN: 'GET_CSRF_TOKEN',
    DOWNLOAD_FILE: 'DOWNLOAD_FILE',
    EXTRACTION_COMPLETE: 'EXTRACTION_COMPLETE',
    EXTRACTION_ERROR: 'EXTRACTION_ERROR'
  },

  STORAGE_KEYS: {
    SCHEDULES: 'schedules',
    EXTRACTION_HISTORY: 'extraction_history',
    RUNTIME_OVERRIDES: 'runtime_overrides',
    TOOL_STATUSES: 'toolStatuses',
    DEBUG_LOGS: 'debugLogs'
  },

  DOWNLOAD_FOLDER: CONFIG.downloads?.rootFolder || 'n8n_Sender_Exports',

  RATE_LIMIT_MS: 3000,

  CACHE_TTL_MS: 5 * 60 * 1000
};
