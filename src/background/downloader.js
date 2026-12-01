import { CONSTANTS } from '../shared/constants.js';
import { Logger } from '../shared/logger.js';

const logger = new Logger('Downloader');

export class Downloader {
  /**
   * Downloads a file from a Base64 string using Chrome's Download Manager.
   */
  static async downloadBase64(
    fileName,
    base64Data,
    mimeType = 'application/octet-stream',
    subFolder = ''
  ) {
    const dataUrl = `data:${mimeType};base64,${base64Data}`;
    const fullPath = subFolder
      ? `${CONSTANTS.DOWNLOAD_FOLDER}/${subFolder}/${fileName}`
      : `${CONSTANTS.DOWNLOAD_FOLDER}/${fileName}`;

    logger.info('Saving local file from base64', { fileName, fullPath });
    return await this._triggerDownload(dataUrl, fullPath);
  }

  /**
   * Downloads a UTF-8 text payload (JSON, CSV, XML, etc.) locally.
   */
  static async downloadText(
    fileName,
    textContent,
    mimeType = 'application/json',
    subFolder = ''
  ) {
    const encoded = encodeURIComponent(textContent);
    const dataUrl = `data:${mimeType};charset=utf-8,${encoded}`;
    const fullPath = subFolder
      ? `${CONSTANTS.DOWNLOAD_FOLDER}/${subFolder}/${fileName}`
      : `${CONSTANTS.DOWNLOAD_FOLDER}/${fileName}`;

    logger.info('Saving local text export', { fileName, fullPath });
    return await this._triggerDownload(dataUrl, fullPath);
  }

  /**
   * Downloads a file directly from an HTTP/HTTPS URL via Chrome's Download Manager.
   */
  static async downloadUrl(url, relativePath) {
    const fullPath = `${CONSTANTS.DOWNLOAD_FOLDER}/${relativePath}`;
    logger.info('Saving local file from URL', { url, fullPath });
    return await this._triggerDownload(url, fullPath);
  }

  static async _triggerDownload(url, filename) {
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download(
        {
          url,
          filename,
          saveAs: false
        },
        (id) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(id);
          }
        }
      );
    });

    await this.waitForDownload(downloadId);
    return { success: true, downloadId };
  }

  static waitForDownload(downloadId, timeoutMs = 180000) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.downloads.onChanged.removeListener(listener);
        reject(new Error('Download timed out'));
      }, timeoutMs);

      const listener = (delta) => {
        if (delta.id !== downloadId) return;

        if (delta.state?.current === 'complete') {
          clearTimeout(timeout);
          chrome.downloads.onChanged.removeListener(listener);
          resolve({ success: true });
        } else if (delta.state?.current === 'interrupted') {
          clearTimeout(timeout);
          chrome.downloads.onChanged.removeListener(listener);
          reject(new Error(delta.error?.current || 'Download interrupted'));
        }
      };

      chrome.downloads.onChanged.addListener(listener);
    });
  }
}
