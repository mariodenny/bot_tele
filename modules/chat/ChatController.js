import { ChatService } from './ChatService.js';
import { SettingService } from '../setting/SettingService.js';

export const ChatController = {
  async index(req, res) {
    try {
      const selectedChatId = req.query.chat_id || null;
      const [logs, knownChats, groups] = await Promise.all([
        ChatService.getRecentLogs(80, selectedChatId),
        ChatService.getKnownChats(),
        SettingService.getAllGroups(),
      ]);

      res.render('chat/index', {
        title: 'Chat Reply & Forwarding',
        activeMenu: 'chat',
        logs,
        knownChats,
        groups,
        selectedChatId,
        success: req.query.success || null,
        error: req.query.error || null,
      });
    } catch (error) {
      res.status(500).render('error', { title: 'Error', message: error.message });
    }
  },

  async reply(req, res) {
    try {
      const { chat_id, message_text, reply_to_message_id } = req.body;
      const senderName = req.session?.user?.full_name || 'Admin Panel';
      await ChatService.sendReply({
        chatId: chat_id,
        text: message_text,
        replyToMessageId: reply_to_message_id || null,
        senderName,
      });
      res.redirect(`/chat?chat_id=${encodeURIComponent(chat_id)}&success=Reply+sent+to+Telegram`);
    } catch (error) {
      res.redirect(`/chat?error=${encodeURIComponent(error.message)}`);
    }
  },

  async forward(req, res) {
    try {
      const { from_chat_id, to_chat_id, message_id } = req.body;
      const senderName = req.session?.user?.full_name || 'Admin Panel';
      await ChatService.forwardMessage({
        fromChatId: from_chat_id,
        toChatId: to_chat_id,
        messageId: message_id,
        senderName,
      });
      res.redirect('/chat?success=Message+forwarded+successfully');
    } catch (error) {
      res.redirect(`/chat?error=${encodeURIComponent(error.message)}`);
    }
  },
};
