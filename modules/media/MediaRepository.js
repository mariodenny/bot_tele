import { query } from '../../db.js';

export const MediaRepository = {
  async createLog({ mediaType, telegramUserId, chatId, sourceRef = null, status = 'processing' }) {
    const result = await query(
      `INSERT INTO media_logs (media_type, telegram_user_id, chat_id, source_ref, status)
       VALUES (?, ?, ?, ?, ?)`,
      [mediaType, telegramUserId, chatId, sourceRef, status]
    );
    return result.insertId;
  },

  async updateStatus(id, status, errorMessage = null) {
    await query(
      `UPDATE media_logs SET status = ?, error_message = ? WHERE id = ?`,
      [status, errorMessage, id]
    );
  },

  async findRecent(limit = 20) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    return query(`SELECT * FROM media_logs ORDER BY id DESC LIMIT ${safeLimit}`);
  },
};
