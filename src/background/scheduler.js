import { CONSTANTS } from '../shared/constants.js';
import { StorageManager } from '../shared/storage.js';
import { Logger } from '../shared/logger.js';

const logger = new Logger('Scheduler');

export class Scheduler {
  constructor(extractCallback) {
    this.extractCallback = extractCallback;
    this.schedules = {};
    this.readyPromise = this._loadSchedulesFromStorage();
  }

  async _loadSchedulesFromStorage() {
    try {
      const stored = await StorageManager.get(CONSTANTS.STORAGE_KEYS.SCHEDULES, {});
      this.schedules = stored || {};
      logger.info('Loaded schedules from storage', {
        count: Object.keys(this.schedules).length
      });
    } catch (error) {
      logger.error('Failed to load schedules from storage', error);
      this.schedules = {};
    }
  }

  async addSchedule(pipelineId, time = '08:00', enabled = true) {
    await this._loadSchedulesFromStorage();

    this.schedules[pipelineId] = {
      time,
      enabled,
      createdAt: new Date().toISOString()
    };

    await StorageManager.set(CONSTANTS.STORAGE_KEYS.SCHEDULES, this.schedules);

    if (enabled) {
      await this._createAlarm(pipelineId, time);
    }

    logger.info('Schedule saved', { pipelineId, time, enabled });
    return { success: true };
  }

  async removeSchedule(pipelineId) {
    await this._loadSchedulesFromStorage();

    delete this.schedules[pipelineId];
    await StorageManager.set(CONSTANTS.STORAGE_KEYS.SCHEDULES, this.schedules);
    await chrome.alarms.clear(`schedule_${pipelineId}`);

    logger.info('Schedule removed', { pipelineId });
    return { success: true };
  }

  async getAllSchedules() {
    await this._loadSchedulesFromStorage();
    return this.schedules;
  }

  async _createAlarm(pipelineId, time) {
    const [hours, minutes] = String(time).split(':').map(Number);

    const now = new Date();
    const scheduledTime = new Date();
    scheduledTime.setHours(hours || 0, minutes || 0, 0, 0);

    if (scheduledTime <= now) {
      scheduledTime.setDate(scheduledTime.getDate() + 1);
    }

    const alarmName = `schedule_${pipelineId}`;
    await chrome.alarms.clear(alarmName);
    await chrome.alarms.create(alarmName, {
      when: scheduledTime.getTime(),
      periodInMinutes: 24 * 60
    });

    logger.info('Daily alarm scheduled', {
      alarmName,
      time,
      nextRun: scheduledTime.toISOString()
    });
  }
}
