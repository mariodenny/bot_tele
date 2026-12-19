import { Router } from 'express';
import { AuthController } from './AuthController.js';
import { redirectIfAuthenticated } from './AuthMiddleware.js';

const router = Router();

router.get('/login', redirectIfAuthenticated, AuthController.renderLogin);
router.post('/login', redirectIfAuthenticated, AuthController.login);
router.get('/register', redirectIfAuthenticated, AuthController.renderRegister);
router.post('/register', redirectIfAuthenticated, AuthController.register);
router.post('/logout', AuthController.logout);
router.get('/logout', AuthController.logout);

export default router;
