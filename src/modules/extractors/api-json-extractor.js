import { BaseExtractor } from '../base-extractor.js';
import { CONFIG } from '../../config.js';

/**
 * Calls an authenticated REST API endpoint from within the active browser tab
 * (automatically inheriting cookies and captured CSRF/session headers) and
 * forwards the response payload to n8n.
 */
export class ApiJsonExtractor extends BaseExtractor {
  async extract(proxy, filters = {}) {
    this.logger.info('Starting authenticated API extraction', filters);

    const dateCtx = this.resolveDateContext(filters);
    const apiConfig = this.config.apiConfig || {};

    if (!apiConfig.endpoint) {
      throw new Error(`Pipeline "${this.config.id}" is missing apiConfig.endpoint in src/config.js`);
    }

    const csrfToken = await this.getCsrfToken(proxy);
    const requireCsrf =
      apiConfig.requireCsrfToken ?? CONFIG.auth.requireCsrfToken ?? false;

    if (requireCsrf && !csrfToken) {
      throw new Error(
        'CSRF token required but not captured yet. Refresh the target webpage and interact with it once.'
      );
    }

    const userId = await this.getUserId();
    const resolvedEndpoint = this.interpolateTemplate(apiConfig.endpoint, dateCtx);
    const method = (apiConfig.method || 'GET').toUpperCase();
    const body =
      method !== 'GET' && apiConfig.bodyTemplate
        ? this.interpolateTemplate(apiConfig.bodyTemplate, dateCtx)
        : null;

    const response = await proxy.fetch({
      url: resolvedEndpoint,
      method,
      body,
      csrfToken,
      userId,
      extraHeaders: apiConfig.headers || {},
      responseType: 'json',
      timeoutMs: apiConfig.timeoutMs || 60000
    });

    if (!response || !response.success) {
      throw new Error(response?.error || 'Authenticated API request failed');
    }

    const payloadObject = {
      pipelineId: this.config.id,
      pipelineName: this.config.name,
      endpoint: resolvedEndpoint,
      reportDate: dateCtx.date,
      extractedAt: new Date().toISOString(),
      data: response.data
    };

    const fileName = this.buildTimestampedFileName(
      this.config.filePrefix || this.config.id,
      dateCtx.date,
      'json'
    );

    return {
      success: true,
      deliveryMode: 'payload',
      reportDate: dateCtx.date,
      fileName,
      mimeType: 'application/json',
      textContent: JSON.stringify(payloadObject, null, 2),
      webhookPayload: payloadObject,
      extractionTime: payloadObject.extractedAt
    };
  }
}
