import { Telegraf } from 'telegraf';
import { createGroupGateMiddleware } from './BotMiddleware.js';
import { registerBotHandlers } from './BotHandlers.js';
import { ChatService } from '../chat/ChatService.js';

let botInstance = null;
let botStatus = {
  running: false,
  username: null,
  botId: null,
  startedAt: null,
  lastError: null,
};

export const BotService = {
  getInstance() {
    return botInstance;
  },

  getStatus() {
    return { ...botStatus };
  },

  async start() {
    const token = process.env.BOT_TELEGRAM;
    if (!token) {
      botStatus.lastError = 'BOT_TELEGRAM token is missing in .env';
      console.warn('[Bot] Skipping launch: BOT_TELEGRAM is not set.');
      return null;
    }

    if (botInstance) {
      return botInstance;
    }

    const bot = new Telegraf(token);

    bot.catch((err, ctx) => {
      console.error(`[Bot] Unhandled error for ${ctx.updateType}:`, err.message);
      botStatus.lastError = err.message;
    });

    // Attach Group-Only Access Control middleware
    bot.use(createGroupGateMiddleware());

    // Register all feature handlers
    registerBotHandlers(bot);

    // Expose bot instance to ChatService (for web panel reply & forward)
    ChatService.setBotInstance(bot);

    // Verify token & register Telegram command menu
    const me = await bot.telegram.getMe();
    botStatus = {
      running: true,
      username: me.username,
      botId: me.id,
      startedAt: new Date().toISOString(),
      lastError: null,
    };

    await bot.telegram
      .setMyCommands([
        { command: 'menu', description: 'Open interactive button menu (Attendance, Settings, Music)' },
        { command: 'help', description: 'Show all bot commands' },
        { command: 'play', description: 'Auto-play YouTube music in Video Chat' },
        { command: 'pause', description: 'Pause Video Chat music' },
        { command: 'resume', description: 'Resume Video Chat music' },
        { command: 'queue', description: 'Show Video Chat music queue' },
        { command: 'skip', description: 'Skip current track in Video Chat' },
        { command: 'stop', description: 'Stop Video Chat stream & clear queue' },
        { command: 'nowplaying', description: 'Show currently playing track' },
        { command: 'setstream', description: 'Set group Video Chat RTMP URL & Key' },
        { command: 'gif', description: 'Convert 10s video to GIF' },
        { command: 'ai', description: 'Switch AI bot ON or OFF' },
        { command: 'ask', description: 'Ask Groq AI a question' },
        { command: 'checkin', description: 'HRIS: Clock in today' },
        { command: 'checkout', description: 'HRIS: Clock out today' },
        { command: 'leave', description: 'HRIS: Submit sick/permit/annual leave' },
        { command: 'attendance', description: 'HRIS: View your attendance history' },
        { command: 'recap', description: 'HRIS: Daily team attendance recap' },
        { command: 'register', description: 'HRIS: Register employee profile' },
        { command: 'reply', description: 'Reply or send message to chat ID' },
        { command: 'forward', description: 'Forward replied message to chat ID' },
        { command: 'setgroup', description: 'Authorize current group' },
        { command: 'id', description: 'Show current Chat ID and User ID' },
      ])
      .catch((err) => console.warn('[Bot] Failed to set command menu:', err.message));

    // Launch polling asynchronously so Express starts immediately
    bot
      .launch({
        allowedUpdates: ['message', 'callback_query', 'my_chat_member', 'chat_member'],
        dropPendingUpdates: false,
      })
      .catch((err) => {
        console.error('[Bot] Polling stopped with error:', err.message);
        botStatus.running = false;
        botStatus.lastError = err.message;
      });

    botInstance = bot;
    console.log(`[Bot] Telegram bot @${me.username} (ID: ${me.id}) is running.`);
    return bot;
  },

  async stop(signal = 'SIGINT') {
    if (botInstance) {
      botInstance.stop(signal);
      botInstance = null;
      botStatus.running = false;
    }
  },
};
