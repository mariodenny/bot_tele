import { ChatRepository } from './ChatRepository.js';

let botInstanceRef = null;

export const ChatService = {
  setBotInstance(bot) {
    botInstanceRef = bot;
  },

  async logMessage(data) {
    return ChatRepository.createLog(data);
  },

  async getRecentLogs(limit = 50, chatId = null) {
    return ChatRepository.findRecentLogs(limit, chatId);
  },

  async getConversationContext(chatId, limit = 8) {
    return ChatRepository.findRecentContextForChat(chatId, limit);
  },

  async getKnownChats() {
    return ChatRepository.findDistinctChats();
  },

  async countTodayMessages() {
    return ChatRepository.countTodayMessages();
  },

  async sendReply({ chatId, text, replyToMessageId = null, senderName = 'Admin Panel' }) {
    if (!botInstanceRef) {
      throw new Error('Telegram bot is not running.');
    }
    const numericChatId = Number(chatId);
    if (Number.isNaN(numericChatId)) {
      throw new Error('Invalid target Chat ID.');
    }
    if (!text || !text.trim()) {
      throw new Error('Reply message cannot be empty.');
    }

    const extra = {};
    if (replyToMessageId && !Number.isNaN(Number(replyToMessageId))) {
      extra.reply_parameters = { message_id: Number(replyToMessageId) };
    }

    const sent = await botInstanceRef.telegram.sendMessage(numericChatId, text.trim(), extra);

    await ChatRepository.createLog({
      direction: 'outgoing',
      chatId: numericChatId,
      messageId: sent.message_id,
      senderName,
      replyToMessageId: replyToMessageId ? Number(replyToMessageId) : null,
      messageText: text.trim(),
      isAiReply: false,
    });

    return sent;
  },

  async forwardMessage({ fromChatId, toChatId, messageId, senderName = 'Admin Panel' }) {
    if (!botInstanceRef) {
      throw new Error('Telegram bot is not running.');
    }
    const numericFrom = Number(fromChatId);
    const numericTo = Number(toChatId);
    const numericMsg = Number(messageId);

    if (Number.isNaN(numericFrom) || Number.isNaN(numericTo) || Number.isNaN(numericMsg)) {
      throw new Error('fromChatId, toChatId, and messageId must be valid numbers.');
    }

    const forwarded = await botInstanceRef.telegram.forwardMessage(
      numericTo,
      numericFrom,
      numericMsg
    );

    await ChatRepository.createLog({
      direction: 'forwarded',
      chatId: numericFrom,
      messageId: numericMsg,
      senderName,
      targetChatId: numericTo,
      messageText: `Forwarded message #${numericMsg} from ${numericFrom} to ${numericTo}`,
      isAiReply: false,
    });

    return forwarded;
  },
};
