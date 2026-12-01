import { BaseExtractor } from '../base-extractor.js';

/**
 * Extracts structured tabular or CSS-selected records directly from an open
 * webpage DOM and prepares JSON/CSV payloads for local archival and n8n delivery.
 */
export class DomTableExtractor extends BaseExtractor {
  async extract(proxy, filters = {}) {
    this.logger.info('Starting DOM table/selector extraction', filters);

    const dateCtx = this.resolveDateContext(filters);
    const domConfig = this.config.domConfig || {};

    const domResponse = await proxy.extractDomData({
      tableSelector: domConfig.tableSelector || 'table',
      itemSelector: domConfig.itemSelector || '',
      fields: domConfig.fields || {}
    });

    if (!domResponse || !domResponse.success) {
      throw new Error(domResponse?.error || 'Failed to scrape structured data from the page DOM');
    }

    const rows = Array.isArray(domResponse.rows) ? domResponse.rows : [];
    if (rows.length === 0) {
      throw new Error('No matching table rows or items found on the current page');
    }

    const format = (this.config.outputFormat || 'json').toLowerCase();
    const ext = format === 'csv' ? 'csv' : 'json';
    const fileName = this.buildTimestampedFileName(
      this.config.filePrefix || this.config.id,
      dateCtx.date,
      ext
    );

    const payloadObject = {
      pipelineId: this.config.id,
      pipelineName: this.config.name,
      sourceUrl: domResponse.pageUrl || null,
      pageTitle: domResponse.pageTitle || null,
      reportDate: dateCtx.date,
      rowCount: rows.length,
      extractedAt: new Date().toISOString(),
      rows
    };

    const textContent =
      ext === 'csv' ? this.rowsToCsv(rows) : JSON.stringify(payloadObject, null, 2);
    const mimeType = ext === 'csv' ? 'text/csv' : 'application/json';

    return {
      success: true,
      deliveryMode: 'payload',
      reportDate: dateCtx.date,
      fileName,
      mimeType,
      textContent,
      webhookPayload: payloadObject,
      rowCount: rows.length,
      extractionTime: payloadObject.extractedAt
    };
  }
}
