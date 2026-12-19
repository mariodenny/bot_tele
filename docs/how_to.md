# How-To & Operations Runbook — Bot Telegram

Last Updated: 2026-12-19

Complete setup, daily usage, and troubleshooting guide for developers, operators, and future AI agents.

---

## 1. Prerequisites & First-Time Installation

### System Requirements (Already Installed on This Machine)
- **Node.js**: v24.16.0 (`C:\laragon\bin\nodejs\node-v24.16.0-win-x64`)
- **Python**: v3.10.6 (`C:\laragon\bin\python\python-3.10\python.exe`)
- **MySQL / MariaDB**: Laragon MariaDB on `127.0.0.1:3306` (`root`, empty password)
- **PowerShell Note**: `npm.ps1` is blocked by execution policy — always use **`npm.cmd`** instead of `npm`.

### Re-installing Dependencies (if moving to a fresh machine)
```powershell
# 1. Node dependencies (includes ffmpeg-static, ffprobe-static, yt-dlp-exec)
npm.cmd install

# 2. Python Voice Chat Assistant venv
python -m venv voice_worker\.venv
.\voice_worker\.venv\Scripts\pip.exe install -r voice_worker\requirements.txt

# 3. Copy .env.example -> .env and fill credentials
Copy-Item .env.example .env

# 4. Initialize MySQL database & seed default admin + settings
node database/init.js
```

---

## 2. Telegram Bot & Group Setup

### A. Configure Bot in `@BotFather`
1. Open `@BotFather` in Telegram → `/mybots` → select **`@ujang_aja_bot`** → **Bot Settings**:
   - **Allow Groups?** → **Turn ON**.
   - **Group Privacy** → **Turn OFF** (required so the bot can read normal questions in groups for AI auto-reply).

### B. Add Bot to Your Group
1. Open https://t.me/ujang_aja_bot?startgroup=true (or Group Name → Add Members → `@ujang_aja_bot`).
2. Promote `@ujang_aja_bot` to **Group Admin** (ensures `getChatMember` works reliably for group-only access control and lets `/setstream` auto-delete secret messages).
3. The bot auto-registers the group on join. If already in the group before the server started, run `/setgroup` inside the group.

---

## 3. Setup Voice Chat Music Assistant (Normal Video Chat — Like Discord)

To let the bot join **normal Group Video Chats** (with Unmute/Mic controls), configure the MTProto Voice Chat Assistant once:

### Step 1: Get Free Telegram `API_ID` & `API_HASH`
1. Open **https://my.telegram.org** in a browser (disable VPN/AdBlocker if creating an app errors).
2. Sign in with the Telegram phone number (`+62...`) → enter the login code sent inside the **Telegram app** (not SMS).
3. Go to **API development tools** → create an app (e.g. Title: `Ujang Music Bot`, Short name: `ujangmusicbot`, Platform: `Desktop`).
4. Copy **App api_id** and **App api_hash**.

> **Best Practice:** Use a dedicated **second Telegram account** as the Music Assistant (not the same account you personally use to listen in Telegram Desktop/Mobile), and make sure that assistant account has joined your group (ideally as Admin with *Manage Video Chats* so it can even auto-start Video Chats).

### Step 2: Run One-Time Session Login
```powershell
npm.cmd run voice:login
```
Enter `API_ID`, `API_HASH`, phone number (`+62...`), and OTP. The script writes `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, and `TELEGRAM_SESSION_STRING` directly into `.env`.

### Optional Fallback: RTMP "Stream With..." Mode
If you ever prefer RTMP mode instead of MTProto:
1. End any active normal Video Chat in the group.
2. Tap **Group Name → ⋮ → Start Video Chat → Stream With...**
3. Copy **Server URL** (`rtmps://...`) & **Stream Key**, then save via `/setstream <url> <key>` in the group or at `http://localhost:3000/setting`.
4. Click **Start Streaming** so Telegram listens to RTMP.

---

## 4. Starting & Stopping the Server

1. **Start Laragon (MySQL/MariaDB)** so port `3306` is listening.
2. Start the server (boots Express + Handlebars, MySQL pool, Telegraf bot, and Python `py-tgcalls` Voice Worker automatically):
   ```powershell
   node app.js
   ```
3. Verify everything is healthy:
   - Open **http://localhost:3000/health** → confirm `bot.running: true` and `voiceAssistant.ready: true`.
   - Open Admin Panel at **http://localhost:3000** (default login: `admin` / `admin123`).
4. Stop cleanly with **`Ctrl + C`** (stops Express, Telegraf, active FFmpeg streams, and the Python voice worker).

---

## 5. Daily Usage Cheat Sheet

### Interactive Menu (Recommended)
Send **`/menu`** in the group (or DM if you are a group member):
1. **🏢 Employee Attendance**: Click `✅ Hadir` → `☕ Istirahat Start` → `🔄 Istirahat End` → `🏠 Pulang`.
2. **⚙️ Setting Attendance**:
   - `📋 Check Attendance List (YYYY-MM-DD)` — today's attendance recap.
   - `👤 Setting Employee` — view & add/update employees (`Name | Dept | Position` or `TelegramID | Name | Dept | Position`).
   - `🕒 Work Hours` — set e.g. `08:30 - 17:30` (admin/owner only).
   - `☕ Break Hours` — set e.g. `12:00 - 13:00` (admin/owner only).
3. **🎵 Play Music (Video Chat)**: Click `▶️ Play YouTube Link` then paste any YouTube URL; use `⏸ Pause`, `▶️ Resume`, `⏭ Skip`, `📜 Queue`, `⏹ Stop`.
4. **🧠 AI Bot Switch**: Toggle Groq AI ON/OFF.

### Direct Slash Commands
| Category | Command | Description |
| :--- | :--- | :--- |
| Menu | `/menu`, `/help`, `/id` | Open interactive menu, help, or show Chat/User IDs |
| Music | `/play <yt_url>`, `/pause`, `/resume`, `/skip`, `/queue`, `/stop`, `/nowplaying` | Discord-style Group Video Chat music player |
| GIF | `/gif [start_sec] [dur<=10]` | Reply to a video (or send video with caption `/gif`) to convert max 10s to GIF |
| AI | `/ai`, `/ai on`, `/ai off`, `/ask <question>` | Toggle Groq AI or ask directly (group questions auto-reply when ON) |
| HRIS | `/register Name \| Dept \| Pos`, `/checkin`, `/checkout`, `/leave <type> <reason>`, `/attendance`, `/recap [date]` | Employee attendance commands |
| Chat | `/reply <chat_id> <msg>`, `/forward <chat_id>` | Send/reply or forward a replied message |
| Admin | `/setgroup`, `/groups`, `/setstream <url> <key>` | Authorize group & configure optional RTMP fallback |

---

## 7. Production VPS Hosting (1-File Installer + Nginx + PM2)

### Ubuntu / Debian VPS (1 Command Installs Everything)
Upload/clone the repository to your VPS (e.g. `/var/www/bot-telegram`), then run **one command**:

```bash
# Access by VPS IP (port 80)
sudo bash deploy/install.sh

# Or with custom domain + automatic Let's Encrypt HTTPS SSL:
sudo bash deploy/install.sh --domain bot.yourdomain.com --ssl
```

What `deploy/install.sh` automates:
1. Installs system packages: `ffmpeg`, `python3`, `python3-venv`, `mariadb-server`, `nginx`, `certbot`, `Node.js 22 LTS`, and `PM2`.
2. Creates `.env` (with auto-generated `SESSION_SECRET` and MariaDB credentials if missing) and provisions the MariaDB database & TCP user.
3. Installs Node (`npm install`) and Python (`voice_worker/.venv` + `py-tgcalls`, `pyrofork`, `aiohttp`).
4. Runs `node database/init.js` to create all 7 tables and default settings.
5. Renders [deploy/nginx.conf](file:///d:/Project/Bot_Telegram/deploy/nginx.conf) into `/etc/nginx/sites-available/bot-telegram`, blocks external access to `/api/music/stream-ended`, tests & reloads Nginx (and runs Certbot if `--ssl` is set).
6. Starts the app with [deploy/ecosystem.config.cjs](file:///d:/Project/Bot_Telegram/deploy/ecosystem.config.cjs) via PM2 (`instances: 1` fork mode) and enables PM2 auto-start on server reboot.

### Post-Install on VPS
```bash
# 1. Fill BOT_TELEGRAM, TELEGRAM_ID, GROQ_API_KEY in .env
nano .env

# 2. (1-time) Login Voice Chat Assistant
./voice_worker/.venv/bin/python voice_worker/generate_session.py

# 3. Restart app & check logs
pm2 restart bot-telegram
pm2 logs bot-telegram
```

### Windows One-File Installer (Local / Windows RDP)
```powershell
powershell -ExecutionPolicy Bypass -File deploy\install.ps1
```

---

## 6. Debugging & Troubleshooting Playbook

### Voice Chat Music Plays Briefly Then Stops / No Sound
1. Open **http://localhost:3000/api/music/debug** while playing to inspect:
   - `voiceWorker.playback_times` — check if `call_py.time(chat_id)` keeps counting up or stalls.
   - `voiceWorker.recent_logs` — check `[EVENT stream_end]`, `[EVENT chat_update]`, `[EVENT participant]`, and `[DEBUG HEARTBEAT]`.
   - `voiceWorker.ffmpeg` & `voiceWorker.ffprobe` — both must show valid `.exe` paths.
2. Check **same-account conflict**: If the assistant (`TELEGRAM_SESSION_STRING`) is the **same Telegram account** you are using to join the Video Chat on Desktop/Mobile, Telegram may drop or mute one of the sessions. Re-run `npm.cmd run voice:login` using a separate assistant account.
3. Check **mute status**: Look for `muted=True` / `muted_by_admin=True` in `[EVENT participant]` logs. Make the assistant a Group Admin or allow participants to speak in the Video Chat.

### Common Errors & Fixes
- **`connect ECONNREFUSED 127.0.0.1:3306`**: Start Laragon MySQL/MariaDB before running `node app.js`.
- **`Error: listen EADDRINUSE :::3000`**: Another `node app.js` is already running. Stop the previous terminal or run `Stop-Process -Name node -Force`.
- **Old Python worker stuck on port `3099`**: Run `Stop-Process -Name python -Force` before restarting `node app.js`.
- **`npm.ps1 cannot be loaded` in PowerShell**: Use `npm.cmd` instead of `npm`.
- **`yt-dlp` `HTTP Error 403: Forbidden`**: Ensure `jsRuntimes: 'node:' + process.execPath` is passed (already configured in `MediaService.js` and `MusicService.js`) and update `yt-dlp.exe` if needed via `& 'node_modules\yt-dlp-exec\bin\yt-dlp.exe' -U`.
- **`ffprobe not installed`**: Ensure `ffprobe-static` is installed (`npm.cmd install ffprobe-static`) and `voice_worker/worker.py` resolves `node_modules/ffprobe-static/bin/win32/x64/ffprobe.exe`.
