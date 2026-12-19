import { SettingService } from './SettingService.js';

export const SettingController = {
  async index(req, res) {
    try {
      const settings = await SettingService.getAllSettingsMap();
      const groups = await SettingService.getAllGroups();

      res.render('setting/index', {
        title: 'Bot & AI Settings',
        activeMenu: 'setting',
        settings: {
          ai_enabled: settings.ai_enabled === 'true',
          ai_auto_reply_group: settings.ai_auto_reply_group === 'true',
          group_access_only: settings.group_access_only === 'true',
          ai_model: settings.ai_model || 'openai/gpt-oss-120b',
          ai_system_prompt: settings.ai_system_prompt || '',
          work_start_time: settings.work_start_time || '09:00',
          work_end_time: settings.work_end_time || '17:00',
          break_start_time: settings.break_start_time || '12:00',
          break_end_time: settings.break_end_time || '13:00',
          break_duration_minutes: settings.break_duration_minutes || '60',
        },
        groups,
        success: req.query.success || null,
        error: req.query.error || null,
      });
    } catch (error) {
      res.status(500).render('error', { title: 'Error', message: error.message });
    }
  },

  async update(req, res) {
    try {
      const updatedBy = req.session?.user?.username || 'admin';
      await SettingService.updateGeneralSettings(req.body, updatedBy);
      res.redirect('/setting?success=Settings+updated+successfully');
    } catch (error) {
      res.redirect(`/setting?error=${encodeURIComponent(error.message)}`);
    }
  },

  async toggleAiApi(req, res) {
    try {
      const current = await SettingService.getBoolean('ai_enabled', true);
      const nextVal = req.body.enabled !== undefined ? Boolean(req.body.enabled) : !current;
      const updatedBy = req.session?.user?.username || 'admin';
      await SettingService.setAiEnabled(nextVal, updatedBy);
      res.json({ success: true, ai_enabled: nextVal });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  },

  async addGroup(req, res) {
    try {
      const { chat_id, title, chat_type } = req.body;
      await SettingService.registerGroup({
        chatId: chat_id,
        title: title || `Group ${chat_id}`,
        chatType: chat_type || 'supergroup',
        addedBy: req.session?.user?.telegram_user_id || null,
      });
      res.redirect('/setting?success=Allowed+group+saved');
    } catch (error) {
      res.redirect(`/setting?error=${encodeURIComponent(error.message)}`);
    }
  },

  async toggleGroup(req, res) {
    try {
      const { id } = req.params;
      const isActive = req.body.is_active === '1' || req.body.is_active === 'true';
      await SettingService.toggleGroupActive(id, isActive);
      res.redirect('/setting?success=Group+status+updated');
    } catch (error) {
      res.redirect(`/setting?error=${encodeURIComponent(error.message)}`);
    }
  },

  async toggleGroupAi(req, res) {
    try {
      const { chatId } = req.params;
      const aiEnabled = req.body.ai_enabled === '1' || req.body.ai_enabled === 'true';
      await SettingService.toggleGroupAi(chatId, aiEnabled);
      res.redirect('/setting?success=Group+AI+setting+updated');
    } catch (error) {
      res.redirect(`/setting?error=${encodeURIComponent(error.message)}`);
    }
  },

  async deleteGroup(req, res) {
    try {
      const { id } = req.params;
      await SettingService.removeGroup(id);
      res.redirect('/setting?success=Group+removed');
    } catch (error) {
      res.redirect(`/setting?error=${encodeURIComponent(error.message)}`);
    }
  },

  async saveGroupStream(req, res) {
    try {
      const { chat_id, rtmp_url, rtmp_key } = req.body;
      await SettingService.setGroupStreamConfig({
        chatId: chat_id,
        rtmpUrl: rtmp_url,
        rtmpKey: rtmp_key,
        addedBy: req.session?.user?.telegram_user_id || null,
      });
      res.redirect('/setting?success=Group+RTMP+Video+Chat+stream+saved');
    } catch (error) {
      res.redirect(`/setting?error=${encodeURIComponent(error.message)}`);
    }
  },
};
