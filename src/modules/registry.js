import { CONFIG } from '../config.js';
import { DomTableExtractor } from './extractors/dom-table-extractor.js';
import { ApiJsonExtractor } from './extractors/api-json-extractor.js';
import { AsyncExportExtractor } from './extractors/async-export-extractor.js';

/**
 * Dynamically builds and registers extraction pipelines from `src/config.js`.
 * Adding or modifying pipelines requires editing ONLY `src/config.js`.
 */
export class PipelineRegistry {
  constructor(config = CONFIG) {
    this.tools = new Map();
    this._registerConfiguredPipelines(config);
  }

  _registerConfiguredPipelines(config) {
    const pipelines = Array.isArray(config?.pipelines) ? config.pipelines : [];

    for (const pipelineCfg of pipelines) {
      if (pipelineCfg.enabled === false) continue;

      const extractor = this._createExtractor(pipelineCfg);
      this.register(extractor);
    }
  }

  _createExtractor(pipelineCfg) {
    switch (pipelineCfg.type) {
      case 'dom-table':
        return new DomTableExtractor(pipelineCfg);
      case 'api-json':
        return new ApiJsonExtractor(pipelineCfg);
      case 'async-export':
        return new AsyncExportExtractor(pipelineCfg);
      default:
        throw new Error(
          `Unsupported pipeline type "${pipelineCfg.type}" for pipeline "${pipelineCfg.id}" in src/config.js`
        );
    }
  }

  register(tool) {
    if (!tool.metadata || !tool.metadata.id) {
      throw new Error('Extractor must expose a valid metadata.id');
    }
    this.tools.set(tool.metadata.id, tool);
    console.log(`[PipelineRegistry] Registered pipeline: ${tool.metadata.name} (${tool.metadata.type})`);
  }

  getTool(toolId) {
    const tool = this.tools.get(toolId);
    if (!tool) {
      throw new Error(`Pipeline not found: ${toolId}`);
    }
    return tool;
  }

  getAllTools() {
    return Array.from(this.tools.values()).map((tool) => tool.metadata);
  }

  getToolByUrl(url) {
    for (const tool of this.tools.values()) {
      if (this._matchUrl(url, tool.metadata.matchUrl)) {
        return tool;
      }
    }
    return null;
  }

  _matchUrl(url, pattern) {
    const escaped = String(pattern || '')
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    const regex = new RegExp(`^${escaped}$`, 'i');
    return regex.test(url);
  }
}

export const toolRegistry = new PipelineRegistry();
