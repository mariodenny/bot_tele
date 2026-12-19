import { Router } from 'express';
import { ChatController } from './ChatController.js';
import { requireAuth } from '../auth/AuthMiddleware.js';

const router = Router();

router.use(requireAuth);

router.get('/', ChatController.index);
router.post('/reply', ChatController.reply);
router.post('/forward', ChatController.forward);

export default router;
