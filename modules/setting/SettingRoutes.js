import { Router } from 'express';
import { SettingController } from './SettingController.js';
import { requireAuth } from '../auth/AuthMiddleware.js';

const router = Router();

router.use(requireAuth);

router.get('/', SettingController.index);
router.post('/update', SettingController.update);
router.post('/toggle-ai', SettingController.toggleAiApi);
router.post('/groups', SettingController.addGroup);
router.post('/groups/:id/toggle', SettingController.toggleGroup);
router.post('/groups/:chatId/toggle-ai', SettingController.toggleGroupAi);
router.post('/groups/:id/delete', SettingController.deleteGroup);
router.post('/groups/stream', SettingController.saveGroupStream);

export default router;
