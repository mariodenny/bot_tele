import { SettingRepository } from './SettingRepository.js';

export const SettingService = {
  async getAllSettingsMap() {
    const rows = await SettingRepository.findAllSettings();
    const map = {};
    for (const row of rows) {
      map[row.setting_key] = row.setting_value;
    }
    return map;
  },

  async getAllSettingsList() {
    return SettingRepository.findAllSettings();
  },

  async getSetting(key, defaultValue = null) {
    const row = await SettingRepository.findByKey(key);
    return row ? row.setting_value : defaultValue;
  },

  async getBoolean(key, defaultValue = false) {
    const val = await this.getSetting(key, null);
    if (val === null || val === undefined) return defaultValue;
    return val === 'true' || val === '1' || val === 'on';
  },

  async setSetting(key, value, updatedBy = 'admin') {
    await SettingRepository.upsertSetting(key, value, updatedBy);
    return this.getSetting(key);
  },

  async isAiEnabled(chatId = null) {
    const globalEnabled = await this.getBoolean('ai_enabled', true);
    if (!globalEnabled) return false;

    if (chatId !== null && chatId !== undefined) {
      const group = await SettingRepository.findGroupByChatId(chatId);
      if (group) {
        return Boolean(group.ai_enabled);
      }
    }
    return true;
  },

  async setAiEnabled(enabled, updatedBy = 'telegram', chatId = null) {
    const boolVal = Boolean(enabled);
    if (chatId !== null && chatId !== undefined) {
      const group = await SettingRepository.findGroupByChatId(chatId);
      if (group) {
        await SettingRepository.updateGroupAi(chatId, boolVal);
        // If turning ON for a group while global is OFF, keep global aware or turn global ON too
        if (boolVal) {
          await SettingRepository.upsertSetting('ai_enabled', 'true', updatedBy);
        }
        return boolVal;
      }
    }
    await SettingRepository.upsertSetting('ai_enabled', boolVal ? 'true' : 'false', updatedBy);
    return boolVal;
  },

  async updateGeneralSettings(payload, updatedBy = 'admin') {
    const updates = {
      ai_enabled: payload.ai_enabled ? 'true' : 'false',
      ai_auto_reply_group: payload.ai_auto_reply_group ? 'true' : 'false',
      group_access_only: payload.group_access_only ? 'true' : 'false',
      ai_model: (payload.ai_model || process.env.GROQ_MODEL || 'openai/gpt-oss-120b').trim(),
      ai_system_prompt: (payload.ai_system_prompt || '').trim(),
      work_start_time: (payload.work_start_time || '09:00').trim(),
      work_end_time: (payload.work_end_time || '17:00').trim(),
      break_start_time: (payload.break_start_time || '12:00').trim(),
      break_end_time: (payload.break_end_time || '13:00').trim(),
      break_duration_minutes: String(Math.max(1, Number(payload.break_duration_minutes) || 60)),
    };

    for (const [key, value] of Object.entries(updates)) {
      await SettingRepository.upsertSetting(key, value, updatedBy);
    }
    return updates;
  },

  async getAttendanceSchedule() {
    const map = await this.getAllSettingsMap();
    return {
      workStart: map.work_start_time || '09:00',
      workEnd: map.work_end_time || '17:00',
      breakStart: map.break_start_time || '12:00',
      breakEnd: map.break_end_time || '13:00',
      breakDurationMinutes: Number(map.break_duration_minutes || 60),
    };
  },

  async setWorkHours(startTime, endTime, updatedBy = 'telegram') {
    const hhmmRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    const s = (startTime || '').trim();
    const e = (endTime || '').trim();
    if (!hhmmRegex.test(s) || !hhmmRegex.test(e)) {
      throw new Error('Invalid format. Use HH:mm - HH:mm (example: 08:30 - 17:30).');
    }
    await SettingRepository.upsertSetting('work_start_time', s, updatedBy);
    await SettingRepository.upsertSetting('work_end_time', e, updatedBy);
    return { workStart: s, workEnd: e };
  },

  async setBreakHours(startTime, endTime, updatedBy = 'telegram') {
    const hhmmRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    const s = (startTime || '').trim();
    const e = (endTime || '').trim();
    if (!hhmmRegex.test(s) || !hhmmRegex.test(e)) {
      throw new Error('Invalid format. Use HH:mm - HH:mm (example: 12:00 - 13:00).');
    }
    const [sh, sm] = s.split(':').map(Number);
    const [eh, em] = e.split(':').map(Number);
    let diffMin = eh * 60 + em - (sh * 60 + sm);
    if (diffMin <= 0) diffMin = 60;

    await SettingRepository.upsertSetting('break_start_time', s, updatedBy);
    await SettingRepository.upsertSetting('break_end_time', e, updatedBy);
    await SettingRepository.upsertSetting('break_duration_minutes', String(diffMin), updatedBy);
    return { breakStart: s, breakEnd: e, breakDurationMinutes: diffMin };
  },

  // --- Allowed Groups ---
  async getAllGroups() {
    return SettingRepository.findAllGroups();
  },

  async getActiveGroups() {
    return SettingRepository.findActiveGroups();
  },

  async registerGroup({ chatId, title, chatType = 'supergroup', addedBy = null }) {
    const numericId = Number(chatId);
    if (Number.isNaN(numericId)) {
      throw new Error('Invalid Telegram Group Chat ID.');
    }
    return SettingRepository.upsertGroup({
      chatId: numericId,
      title: (title || `Group ${numericId}`).trim(),
      chatType,
      addedBy,
      aiEnabled: 1,
      isActive: 1,
    });
  },

  async toggleGroupActive(id, isActive) {
    await SettingRepository.updateGroupActive(Number(id), Boolean(isActive));
  },

  async toggleGroupAi(chatId, aiEnabled) {
    await SettingRepository.updateGroupAi(Number(chatId), Boolean(aiEnabled));
  },

  async removeGroup(id) {
    await SettingRepository.deleteGroup(Number(id));
  },

  async getGroupStreamConfig(chatId) {
    const group = await SettingRepository.findGroupByChatId(Number(chatId));
    if (group && group.rtmp_url && group.rtmp_key) {
      return {
        rtmpUrl: group.rtmp_url.trim(),
        rtmpKey: group.rtmp_key.trim(),
        source: 'group',
      };
    }

    const envUrl = (process.env.DEFAULT_RTMP_URL || '').trim();
    const envKey = (process.env.DEFAULT_RTMP_KEY || '').trim();
    if (envUrl && envKey) {
      return {
        rtmpUrl: envUrl,
        rtmpKey: envKey,
        source: 'env',
      };
    }

    return null;
  },

  async setGroupStreamConfig({ chatId, title = null, chatType = 'supergroup', rtmpUrl, rtmpKey, addedBy = null }) {
    const cleanUrl = (rtmpUrl || '').trim();
    const cleanKey = (rtmpKey || '').trim();

    if (!/^rtmps?:\/\//i.test(cleanUrl)) {
      throw new Error('RTMP Server URL must start with rtmps:// or rtmp:// (e.g. rtmps://dc4-1.rtmp.t.me/s/).');
    }
    if (!cleanKey || cleanKey.length < 6) {
      throw new Error('RTMP Stream Key is required.');
    }

    const numericId = Number(chatId);
    if (Number.isNaN(numericId)) {
      throw new Error('Invalid Telegram Group Chat ID.');
    }

    const existing = await SettingRepository.findGroupByChatId(numericId);
    if (!existing) {
      await SettingRepository.upsertGroup({
        chatId: numericId,
        title: title || `Group ${numericId}`,
        chatType,
        addedBy,
        aiEnabled: 1,
        isActive: 1,
      });
    }

    return SettingRepository.updateGroupRtmp(numericId, cleanUrl, cleanKey);
  },
};
