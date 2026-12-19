import { AuthService } from './AuthService.js';

export const AuthController = {
  renderLogin(req, res) {
    res.render('auth/login', {
      layout: 'auth',
      title: 'Login — Telegram Bot Admin',
      error: req.query.error || null,
      success: req.query.success || null,
    });
  },

  async login(req, res) {
    try {
      const { username, password } = req.body;
      const user = await AuthService.authenticate(username, password);
      req.session.user = user;
      return res.redirect('/');
    } catch (error) {
      return res.status(401).render('auth/login', {
        layout: 'auth',
        title: 'Login — Telegram Bot Admin',
        error: error.message,
        username: req.body.username || '',
      });
    }
  },

  renderRegister(req, res) {
    res.render('auth/register', {
      layout: 'auth',
      title: 'Register — Telegram Bot Admin',
      error: null,
    });
  },

  async register(req, res) {
    try {
      const { username, full_name, password, telegram_user_id } = req.body;
      await AuthService.register({
        username,
        fullName: full_name,
        password,
        role: 'operator',
        telegramUserId: telegram_user_id,
      });
      return res.redirect('/auth/login?success=Account+created.+Please+sign+in.');
    } catch (error) {
      return res.status(400).render('auth/register', {
        layout: 'auth',
        title: 'Register — Telegram Bot Admin',
        error: error.message,
        form: req.body,
      });
    }
  },

  logout(req, res) {
    req.session.destroy(() => {
      res.redirect('/auth/login?success=You+have+been+logged+out.');
    });
  },
};
