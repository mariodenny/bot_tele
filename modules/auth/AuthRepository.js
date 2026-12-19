import { query } from '../../db.js';

export const AuthRepository = {
  async findByUsername(username) {
    const rows = await query(
      `SELECT id, username, full_name, password_hash, role, telegram_user_id, created_at
       FROM users
       WHERE username = ?
       LIMIT 1`,
      [username]
    );
    return rows[0] || null;
  },

  async findById(id) {
    const rows = await query(
      `SELECT id, username, full_name, role, telegram_user_id, created_at
       FROM users
       WHERE id = ?
       LIMIT 1`,
      [id]
    );
    return rows[0] || null;
  },

  async findAll() {
    return query(
      `SELECT id, username, full_name, role, telegram_user_id, created_at
       FROM users
       ORDER BY id ASC`
    );
  },

  async create({ username, fullName, passwordHash, role = 'operator', telegramUserId = null }) {
    const result = await query(
      `INSERT INTO users (username, full_name, password_hash, role, telegram_user_id)
       VALUES (?, ?, ?, ?, ?)`,
      [username, fullName, passwordHash, role, telegramUserId]
    );
    return result.insertId;
  },

  async updatePassword(id, passwordHash) {
    await query(`UPDATE users SET password_hash = ? WHERE id = ?`, [passwordHash, id]);
  },
};
