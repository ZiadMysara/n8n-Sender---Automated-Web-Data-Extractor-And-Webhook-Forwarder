import { Logger } from '../shared/logger.js';
import { CONFIG } from '../config.js';

/**
 * Abstract base class implemented by all extraction pipeline strategies.
 * Enforces a consistent interface (metadata, testConnection, extract) across
 * DOM scraping, authenticated REST APIs, and multi-step async file exports.
 */
export class BaseExtractor {
  constructor(pipelineConfig) {
    if (new.target === BaseExtractor) {
      throw new Error('BaseExtractor is abstract and cannot be instantiated directly');
    }

    this.config = pipelineConfig;
    this.logger = new Logger(pipelineConfig.name || pipelineConfig.id);
  }

  get metadata() {
    const defaultMatch =
      CONFIG.targetSite.matchPattern ||
      `${CONFIG.targetSite.baseUrl.replace(/\/+$/, '')}/*`;

    return {
      id: this.config.id,
      type: this.config.type,
      name: this.config.name,
      icon: this.config.icon || '⚡',
      description: this.config.description || '',
      matchUrl: this.config.matchUrl || defaultMatch,
      defaultSchedule: this.config.defaultSchedule || {
        enabled: false,
        time: '08:00',
        timezone: 'UTC'
      }
    };
  }

  async testConnection(proxy) {
    const ping = await proxy.ping();
    const healthEndpoint =
      this.config.asyncConfig?.endpoints?.health || CONFIG.targetSite.healthEndpoint;

    if (!healthEndpoint) {
      return { success: true, ping };
    }

    const csrfToken = await this.getCsrfToken(proxy);
    const userId = await this.getUserId();

    const response = await proxy.fetch({
      url: this.interpolateTemplate(healthEndpoint, this.resolveDateContext()),
      method: 'GET',
      csrfToken,
      userId,
      timeoutMs: 15000
    });

    if (!response.success) {
      return {
        success: false,
        error: response.error || 'Health check endpoint failed'
      };
    }

    return {
      success: true,
      serverData: response.data || null,
      ping
    };
  }

  async extract(_proxy, _filters = {}) {
    throw new Error('extract() must be implemented by a concrete extractor subclass');
  }

  prepareFilters(customFilters = {}) {
    return { ...(this.config.defaultFilters || {}), ...customFilters };
  }

  async getCsrfToken(proxy) {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.session) {
        const session = await chrome.storage.session.get([
          'csrfToken',
          'csrfCapturedAt',
          'csrfSource'
        ]);
        if (session?.csrfToken) {
          return session.csrfToken;
        }
      }
    } catch (error) {
      this.logger.warn('Session storage CSRF read failed', error.message);
    }

    if (proxy && typeof proxy.getCsrfTokenScan === 'function') {
      try {
        const scannedToken = await proxy.getCsrfTokenScan();
        if (scannedToken) {
          if (typeof chrome !== 'undefined' && chrome.storage?.session) {
            await chrome.storage.session.set({
              csrfToken: scannedToken,
              csrfSource: 'content-scan',
              csrfCapturedAt: Date.now()
            });
          }
          return scannedToken;
        }
      } catch (error) {
        this.logger.warn('Content CSRF scan failed', error.message);
      }
    }

    return null;
  }

  async getUserId() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.session) {
        const session = await chrome.storage.session.get(['userId']);
        if (session?.userId) {
          return session.userId;
        }
      }
    } catch (error) {
      this.logger.warn('Session storage userId read failed', error.message);
    }
    return null;
  }

  resolveDateContext(filters = {}) {
    const mode = filters.dateMode || this.config.dateMode || 'today';

    if (typeof filters.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(filters.date)) {
      const [year, month, day] = filters.date.split('-').map(Number);
      const parsed = new Date(year, month - 1, day);
      const point = this._toDateParts(parsed);
      return {
        date: point.formatted,
        startDate: point.formatted,
        endDate: point.formatted,
        start: point,
        end: point,
        timestamp: Date.now()
      };
    }

    const now = new Date();
    const endObj = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (mode === 'yesterday' || mode === 'last7days') {
      endObj.setDate(endObj.getDate() - 1);
    }

    const startObj = new Date(endObj);
    if (mode === 'last7days') {
      startObj.setDate(startObj.getDate() - 6);
    }

    const start = this._toDateParts(startObj);
    const end = this._toDateParts(endObj);

    return {
      date: end.formatted,
      startDate: start.formatted,
      endDate: end.formatted,
      start,
      end,
      timestamp: Date.now()
    };
  }

  _toDateParts(dateObj) {
    const year = dateObj.getFullYear();
    const month = dateObj.getMonth() + 1;
    const day = dateObj.getDate();
    return {
      year,
      month,
      day,
      formatted: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    };
  }

  interpolateTemplate(template, context = {}) {
    if (typeof template === 'string') {
      return template.replace(/\{\{(\w+)\}\}/g, (_, key) =>
        context[key] !== undefined ? String(context[key]) : ''
      );
    }
    if (Array.isArray(template)) {
      return template.map((item) => this.interpolateTemplate(item, context));
    }
    if (template && typeof template === 'object') {
      const result = {};
      for (const [k, v] of Object.entries(template)) {
        result[k] = this.interpolateTemplate(v, context);
      }
      return result;
    }
    return template;
  }

  rowsToCsv(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return '';
    }
    const headers = Array.from(
      rows.reduce((acc, row) => {
        Object.keys(row || {}).forEach((k) => acc.add(k));
        return acc;
      }, new Set())
    );

    const escapeCsv = (val) => {
      const str = val === null || val === undefined ? '' : String(val);
      if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const lines = [headers.map(escapeCsv).join(',')];
    for (const row of rows) {
      lines.push(headers.map((h) => escapeCsv(row?.[h])).join(','));
    }
    return lines.join('\n');
  }

  buildTimestampedFileName(prefix, dateStr, ext) {
    const now = new Date();
    const timePart = [
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0')
    ].join('');
    const safePrefix = (prefix || this.config.id || 'Export').replace(/[^a-zA-Z0-9_-]/g, '_');
    const cleanExt = String(ext || 'json').replace(/^\.+/, '');
    return `${safePrefix}_${dateStr}_${timePart}.${cleanExt}`;
  }

  generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
