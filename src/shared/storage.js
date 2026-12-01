import { CONSTANTS } from './constants.js';
import { CONFIG } from '../config.js';

// Chrome Local Storage wrapper with configuration & audit history helpers
export class StorageManager {
  static async set(key, value) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [key]: value }, resolve);
    });
  }

  static async get(key, defaultValue = null) {
    return new Promise((resolve) => {
      chrome.storage.local.get([key], (result) => {
        resolve(result && result[key] !== undefined ? result[key] : defaultValue);
      });
    });
  }

  static async addExtractionLog(pipelineId, status, details = {}) {
    const history = await this.get(CONSTANTS.STORAGE_KEYS.EXTRACTION_HISTORY, []);
    const newEntry = {
      id: Date.now().toString(),
      reportId: pipelineId,
      pipelineId,
      status, // 'success' | 'error'
      timestamp: new Date().toISOString(),
      details
    };

    history.unshift(newEntry);
    if (history.length > 100) {
      history.length = 100;
    }

    await this.set(CONSTANTS.STORAGE_KEYS.EXTRACTION_HISTORY, history);
    return newEntry;
  }

  static async getExtractionHistory() {
    return await this.get(CONSTANTS.STORAGE_KEYS.EXTRACTION_HISTORY, []);
  }

  /**
   * Returns effective runtime configuration by merging src/config.js with any
   * optional UI quick-overrides stored in chrome.storage.local.
   */
  static async getEffectiveSettings() {
    const overrides = await this.get(CONSTANTS.STORAGE_KEYS.RUNTIME_OVERRIDES, {});
    return {
      targetBaseUrl: overrides.targetBaseUrl || CONFIG.targetSite.baseUrl,
      targetSiteName: CONFIG.targetSite.name || 'Target Website',
      webhookUrl: overrides.webhookUrl || CONFIG.n8n.webhookUrl,
      authHeaderName:
        overrides.authHeaderName !== undefined
          ? overrides.authHeaderName
          : CONFIG.n8n.authHeaderName || '',
      authHeaderValue:
        overrides.authHeaderValue !== undefined
          ? overrides.authHeaderValue
          : CONFIG.n8n.authHeaderValue || '',
      saveLocalCopy:
        overrides.saveLocalCopy !== undefined
          ? Boolean(overrides.saveLocalCopy)
          : Boolean(CONFIG.downloads.saveLocalCopy),
      downloadRootFolder: CONFIG.downloads.rootFolder || 'n8n_Sender_Exports',
      hasOverrides: Object.keys(overrides || {}).length > 0
    };
  }

  static async saveRuntimeOverrides(overrides) {
    await this.set(CONSTANTS.STORAGE_KEYS.RUNTIME_OVERRIDES, overrides || {});
  }

  static async clearRuntimeOverrides() {
    await this.set(CONSTANTS.STORAGE_KEYS.RUNTIME_OVERRIDES, {});
  }
}
