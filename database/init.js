import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SETTINGS = [
  {
    key: 'ai_enabled',
    value: 'true',
    description: 'Master switch to activate or deactivate AI bot responses',
  },
  {
    key: 'ai_auto_reply_group',
    value: 'true',
    description: 'Automatically answer questions detected in allowed groups when AI is active',
  },
  {
    key: 'ai_model',
    value: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    description: 'Groq LLM model identifier',
  },
  {
    key: 'ai_system_prompt',
    value:
      'You are a helpful, smart, and concise assistant in a Telegram group. Answer questions accurately in the same language the user writes (Indonesian or English). Keep responses clear and well-structured for Telegram chat.',
    description: 'System prompt sent to Groq AI',
  },
  {
    key: 'group_access_only',
    value: 'true',
    description: 'Restrict bot usage strictly to members of registered allowed groups',
  },
  {
    key: 'work_start_time',
    value: '09:00',
    description: 'HRIS work start time (HH:mm). Check-ins after this time are marked late',
  },
  {
    key: 'work_end_time',
    value: '17:00',
    description: 'HRIS standard work end time (HH:mm)',
  },
  {
    key: 'break_start_time',
    value: '12:00',
    description: 'HRIS standard break start time (HH:mm)',
  },
  {
    key: 'break_end_time',
    value: '13:00',
    description: 'HRIS standard break end time (HH:mm)',
  },
  {
    key: 'break_duration_minutes',
    value: '60',
    description: 'HRIS allowed break duration in minutes',
  },
];

export async function initializeDatabase() {
  const dbHost = process.env.DB_HOST || '127.0.0.1';
  const dbPort = Number(process.env.DB_PORT || 3306);
  const dbUser = process.env.DB_USER || 'root';
  const dbPassword = process.env.DB_PASSWORD || '';
  const dbName = process.env.DB_NAME || 'bot_telegram_db';

  // Step 1: Connect without database to create database if needed
  const rootConn = await mysql.createConnection({
    host: dbHost,
    port: dbPort,
    user: dbUser,
    password: dbPassword,
    multipleStatements: true,
  });

  try {
    await rootConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await rootConn.query(`USE \`${dbName}\``);

    // Step 2: Execute schema.sql
    const schemaPath = path.join(__dirname, 'schema.sql');
    const schemaSql = await fs.readFile(schemaPath, 'utf8');
    await rootConn.query(schemaSql);

    // Step 2b: Idempotent column migrations for existing databases
    const [rtmpCols] = await rootConn.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'allowed_groups' AND COLUMN_NAME IN ('rtmp_url', 'rtmp_key')`,
      [dbName]
    );
    const existingColNames = new Set(rtmpCols.map((c) => c.COLUMN_NAME));
    if (!existingColNames.has('rtmp_url')) {
      await rootConn.query(`ALTER TABLE allowed_groups ADD COLUMN rtmp_url VARCHAR(255) NULL AFTER is_active`);
    }
    if (!existingColNames.has('rtmp_key')) {
      await rootConn.query(`ALTER TABLE allowed_groups ADD COLUMN rtmp_key VARCHAR(255) NULL AFTER rtmp_url`);
    }

    // Step 2c: Expand media_logs.media_type enum to include rtmp_stream
    await rootConn.query(
      `ALTER TABLE media_logs MODIFY COLUMN media_type ENUM('youtube_audio', 'video_to_gif', 'rtmp_stream') NOT NULL`
    );

    // Step 2d: Idempotent break columns migration on attendances
    const [attCols] = await rootConn.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'attendances'
         AND COLUMN_NAME IN ('break_start_time', 'break_end_time', 'break_minutes')`,
      [dbName]
    );
    const existingAttCols = new Set(attCols.map((c) => c.COLUMN_NAME));
    if (!existingAttCols.has('break_start_time')) {
      await rootConn.query(
        `ALTER TABLE attendances ADD COLUMN break_start_time DATETIME NULL AFTER check_in_time`
      );
    }
    if (!existingAttCols.has('break_end_time')) {
      await rootConn.query(
        `ALTER TABLE attendances ADD COLUMN break_end_time DATETIME NULL AFTER break_start_time`
      );
    }
    if (!existingAttCols.has('break_minutes')) {
      await rootConn.query(
        `ALTER TABLE attendances ADD COLUMN break_minutes INT NULL AFTER break_end_time`
      );
    }

    // Step 3: Seed default settings (idempotent)
    for (const item of DEFAULT_SETTINGS) {
      await rootConn.execute(
        `INSERT INTO settings (setting_key, setting_value, description, updated_by)
         VALUES (?, ?, ?, 'system')
         ON DUPLICATE KEY UPDATE description = VALUES(description)`,
        [item.key, item.value, item.description]
      );
    }

    // Step 4: Seed default admin user if users table is empty
    const [existingUsers] = await rootConn.execute('SELECT COUNT(*) AS total FROM users');
    if (existingUsers[0].total === 0) {
      const adminUsername = process.env.ADMIN_USERNAME || 'admin';
      const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
      const ownerTelegramId = process.env.TELEGRAM_ID ? Number(process.env.TELEGRAM_ID) : null;
      const passwordHash = await bcrypt.hash(adminPassword, 10);

      await rootConn.execute(
        `INSERT INTO users (username, full_name, password_hash, role, telegram_user_id)
         VALUES (?, 'System Administrator', ?, 'admin', ?)`,
        [adminUsername, passwordHash, ownerTelegramId]
      );
      console.log(`[DB] Seeded default admin account: username="${adminUsername}"`);
    }

    // Step 5: Seed allowed group from .env if provided
    if (process.env.ALLOWED_GROUP_ID && process.env.ALLOWED_GROUP_ID.trim() !== '') {
      const groupId = Number(process.env.ALLOWED_GROUP_ID.trim());
      if (!Number.isNaN(groupId)) {
        await rootConn.execute(
          `INSERT INTO allowed_groups (chat_id, title, chat_type, ai_enabled, is_active)
           VALUES (?, 'Primary Allowed Group (.env)', 'supergroup', 1, 1)
           ON DUPLICATE KEY UPDATE is_active = 1`,
          [groupId]
        );
      }
    }

    console.log(`[DB] Database "${dbName}" initialized successfully.`);
  } finally {
    await rootConn.end();
  }
}

// Allow running directly via `node database/init.js`
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  initializeDatabase()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[DB] Initialization failed:', err);
      process.exit(1);
    });
}
