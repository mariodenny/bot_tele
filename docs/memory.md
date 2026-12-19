# Project Memory — Bot Telegram (HRIS, AI, Media, Voice Chat & Admin Panel)

Last Updated: 2026-12-19

> **For the next AI Agent:** Read this file together with [flow.md](file:///d:/Project/Bot_Telegram/docs/flow.md), [how_to.md](file:///d:/Project/Bot_Telegram/docs/how_to.md), [plan.md](file:///d:/Project/Bot_Telegram/docs/plan.md), and [file_structure.md](file:///d:/Project/Bot_Telegram/docs/file_structure.md) before making changes.

---

## 1. Project Overview
All-in-one Telegram Bot (`@ujang_aja_bot`, ID `9106020337`) paired with an Express + Express-Handlebars + MySQL (raw SQL, no ORM) Admin Dashboard (`http://localhost:3000`) and a Python `py-tgcalls` MTProto Voice Chat Assistant sidecar (`http://127.0.0.1:3099`).

### Strict Engineering Rules (from `plan.md` & `file_structure.md`)
- **Language**: Plain JavaScript with ES Modules (`"type": "module"`). Do **NOT** use TypeScript/TSX/JSX.
- **Architecture**: Feature-based `modules/` using MVC + Service (business logic) + Repository (database access) + central `routes/index.js`.
- **Database**: **RAW SQL queries only** via `mysql2/promise` (`db.js`). Do **NOT** introduce an ORM.
- **Docs**: Keep all project documentation inside `docs/` and keep `docs/memory.md` updated with major changes.

---

## 2. Core Features Implemented
1. **Interactive `/menu` Hub (`modules/bot/BotMenu.js`)**:
   - Inline button menu summoned via `/menu` (or button on `/start` & `/help`):
     - **🏢 Employee Attendance**: Today's live status card + 4 one-click buttons: `✅ Hadir`, `☕ Istirahat Start`, `🔄 Istirahat End` (computes `break_minutes` & warns if over limit), `🏠 Pulang` (computes net `work_hours` subtracting break duration).
     - **⚙️ Setting Attendance**: `📋 Check Attendance List (Today)` (shows today's date only), `👤 Setting Employee` (list + interactive add/update), `🕒 Work Hours` (`work_start_time` / `work_end_time`), `☕ Break Hours` (`break_start_time` / `break_end_time` / `break_duration_minutes`).
     - **🎵 Play Music (Video Chat)**: Interactive `▶️ Play YouTube Link` prompt, `⏸ Pause`, `▶️ Resume`, `⏭ Skip`, `📜 Queue`, `⏹ Stop`.
     - **🧠 AI Bot Switch**: Inline ON/OFF switch.
   - Uses a per-`(chatId, userId)` `pendingInputs` map (3-minute TTL) intercepted at the top of `bot.on('text')` before AI auto-reply.
2. **Video Chat Music Streaming — Discord-Style (`modules/music/` + `voice_worker/`)**:
   - **Primary Mode — MTProto Voice Chat Assistant (`py-tgcalls 3.0.1` + `pyrofork 2.3.69`)**:
     - Python sidecar (`voice_worker/worker.py`) runs a localhost HTTP bridge on `127.0.0.1:3099` (`GET /health`, `GET /debug`, `POST /play`, `/pause`, `/resume`, `/leave`).
     - Joins regular Telegram Group Video Chats (or auto-starts via `GroupCallConfig(auto_start=True)`), streams 48kHz stereo audio, supports `/pause` & `/resume`, and calls `POST http://127.0.0.1:3000/api/music/stream-ended` when a track finishes or call drops so Node's `MusicService` auto-advances the queue.
     - One-time login via `npm.cmd run voice:login` (`voice_worker/generate_session.py`) writes `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_SESSION_STRING` to `.env`.
   - **Fallback Mode — RTMP ("Stream With...")**:
     - If Voice Assistant is not configured/ready, falls back to FFmpeg RTMPS (`1280x720` H.264 baseline + AAC FLV with YouTube thumbnail) using per-group `rtmp_url`/`rtmp_key` in `allowed_groups`.
   - Commands: `/play` (`/music`), `/pause`, `/resume`, `/queue` (`/q`), `/skip` (`/next`), `/stop` (`/leavevc`), `/nowplaying` (`/np`), `/setstream`.
3. **10-Second Video to GIF (`modules/media/MediaService.js`)**:
   - `/gif [start_sec] [duration<=10]` as reply to video/video_note/video document, or video uploaded with caption `/gif`.
   - Uses `ffmpeg-static` two-stage `palettegen`/`paletteuse` (`fps=12, scale=480:-1`) capped at 10s, replies via `replyWithAnimation`, cleans up `tmp/`.
4. **Chat Reply & Chat Forwarding (`modules/chat/`)**:
   - Telegram `/reply <chat_id> <msg>` (or reply-to-message `/reply <msg>`), `/forward <target_chat_id>`, `/id`.
   - Web panel `/chat`: view logs, filter by chat, one-click Reply/Forward.
5. **Group Join & AI Auto-Reply + Switch (`modules/ai/AiService.js`, `modules/setting/`)**:
   - Auto-registers groups on `my_chat_member` join (or `/setgroup`).
   - Detects group questions (`?`, `@mention`, reply-to-bot, EN/ID question prefixes) and calls Groq `https://api.groq.com/openai/v1/chat/completions` (`openai/gpt-oss-120b`) with recent `chat_logs` context.
   - Controlled via `/ai`, `/ai on`, `/ai off`, `/ai status`, `/ask <q>`, and Web Dashboard/Settings switches (global + per-group).
6. **HRIS Employee Attendance (`modules/hris/`)**:
   - Direct commands: `/register Full Name | Dept | Position`, `/checkin` (`/absen`, `/masuk`), `/checkout` (`/pulang`), `/leave <sick|permit|annual> <reason>` (`/izin`), `/attendance` (`/myattendance`), `/recap [YYYY-MM-DD]`.
   - Web panel `/hris`: Employee CRUD, attendance filter, Break Start/End/Min display, manual entry, CSV export (`/hris/export`).
7. **Strict Group-Only Access Control (`modules/bot/BotMiddleware.js`)**:
   - Enforces `group_access_only` setting (default `true`).
   - Verifies membership in active `allowed_groups` via `getChatMember` (60s cache invalidated on `chat_member`/`my_chat_member`).
   - Bot owner (`TELEGRAM_ID` in `.env`) can always bootstrap with `/setgroup`, `/setstream`, `/groups`, `/id`.

---

## 3. Tech Stack & Directory Structure
- **Node.js**: v24.16.0 (`C:\laragon\bin\nodejs\node-v24.16.0-win-x64`), Express 4, `express-handlebars` 8, `express-session`, `mysql2`, `bcryptjs`, `telegraf` 4, `ffmpeg-static`, `ffprobe-static`, `yt-dlp-exec`.
- **Python**: v3.10.6 (`C:\laragon\bin\python\python-3.10\python.exe`), isolated venv at `voice_worker/.venv/` with `py-tgcalls 3.0.1`, `ntgcalls 3.0.7`, `pyrofork 2.3.69`, `tgcrypto 1.2.5`, `aiohttp 3.14.5`, `python-dotenv`.
- **Database**: Local Laragon MariaDB (`127.0.0.1:3306`, user `root`, empty password, DB `bot_telegram_db`).

```text
d:\Project\Bot_Telegram\
├── app.js                          # Express + Handlebars + DB init + Telegraf + VoiceWorker bootstrap
├── db.js                           # MySQL2 raw SQL pool
├── package.json                    # Scripts: start, dev, db:init, voice:login
├── .env / .env.example
├── .gitignore
├── database/
│   ├── schema.sql                  # Full raw SQL schema
│   └── init.js                     # Idempotent DB creation, column migrations & default seeding
├── deploy/
│   ├── nginx.conf                  # Production Nginx reverse proxy template
│   ├── ecosystem.config.cjs        # PM2 single-instance fork config
│   ├── install.sh                  # 1-file Ubuntu/Debian VPS installer (Node, Python, MariaDB, Nginx, PM2)
│   └── install.ps1                 # 1-file Windows installer
├── docs/
│   ├── plan.md                     # Original project requirements
│   ├── file_structure.md           # Required MVC/Service/Repository conventions
│   ├── groq_doc.md                 # Groq API reference
│   ├── memory.md                   # Project memory & handoff state (this file)
│   ├── flow.md                     # Detailed system & feature flows
│   └── how_to.md                   # Setup, usage & troubleshooting runbook
├── routes/
│   └── index.js                    # Mounts /auth, /setting, /hris, /chat, /, /health, /api/music/*
├── modules/
│   ├── auth/                       # AuthController, AuthService, AuthRepository, AuthMiddleware, AuthRoutes
│   ├── setting/                    # SettingController, SettingService, SettingRepository, SettingRoutes
│   ├── hris/                       # HrisController, HrisService, HrisRepository, HrisRoutes
│   ├── chat/                       # ChatController, ChatService, ChatRepository, ChatRoutes
│   ├── ai/                         # AiService (Groq Chat Completions + question detection)
│   ├── media/                      # MediaService (yt-dlp + GIF converter), MediaRepository
│   ├── music/                      # MusicService (dual-mode queue), VoiceWorkerClient (sidecar bridge)
│   └── bot/                        # BotService, BotMiddleware, BotHandlers, BotMenu
├── voice_worker/
│   ├── .venv/                      # Python 3.10 venv (gitignored)
│   ├── requirements.txt
│   ├── worker.py                   # py-tgcalls 3.0.1 + aiohttp local bridge + debug telemetry
│   └── generate_session.py         # Interactive 1-time MTProto login -> saves session to .env
├── views/                          # Handlebars layouts & templates (dashboard, auth, hris, setting, chat)
└── public/css/style.css
```

---

## 4. Database Schema (`bot_telegram_db`)
1. `users` — Web panel accounts (`username`, `full_name`, `password_hash`, `role`, `telegram_user_id`). Default seeded admin: `admin` / `admin123`.
2. `settings` — Key-value config (`ai_enabled`, `ai_auto_reply_group`, `ai_model`, `ai_system_prompt`, `group_access_only`, `work_start_time`, `work_end_time`, `break_start_time`, `break_end_time`, `break_duration_minutes`).
3. `allowed_groups` — Authorized Telegram groups (`chat_id`, `title`, `chat_type`, `ai_enabled`, `is_active`, `rtmp_url`, `rtmp_key`, `added_by`).
4. `employees` — HRIS directory (`employee_code`, `telegram_user_id`, `telegram_username`, `full_name`, `department`, `position`, `status`).
5. `attendances` — Daily attendance (`employee_id`, `attendance_date`, `check_in_time`, `break_start_time`, `break_end_time`, `break_minutes`, `check_out_time`, `work_hours`, `status`, `notes`, `source`). Unique `(employee_id, attendance_date)`.
6. `chat_logs` — Incoming, outgoing, AI, and forwarded Telegram messages.
7. `media_logs` — Audit log for `media_type` in `('youtube_audio', 'video_to_gif', 'rtmp_stream')`.

---

## 5. Critical Engineering Notes & Gotchas (Read Before Editing!)
1. **PowerShell Execution Policy**: `npm.ps1` is blocked on this machine. Always run `npm.cmd` (or `node ...`).
2. **`yt-dlp` YouTube HTTP 403 Fix**: Modern `yt-dlp` (`2026.12.12`) requires `jsRuntimes: 'node:' + process.execPath` to solve YouTube's JS/n-challenge. Without it, YouTube returns `HTTP Error 403: Forbidden`. Both `MediaService.js` and `MusicService.js` pass this flag, normalize `watch?v=...&list=RD...` radio URLs, and retry with `extractorArgs: 'youtube:player_client=android_vr,tv,web'`.
3. **`ffmpeg` + `ffprobe` on Windows**: `ffmpeg-static` only bundles `ffmpeg.exe`, NOT `ffprobe.exe`. `py-tgcalls 3.0.1` calls BOTH `ffmpeg` and `ffprobe`. We installed `ffprobe-static` and explicitly prepend `node_modules/ffmpeg-static` and `node_modules/ffprobe-static/bin/win32/x64` to `os.environ["PATH"]` in `voice_worker/worker.py`. (Do NOT use `rglob("ffprobe*")` blindly — it matches Linux/macOS binaries first on Windows!)
4. **`py-tgcalls 3.0.1` API Specifics**:
   - `filters.chat_update(flags)` **requires** a `ChatUpdate.Status` bitmask argument (calling `filters.chat_update()` with no args raises `TypeError`).
   - `filters.stream_end()` and `filters.call_participant()` accept optional args.
   - `pyrofork` (not old `pyrogram 2.0.106`) is required because modern Telegram supergroups (like `-1005974938102`) crash old Pyrogram with `ValueError: Peer id invalid`.
   - `worker.py` warms the peer cache via `app.get_dialogs(limit=100)` on startup and before `play()`.
5. **RTMP vs Normal Video Chat**:
   - Telegram's **normal Video Chat** (Unmute/Screen/Video) ONLY accepts WebRTC/MTProto (`py-tgcalls`), NOT RTMP.
   - Telegram's **RTMP mode** ONLY works when started via `Video Chat -> Stream With... -> Start Streaming`.
6. **Security**: Never commit `.env` (contains Bot token, Groq key, and MTProto `TELEGRAM_SESSION_STRING`). Also remove/rotate the hardcoded Groq key in `docs/groq_doc.md` before pushing to any remote git repo.
7. **Production Hosting Ready (`deploy/`)**:
   - `VoiceWorkerClient.js` auto-detects `.venv/Scripts/python.exe` (Windows) vs `.venv/bin/python` (Linux/macOS); `worker.py` resolves `ffprobe-static` for both `win32/x64` and `linux/x64` + system `ffmpeg`/`ffprobe`.
   - `app.js` sets `app.set('trust proxy', 1)` for Nginx reverse proxy; `/api/music/stream-ended` is localhost-only (and blocked in `deploy/nginx.conf`), `/api/music/debug` requires localhost or logged-in admin session.
   - `deploy/install.sh` (LF line endings) installs everything in 1 command on Ubuntu/Debian VPS (`sudo bash deploy/install.sh --domain yourdomain.com --ssl`).

---

## 6. Current Open Issue / Next Task for Next AI Agent
- **Status as of 2026-12-19 20:33**:
  - MTProto Voice Assistant login is complete in `.env` (logged in as `Okee` / `@kylecrane_og`, ID `8574726337`).
  - `ffprobe` missing error and `filters.chat_update(flags)` startup error are both fixed and verified.
  - **Open bug being diagnosed**: User reported that when running `/play <youtube_url>`, **music plays briefly and then stops/stalls** (earlier `media_logs` row 8 stayed `processing`, `active_chats` still listed `-1005974938102`, yet no `ffmpeg` process was running).
  - **What is ready to diagnose it**: Full debugging was just deployed in `voice_worker/worker.py`, `MusicService.js`, `VoiceWorkerClient.js`, and `GET http://localhost:3000/api/music/debug`:
    - `pytgcalls`, `ntgcalls`, and `ffmpeg` (`-v info`) set to `DEBUG`.
    - Event listeners for `stream_end`, `chat_update` (LEFT_CALL/KICKED/CLOSED_VOICE_CHAT/DISCARDED_CALL), and `call_participant` (mute/unmute).
    - Auto `call_py.unmute(chat_id)` after `play()`.
    - 3-second playback heartbeat logging `call_py.time(chat_id)` and warning if stalled.
  - **Likely root causes to check once user shares debug log / `/api/music/debug`**:
    1. **Same-account session conflict**: Assistant is currently logged in as `Okee` (`8574726337`), which is the user's own account. If the user is in the same Video Chat on Telegram Desktop/Mobile with `Okee`, Telegram can drop/replace the assistant's WebRTC connection or mute it.
    2. **Windows `ntgcalls` / `MediaSource.SHELL` pipe EOF or buffer behavior**: Check `ffmpeg` stderr (`-v info`) and `call_py.time(chat_id)` heartbeat in logs. If `ffmpeg` exits early or stalls on MP3, consider passing `-re` or converting/streaming via raw PCM / `AudioQuality` / `ffmpeg_parameters` or checking `ntgcalls` version behavior.
    3. **Group permission (`muted_by_admin`)**: Check `[EVENT participant]` logs to see if the group's Video Chat starts non-admins muted.
