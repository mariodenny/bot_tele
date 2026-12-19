-- Bot Telegram HRIS & AI Database Schema (MySQL / MariaDB)
-- Uses raw SQL queries (no ORM)

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(100) NOT NULL UNIQUE,
  full_name VARCHAR(150) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin', 'hr', 'operator') NOT NULL DEFAULT 'admin',
  telegram_user_id BIGINT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  setting_key VARCHAR(100) NOT NULL UNIQUE,
  setting_value TEXT NULL,
  description VARCHAR(255) NULL,
  updated_by VARCHAR(100) NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS allowed_groups (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chat_id BIGINT NOT NULL UNIQUE,
  title VARCHAR(255) NOT NULL,
  chat_type VARCHAR(50) NOT NULL DEFAULT 'supergroup',
  ai_enabled TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  rtmp_url VARCHAR(255) NULL,
  rtmp_key VARCHAR(255) NULL,
  added_by BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employees (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_code VARCHAR(50) NOT NULL UNIQUE,
  telegram_user_id BIGINT NULL UNIQUE,
  telegram_username VARCHAR(100) NULL,
  full_name VARCHAR(150) NOT NULL,
  department VARCHAR(100) NOT NULL DEFAULT 'General',
  position VARCHAR(100) NOT NULL DEFAULT 'Staff',
  status ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS attendances (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  attendance_date DATE NOT NULL,
  check_in_time DATETIME NULL,
  break_start_time DATETIME NULL,
  break_end_time DATETIME NULL,
  break_minutes INT NULL,
  check_out_time DATETIME NULL,
  work_hours DECIMAL(5, 2) NULL,
  status ENUM('present', 'late', 'sick', 'permit', 'annual_leave', 'absent') NOT NULL DEFAULT 'present',
  notes TEXT NULL,
  source ENUM('telegram', 'web') NOT NULL DEFAULT 'telegram',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_employee_date (employee_id, attendance_date),
  INDEX idx_attendance_date (attendance_date),
  CONSTRAINT fk_attendance_employee FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  direction ENUM('incoming', 'outgoing', 'forwarded') NOT NULL,
  chat_id BIGINT NOT NULL,
  chat_title VARCHAR(255) NULL,
  message_id BIGINT NULL,
  sender_id BIGINT NULL,
  sender_name VARCHAR(150) NULL,
  target_chat_id BIGINT NULL,
  reply_to_message_id BIGINT NULL,
  message_text TEXT NULL,
  is_ai_reply TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_chat_created (chat_id, created_at),
  INDEX idx_direction_created (direction, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS media_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  media_type ENUM('youtube_audio', 'video_to_gif', 'rtmp_stream') NOT NULL,
  telegram_user_id BIGINT NOT NULL,
  chat_id BIGINT NOT NULL,
  source_ref TEXT NULL,
  status ENUM('processing', 'completed', 'failed') NOT NULL DEFAULT 'processing',
  error_message TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_media_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
