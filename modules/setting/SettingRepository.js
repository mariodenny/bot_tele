import { query } from '../../db.js';

export const SettingRepository = {
  async findAllSettings() {
    return query(
      `SELECT id, setting_key, setting_value, description, updated_by, updated_at
       FROM settings
       ORDER BY id ASC`
    );
  },

  async findByKey(key) {
    const rows = await query(
      `SELECT id, setting_key, setting_value, description, updated_by, updated_at
       FROM settings
       WHERE setting_key = ?
       LIMIT 1`,
      [key]
    );
    return rows[0] || null;
  },

  async upsertSetting(key, value, updatedBy = 'system', description = null) {
    if (description !== null) {
      await query(
        `INSERT INTO settings (setting_key, setting_value, description, updated_by)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           setting_value = VALUES(setting_value),
           description = VALUES(description),
           updated_by = VALUES(updated_by)`,
        [key, String(value), description, updatedBy]
      );
    } else {
      await query(
        `INSERT INTO settings (setting_key, setting_value, updated_by)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
           setting_value = VALUES(setting_value),
           updated_by = VALUES(updated_by)`,
        [key, String(value), updatedBy]
      );
    }
  },

  // --- Allowed Groups ---
  async findAllGroups() {
    return query(
      `SELECT id, chat_id, title, chat_type, ai_enabled, is_active, rtmp_url, rtmp_key, added_by, created_at, updated_at
       FROM allowed_groups
       ORDER BY created_at DESC`
    );
  },

  async findActiveGroups() {
    return query(
      `SELECT id, chat_id, title, chat_type, ai_enabled, is_active, rtmp_url, rtmp_key, added_by
       FROM allowed_groups
       WHERE is_active = 1
       ORDER BY id ASC`
    );
  },

  async findGroupByChatId(chatId) {
    const rows = await query(
      `SELECT id, chat_id, title, chat_type, ai_enabled, is_active, rtmp_url, rtmp_key, added_by
       FROM allowed_groups
       WHERE chat_id = ?
       LIMIT 1`,
      [chatId]
    );
    return rows[0] || null;
  },

  async updateGroupRtmp(chatId, rtmpUrl, rtmpKey) {
    await query(
      `UPDATE allowed_groups
       SET rtmp_url = ?, rtmp_key = ?
       WHERE chat_id = ?`,
      [rtmpUrl, rtmpKey, chatId]
    );
    return this.findGroupByChatId(chatId);
  },

  async upsertGroup({ chatId, title, chatType = 'supergroup', addedBy = null, aiEnabled = 1, isActive = 1 }) {
    await query(
      `INSERT INTO allowed_groups (chat_id, title, chat_type, ai_enabled, is_active, added_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         title = VALUES(title),
         chat_type = VALUES(chat_type),
         is_active = VALUES(is_active)`,
      [chatId, title, chatType, aiEnabled ? 1 : 0, isActive ? 1 : 0, addedBy]
    );
    return this.findGroupByChatId(chatId);
  },

  async updateGroupAi(chatId, aiEnabled) {
    await query(`UPDATE allowed_groups SET ai_enabled = ? WHERE chat_id = ?`, [
      aiEnabled ? 1 : 0,
      chatId,
    ]);
  },

  async updateGroupActive(id, isActive) {
    await query(`UPDATE allowed_groups SET is_active = ? WHERE id = ?`, [isActive ? 1 : 0, id]);
  },

  async deleteGroup(id) {
    await query(`DELETE FROM allowed_groups WHERE id = ?`, [id]);
  },
};
