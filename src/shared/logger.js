// Structured logger utility for background, modules, and UI components
export class Logger {
  constructor(moduleName) {
    this.moduleName = moduleName;
    this.debugMode = false;

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['debugMode'], (result) => {
        this.debugMode = Boolean(result?.debugMode);
      });
    }
  }

  info(message, data = null) {
    console.log(`[${this.moduleName}] INFO: ${message}`, data ?? '');
  }

  warn(message, data = null) {
    console.warn(`[${this.moduleName}] WARN: ${message}`, data ?? '');
  }

  error(message, error = null) {
    console.error(`[${this.moduleName}] ERROR: ${message}`, error ?? '');
  }

  debug(message, data = null) {
    if (this.debugMode) {
      console.log(`[${this.moduleName}] DEBUG: ${message}`, data ?? '');
    }
  }
}
