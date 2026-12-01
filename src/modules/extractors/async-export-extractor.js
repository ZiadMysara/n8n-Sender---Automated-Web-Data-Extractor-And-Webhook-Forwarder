import { BaseExtractor } from '../base-extractor.js';
import { CONFIG } from '../../config.js';

/**
 * Enterprise 3-step asynchronous report export extractor:
 *   Step 1: Execute initial query / session preparation request
 *   Step 2: Trigger server-side file export job with report marker
 *   Step 3: Poll async activities/jobs API until SUCCEED/COMPLETED and extract file path
 *   Step 4: Build authenticated download URL candidates for local download & n8n binary streaming
 */
export class AsyncExportExtractor extends BaseExtractor {
  constructor(pipelineConfig) {
    super(pipelineConfig);
    const asyncCfg = pipelineConfig.asyncConfig || {};
    this.expectedFileMarkers = (asyncCfg.expectedFileMarkers || []).map((m) =>
      String(m).toLowerCase()
    );
    this.currentExportMarker = null;
  }

  async extract(proxy, filters = {}) {
    this.logger.info('=== Async Export Pipeline started ===', filters);
    this.currentExportMarker = null;

    const asyncCfg = this.config.asyncConfig || {};
    const endpoints = asyncCfg.endpoints || {};

    if (!endpoints.triggerExport || !endpoints.pollActivities || !endpoints.fileDownload) {
      throw new Error(
        `Pipeline "${this.config.id}" requires triggerExport, pollActivities, and fileDownload endpoints in src/config.js`
      );
    }

    const dateCtx = this.resolveDateContext(filters);
    const reportDate = dateCtx.end.formatted;
    this.logger.info('Resolved date context', dateCtx);

    const csrfToken = await this.getCsrfToken(proxy);
    const requireCsrf =
      asyncCfg.requireCsrfToken ?? CONFIG.auth.requireCsrfToken ?? false;

    if (requireCsrf && !csrfToken) {
      throw new Error(
        'No CSRF token captured yet. Refresh the target portal tab and interact with the page once.'
      );
    }

    const userId = await this.getUserId();
    const exportStartedAt = Date.now();
    const queryPayload = this._buildQueryPayload(dateCtx);

    let initialQueryData = {};
    if (endpoints.initialQuery) {
      this.logger.info('Step 1: Sending initial query request');
      const queryResponse = await proxy.fetch({
        url: endpoints.initialQuery,
        method: 'POST',
        body: queryPayload,
        csrfToken,
        userId,
        timeoutMs: 90000
      });

      if (!queryResponse.success) {
        throw new Error(`Initial query failed: ${queryResponse.error || 'unknown error'}`);
      }
      initialQueryData = queryResponse.data || {};
      await this.sleep(300);
    }

    this.logger.info('Step 2: Triggering server-side export job');
    const exportResponse = await this._sendExportRequest(
      proxy,
      queryPayload,
      csrfToken,
      userId,
      initialQueryData
    );

    if (!exportResponse.success) {
      throw new Error(`Export trigger failed: ${exportResponse.error || 'unknown error'}`);
    }

    this.logger.info('Step 3: Polling async job activities API for generated file...');
    const filePath = await this._waitForFilePath(
      proxy,
      csrfToken,
      userId,
      exportStartedAt,
      true,
      asyncCfg.maxPollAttempts || 30,
      asyncCfg.pollIntervalMs || 2000
    );

    if (!filePath) {
      throw new Error(
        `Timed out waiting for exported file path from ${endpoints.pollActivities}`
      );
    }

    this.logger.info('Resolved exported file path', { filePath });

    const ext = this.config.fileExtension || 'csv';
    const fileName =
      this.config.dateMode === 'last7days'
        ? this.buildTimestampedFileName(
            this.config.filePrefix || this.config.id,
            `${dateCtx.startDate}_to_${dateCtx.endDate}`,
            ext
          )
        : this.buildTimestampedFileName(
            this.config.filePrefix || this.config.id,
            reportDate,
            ext
          );

    const downloadCandidates = this._buildDownloadCandidates(filePath);
    if (!downloadCandidates.length) {
      throw new Error('Could not build valid download URL candidates for exported file');
    }

    return {
      success: true,
      deliveryMode: 'file-url',
      reportDate,
      fileName,
      filePath,
      mimeType: this.config.contentType || 'text/csv',
      downloadCandidates,
      reportMarker: this.currentExportMarker || '',
      extractionTime: new Date().toISOString()
    };
  }

  _buildQueryPayload(dateCtx) {
    const asyncCfg = this.config.asyncConfig || {};
    const baseTemplate = this.interpolateTemplate(
      JSON.parse(JSON.stringify(asyncCfg.queryPayloadTemplate || {})),
      dateCtx
    );

    const now = new Date();
    const queryTimestamp = `${dateCtx.end.formatted} ${String(now.getHours()).padStart(
      2,
      '0'
    )}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    return {
      ...baseTemplate,
      requestId: this.generateUUID(),
      queryTimestamp,
      timeRange: {
        startDate: dateCtx.start.formatted,
        endDate: dateCtx.end.formatted,
        startParts: dateCtx.start,
        endParts: dateCtx.end
      }
    };
  }

  async _sendExportRequest(proxy, queryPayload, csrfToken, userId, initialQueryData) {
    const asyncCfg = this.config.asyncConfig || {};
    const iteratorIds = this._findIteratorIds(initialQueryData);
    const prefix = asyncCfg.reportTitlePrefix || this.config.id;
    const queryTitle = `${prefix}(${queryPayload.queryTimestamp})`;

    this.currentExportMarker = `${prefix}(${queryPayload.queryTimestamp.replace(
      /:/g,
      ''
    )})`.toLowerCase();

    const exportPayload = {
      columns: asyncCfg.exportColumns || [],
      queryCondition: {
        ...queryPayload,
        iteratorId: iteratorIds.iteratorId,
        sessionIteratorId: iteratorIds.sessionIteratorId
      },
      iteratorId: iteratorIds.iteratorId,
      reportTitle: queryTitle
    };

    return await proxy.fetch({
      url: asyncCfg.endpoints.triggerExport,
      method: 'POST',
      body: exportPayload,
      csrfToken,
      userId,
      timeoutMs: 120000
    });
  }

  async _waitForFilePath(
    proxy,
    csrfToken,
    userId,
    exportStartedAt,
    strict = true,
    maxTries = 30,
    delayMs = 2000
  ) {
    const pollEndpoint = this.config.asyncConfig.endpoints.pollActivities;

    for (let attempt = 1; attempt <= maxTries; attempt++) {
      this.logger.info(`Polling job activities (${attempt}/${maxTries})`);

      try {
        const separator = pollEndpoint.includes('?') ? '&' : '?';
        const activitiesResponse = await proxy.fetch({
          url: `${pollEndpoint}${separator}_ts=${Date.now()}`,
          method: 'GET',
          csrfToken,
          userId,
          timeoutMs: 30000
        });

        const list = Array.isArray(activitiesResponse?.data)
          ? activitiesResponse.data
          : Array.isArray(activitiesResponse?.data?.items)
            ? activitiesResponse.data.items
            : null;

        if (activitiesResponse.success && list) {
          for (const activity of list) {
            const createdRaw = activity.createTime || activity.createdAt;
            if (createdRaw) {
              const activityTime = new Date(createdRaw).getTime();
              if (!Number.isNaN(activityTime) && activityTime < exportStartedAt - 5000) {
                continue;
              }
            }

            const status = String(activity.status || '').toUpperCase();
            if (status !== 'SUCCEED' && status !== 'COMPLETED' && status !== 'SUCCESS') {
              this.logger.info('Export job still running', {
                jobId: activity.activityId || activity.jobId,
                status: activity.status,
                progress: activity.progress
              });
              continue;
            }

            const files = activity.reportFiles || activity.files || [];
            for (const file of files) {
              const rawUrl = typeof file === 'string' ? file : file?.url || file?.filePath;
              if (!rawUrl) continue;

              const extracted = this._extractPathFromString(rawUrl, strict);
              if (extracted) {
                return extracted;
              }
            }
          }
        }
      } catch (error) {
        this.logger.warn('Activities poll attempt error', error.message);
      }

      if (attempt < maxTries) {
        await this.sleep(delayMs);
      }
    }

    return null;
  }

  _extractPathFromString(value, strict = true) {
    if (!value) return null;
    let text = String(value);

    try {
      if (text.includes('filePath=')) {
        const parsedUrl = new URL(text, CONFIG.targetSite.baseUrl);
        const param = parsedUrl.searchParams.get('filePath');
        if (param) {
          const candidate = decodeURIComponent(param);
          if (this._isExpectedReportPath(candidate, strict)) {
            return candidate;
          }
        }
      }
    } catch (_) {
      // Fall through to pattern matching
    }

    try {
      if (text.includes('%')) {
        text = decodeURIComponent(text);
      }
    } catch (_) {
      // Ignore malformed percent-encoding
    }

    const uuidFilePattern =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/.+\.(xlsx|xls|csv|json|txt|xml)/i;
    const match = text.match(uuidFilePattern);
    if (match && this._isExpectedReportPath(match[0], strict)) {
      return match[0];
    }

    if (this._isExpectedReportPath(text, strict) && /\.(xlsx|xls|csv|json|txt|xml)$/i.test(text)) {
      return text;
    }

    return null;
  }

  _isExpectedReportPath(path, strict = true) {
    if (!path) return false;
    let text = String(path);

    for (let i = 0; i < 2; i++) {
      try {
        if (text.includes('%')) {
          text = decodeURIComponent(text);
        }
      } catch (_) {
        // Ignore
      }
    }

    text = text.replace(/\+/g, ' ').toLowerCase();

    if (strict && this.currentExportMarker) {
      return text.includes(this.currentExportMarker.toLowerCase());
    }

    if (this.expectedFileMarkers.length === 0) {
      return true;
    }

    return this.expectedFileMarkers.some((marker) => text.includes(marker));
  }

  _buildDownloadCandidates(filePath) {
    const candidates = [];

    if (filePath && this._isExpectedReportPath(filePath, true)) {
      let normalized = filePath;
      try {
        if (normalized.includes('%')) {
          normalized = decodeURIComponent(normalized);
        }
      } catch (_) {
        // Ignore
      }

      normalized = normalized.replace(/^\/+/, '');
      const encodedPlus = encodeURIComponent(normalized).replace(/%20/g, '+');
      const encodedPercent = encodeURIComponent(normalized);
      const base = this.config.asyncConfig.endpoints.fileDownload;
      const sep = base.includes('?') ? '&' : '?';

      candidates.push(`${base}${sep}filePath=${encodedPlus}&forceDownload=true`);
      candidates.push(`${base}${sep}filePath=${encodedPercent}&forceDownload=true`);
    }

    return [...new Set(candidates)];
  }

  _findIteratorIds(data) {
    const iteratorId = this._findValidIdValue(data, [
      'iteratorId',
      'cursorId',
      'queryId',
      'jobToken'
    ]);
    const sessionIteratorId = this._findValidIdValue(data, [
      'sessionIteratorId',
      'iteratorId',
      'queryId'
    ]);
    return {
      iteratorId: iteratorId ?? -1,
      sessionIteratorId: sessionIteratorId ?? iteratorId ?? -1
    };
  }

  _findValidIdValue(node, keyNames, depth = 0) {
    if (depth > 8 || node === null || node === undefined || typeof node !== 'object') {
      return null;
    }

    if (!Array.isArray(node)) {
      for (const key of keyNames) {
        if (node[key] !== undefined && this._isValidId(node[key])) {
          return node[key];
        }
      }
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        const found = this._findValidIdValue(item, keyNames, depth + 1);
        if (found !== null) return found;
      }
      return null;
    }

    for (const key of Object.keys(node)) {
      const found = this._findValidIdValue(node[key], keyNames, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }

  _isValidId(value) {
    if (typeof value === 'number') return value !== -1;
    if (typeof value === 'string') return value !== '' && value !== '-1';
    return false;
  }
}
