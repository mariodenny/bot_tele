import { query } from '../../db.js';

export const ChatRepository = {
  async createLog({
    direction,
    chatId,
    chatTitle = null,
    messageId = null,
    senderId = null,
    senderName = null,
    targetChatId = null,
    replyToMessageId = null,
    messageText = null,
    isAiReply = false,
  }) {
    const result = await query(
      `INSERT INTO chat_logs
       (direction, chat_id, chat_title, message_id, sender_id, sender_name, target_chat_id, reply_to_message_id, message_text, is_ai_reply)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        direction,
        chatId,
        chatTitle,
        messageId,
        senderId,
        senderName,
        targetChatId,
        replyToMessageId,
        messageText,
        isAiReply ? 1 : 0,
      ]
    );
    return result.insertId;
  },

  async findRecentLogs(limit = 50, chatId = null) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    if (chatId) {
      return query(
        `SELECT * FROM chat_logs
         WHERE chat_id = ?
         ORDER BY id DESC
         LIMIT ${safeLimit}`,
        [Number(chatId)]
      );
    }
    return query(
      `SELECT * FROM chat_logs
       ORDER BY id DESC
       LIMIT ${safeLimit}`
    );
  },

  async findRecentContextForChat(chatId, limit = 8) {
    const safeLimit = Math.min(Math.max(Number(limit) || 8, 1), 20);
    const rows = await query(
      `SELECT direction, sender_name, message_text, is_ai_reply, created_at
       FROM chat_logs
       WHERE chat_id = ? AND message_text IS NOT NULL AND message_text != ''
       ORDER BY id DESC
       LIMIT ${safeLimit}`,
      [Number(chatId)]
    );
    return rows.reverse();
  },

  async findDistinctChats() {
    return query(
      `SELECT chat_id,
              MAX(chat_title) AS chat_title,
              COUNT(*) AS message_count,
              MAX(created_at) AS last_activity
       FROM chat_logs
       GROUP BY chat_id
       ORDER BY last_activity DESC
       LIMIT 50`
    );
  },

  async countTodayMessages() {
    const rows = await query(
      `SELECT COUNT(*) AS total FROM chat_logs WHERE DATE(created_at) = CURDATE()`
    );
    return rows[0]?.total || 0;
  },
};
