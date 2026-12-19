import { Router } from 'express';
import AuthRoutes from '../modules/auth/AuthRoutes.js';
import SettingRoutes from '../modules/setting/SettingRoutes.js';
import HrisRoutes from '../modules/hris/HrisRoutes.js';
import ChatRoutes from '../modules/chat/ChatRoutes.js';
import { requireAuth } from '../modules/auth/AuthMiddleware.js';
import { BotService } from '../modules/bot/BotService.js';
import { SettingService } from '../modules/setting/SettingService.js';
import { HrisService } from '../modules/hris/HrisService.js';
import { ChatService } from '../modules/chat/ChatService.js';
import { MediaRepository } from '../modules/media/MediaRepository.js';
import { MusicService } from '../modules/music/MusicService.js';
import { VoiceWorkerClient } from '../modules/music/VoiceWorkerClient.js';

const router = Router();

// Public health check endpoint
router.get('/health', async (req, res) => {
  res.json({
    status: 'ok',
    bot: BotService.getStatus(),
    voiceAssistant: await VoiceWorkerClient.refreshHealth(),
    timestamp: new Date().toISOString(),
  });
});

// Internal localhost-only webhook fired by Python py-tgcalls worker when a track finishes
router.post('/api/music/stream-ended', async (req, res) => {
  const ip = req.socket?.remoteAddress || '';
  const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!isLocal) {
    return res.status(403).json({ success: false, message: 'Localhost only' });
  }
  const chatId = req.body?.chat_id;
  const reason = req.body?.reason || 'stream_end';
  if (chatId !== undefined) {
    await MusicService.handleAssistantStreamEnded(chatId, reason);
  }
  return res.json({ success: true });
});

// Localhost or authenticated-admin debug endpoint for Voice Chat Assistant & MusicService
router.get('/api/music/debug', async (req, res) => {
  const ip = req.socket?.remoteAddress || '';
  const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const isLoggedIn = Boolean(req.session && req.session.user);
  if (!isLocal && !isLoggedIn) {
    return res.status(403).json({ success: false, message: 'Forbidden' });
  }
  return res.json({
    activeStreams: MusicService.getActiveStreams(),
    voiceWorker: await VoiceWorkerClient.getDebug(),
    timestamp: new Date().toISOString(),
  });
});

// Mount feature modules
router.use('/auth', AuthRoutes);
router.use('/setting', SettingRoutes);
router.use('/hris', HrisRoutes);
router.use('/chat', ChatRoutes);

// Dashboard Home (protected)
router.get('/', requireAuth, async (req, res) => {
  try {
    const [settings, groups, employeeCount, todayRecap, todayMessages, recentMedia] =
      await Promise.all([
        SettingService.getAllSettingsMap(),
        SettingService.getAllGroups(),
        HrisService.countActiveEmployees(),
        HrisService.getDailyRecap(),
        ChatService.countTodayMessages(),
        MediaRepository.findRecent(8),
      ]);

    res.render('dashboard', {
      title: 'Dashboard — Bot Telegram Control Center',
      activeMenu: 'dashboard',
      botStatus: BotService.getStatus(),
      aiEnabled: settings.ai_enabled === 'true',
      aiModel: settings.ai_model || process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
      groupAccessOnly: settings.group_access_only === 'true',
      groups,
      activeGroupsCount: groups.filter((g) => g.is_active).length,
      employeeCount,
      todayRecap,
      todayMessages,
      recentMedia,
      activeStreams: MusicService.getActiveStreams(),
    });
  } catch (error) {
    res.status(500).render('error', { title: 'Dashboard Error', message: error.message });
  }
});

export default router;
