import { Router } from 'express';
import { HrisController } from './HrisController.js';
import { requireAuth } from '../auth/AuthMiddleware.js';

const router = Router();

router.use(requireAuth);

router.get('/', HrisController.index);
router.post('/employees', HrisController.createEmployee);
router.post('/employees/:id/delete', HrisController.deleteEmployee);
router.post('/attendance', HrisController.recordAttendance);
router.get('/export', HrisController.exportCsv);

export default router;
