import bcrypt from 'bcryptjs';
import { AuthRepository } from './AuthRepository.js';

export const AuthService = {
  async authenticate(username, password) {
    if (!username || !password) {
      throw new Error('Username and password are required.');
    }

    const user = await AuthRepository.findByUsername(username.trim());
    if (!user) {
      throw new Error('Invalid username or password.');
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      throw new Error('Invalid username or password.');
    }

    return {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
      telegram_user_id: user.telegram_user_id,
    };
  },

  async register({ username, fullName, password, role = 'operator', telegramUserId = null }) {
    const cleanUsername = (username || '').trim().toLowerCase();
    if (!cleanUsername || cleanUsername.length < 3) {
      throw new Error('Username must be at least 3 characters.');
    }
    if (!fullName || fullName.trim().length < 2) {
      throw new Error('Full name is required.');
    }
    if (!password || password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }

    const existing = await AuthRepository.findByUsername(cleanUsername);
    if (existing) {
      throw new Error('Username is already taken.');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const parsedTelegramId =
      telegramUserId && String(telegramUserId).trim() !== ''
        ? Number(telegramUserId)
        : null;

    const userId = await AuthRepository.create({
      username: cleanUsername,
      fullName: fullName.trim(),
      passwordHash,
      role,
      telegramUserId: Number.isNaN(parsedTelegramId) ? null : parsedTelegramId,
    });

    return AuthRepository.findById(userId);
  },

  async getUserById(id) {
    return AuthRepository.findById(id);
  },
};
