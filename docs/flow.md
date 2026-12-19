# System & Feature Flows — Bot Telegram

Last Updated: 2026-12-19

This document describes the end-to-end architecture and runtime data flows of every subsystem so developers and AI agents can trace any feature quickly.

---

## 1. High-Level Architecture

```mermaid
flowchart LR
    TG["Telegram Users & Groups"] <-->|"Bot API (Telegraf polling)"| BOT["modules/bot (BotService, BotMiddleware, BotHandlers, BotMenu)"]
    WEB["Admin Browser (localhost:3000)"] <-->|"Express + Handlebars"| ROUTES["routes/index.js & Module Controllers"]
    BOT --> SERVICES["Feature Services (Setting, Hris, Chat, Ai, Media, Music)"]
    ROUTES --> SERVICES
    SERVICES --> REPOS["Repositories (Raw SQL via db.js)"]
    REPOS --> MYSQL[("MySQL / MariaDB: bot_telegram_db")]
    SERVICES -->|"HTTPS fetch"| GROQ["Groq API (openai/gpt-oss-120b)"]
    SERVICES -->|"yt-dlp + ffmpeg-static"| MEDIA["Local Media & Temp Files (tmp/)"]
    SERVICES -->|"HTTP 127.0.0.1:3099"| WORKER["voice_worker/worker.py (py-tgcalls + pyrofork)"]
    WORKER -->|"MTProto + WebRTC"| VC["Telegram Group Video Chat"]
    WORKER -->|"POST /api/music/stream-ended"| ROUTES
```

---

## 2. Group-Only Access Control Flow (`modules/bot/BotMiddleware.js`)

Every incoming Telegram update passes through `createGroupGateMiddleware()` before reaching any command or message handler:

```mermaid
flowchart TD
    IN["Incoming Telegram Update"] --> CHECK_SYS{"my_chat_member or chat_member?"}
    CHECK_SYS -->|"Yes"| ALLOW_SYS["Invalidate membership cache -> next()"]
    CHECK_SYS -->|"No"| CHECK_FLAG{"settings.group_access_only == true?"}
    CHECK_FLAG -->|"No"| NEXT["Allow -> next()"]
    CHECK_FLAG -->|"Yes"| OWNER_BOOT{"Owner ID AND /setgroup|/setstream|/groups|/id?"}
    OWNER_BOOT -->|"Yes"| NEXT
    OWNER_BOOT -->|"No"| LOAD_GRP["Load active allowed_groups from MySQL"]
    LOAD_GRP --> HAS_GRP{"Any active group?"}
    HAS_GRP -->|"No"| OWNER_CHK{"Is bot owner?"}
    OWNER_CHK -->|"Yes"| NEXT
    OWNER_CHK -->|"No"| DENY["Reply: Access Denied (no group registered)"]
    HAS_GRP -->|"Yes"| IN_GRP{"Message inside an active allowed group?"}
    IN_GRP -->|"Yes"| NEXT
    IN_GRP -->|"No (Private DM or other chat)"| API_CHK["getChatMember(group.chat_id, userId) (60s TTL cache)"]
    API_CHK -->|"creator/admin/member"| NEXT
    API_CHK -->|"left/kicked/error"| DENY2["Reply: Access Denied (join authorized group first)"]
```

- When the bot is added to a group (`my_chat_member`), `BotHandlers.js` automatically registers that group in `allowed_groups` and clears the membership cache.

---

## 3. Interactive `/menu` Flow (`modules/bot/BotMenu.js`)

```mermaid
flowchart TD
    CMD["/menu (or Open Menu button)"] --> MAIN["Main Menu Inline Keyboard"]
    MAIN --> M1["🏢 Employee Attendance"]
    MAIN --> M2["⚙️ Setting Attendance"]
    MAIN --> M3["🎵 Play Music (Video Chat)"]
    MAIN --> M4["🧠 AI Bot Switch"]

    M1 --> A1["✅ Hadir -> HrisService.checkInTelegram()"]
    M1 --> A2["☕ Istirahat Start -> HrisService.breakStartTelegram()"]
    M1 --> A3["🔄 Istirahat End -> HrisService.breakEndTelegram()"]
    M1 --> A4["🏠 Pulang -> HrisService.checkOutTelegram()"]

    M2 --> S1["📋 Attendance List (Today) -> HrisService.getDailyRecap(today)"]
    M2 --> S2["👤 Setting Employee -> list + pending 'set_employee' prompt"]
    M2 --> S3["🕒 Work Hours -> pending 'set_work_hours' prompt (admin)"]
    M2 --> S4["☕ Break Hours -> pending 'set_break_hours' prompt (admin)"]

    M3 --> P1["▶️ Play YouTube Link -> pending 'play_music' prompt"]
    M3 --> P2["⏸ Pause / ▶️ Resume / ⏭ Skip / 📜 Queue / ⏹ Stop"]

    M4 --> AI1["🟢 AI ON / 🔴 AI OFF -> SettingService.setAiEnabled()"]
```

### Pending Text Input Interception
1. Clicking a button that requires text input (`Play YouTube Link`, `Work Hours`, `Break Hours`, `Add/Update Employee`, `Setup RTMP`) stores `{ type, targetChatId, expiresAt }` in `pendingInputs` keyed by `${chatId}:${userId}` (3-minute TTL).
2. In `BotHandlers.js`, `bot.on('text')` calls `await handlePendingMenuInput(ctx)` **before** logging/AI auto-reply.
3. If a pending prompt exists, `BotMenu.js` consumes it, executes the action, and returns `true` so Groq AI does not treat the input as a chat question.

---

## 4. HRIS 4-Step Employee Attendance Flow (`modules/hris/`)

1. **`✅ Hadir` (`/checkin`, `/absen`, `/masuk`)**:
   - Finds employee by `telegram_user_id` (auto-registers if not found).
   - Rejects duplicate check-in for today (`uq_employee_date`).
   - Compares current local `HH:mm` against `settings.work_start_time` (default `09:00`): sets `status = 'late'` if later, else `'present'`.
   - Inserts into `attendances` (`check_in_time`, `status`, `source = 'telegram'`).
2. **`☕ Istirahat Start`**:
   - Verifies user has checked in today and has not checked out or already started break.
   - Updates `attendances.break_start_time = NOW`.
3. **`🔄 Istirahat End`**:
   - Verifies `break_start_time` exists and `break_end_time` is null.
   - Computes `break_minutes = round((end - start) / 60000)`.
   - Updates `break_end_time` & `break_minutes`; warns if `break_minutes > settings.break_duration_minutes`.
4. **`🏠 Pulang` (`/checkout`, `/pulang`)**:
   - Verifies check-in exists and not yet checked out.
   - If break was started but never ended, auto-closes `break_end_time` at checkout time.
   - Computes net `work_hours = ((check_out - check_in) - break_minutes) / 3600000`.
   - Updates `check_out_time` & `work_hours`.
5. **Today's Attendance List & Web Panel**:
   - Telegram `/menu -> Setting Attendance -> Check Attendance List` queries `HrisService.getDailyRecap()` for **today's date only**.
   - Web `/hris` supports date/employee/status filtering, manual entry, employee CRUD, and CSV export (`/hris/export`).

---

## 5. Video Chat Music Streaming Flow (`modules/music/` + `voice_worker/`)

### Mode A (Primary): MTProto Voice Chat Assistant (`py-tgcalls 3.0.1`)
Works inside a **normal Telegram Group Video Chat** (participants can unmute & talk alongside music, like Discord):

```mermaid
sequenceDiagram
    participant U as Telegram User
    participant B as BotHandlers / BotMenu
    participant M as MusicService (Node)
    participant Y as yt-dlp + ffmpeg-static
    participant W as voice_worker/worker.py (127.0.0.1:3099)
    participant T as Telegram Group Video Chat

    U->>B: /play <youtube_url> (or /menu -> Play Music)
    B->>M: enqueueAndPlay(chatId, url)
    M->>W: GET /health (verify assistant ready)
    M->>Y: dumpSingleJson (--js-runtimes node)
    alt Already Playing
        M-->>B: Queued at position #N
    else Idle
        M->>Y: Download audio -> tmp/stream_xxx/audio.mp3
        M->>W: POST /play { chat_id, audio_path }
        W->>W: MediaStream.check_stream() (ffprobe + ffmpeg)
        W->>T: call_py.play(chat_id, stream, GroupCallConfig(auto_start=True))
        W->>T: call_py.unmute(chat_id)
        W-->>M: 200 OK
        M-->>U: Now Playing + [Pause][Resume][Skip][Queue][Stop]
        loop Every 3s (Debug Heartbeat)
            W->>T: call_py.time(chat_id) & call status
        end
        T-->>W: Event: stream_end (or chat_update drop)
        W->>M: POST 127.0.0.1:3000/api/music/stream-ended { chat_id, reason }
        M->>M: Cleanup tmp/ -> Play next queued track (or POST /leave)
    end
```

### Mode B (Fallback): RTMP Stream (`Stream With...`)
If `VoiceWorkerClient` is not configured/ready, `MusicService` checks `allowed_groups` (`rtmp_url`, `rtmp_key`) or `.env` (`DEFAULT_RTMP_URL`, `DEFAULT_RTMP_KEY`), downloads audio + YouTube thumbnail, and spawns `ffmpeg-static` (`-re`, `1280x720`, `30fps`, `libx264 baseline`, `aac 44100Hz`, `-f flv rtmps://...`) into a Telegram **"Stream With..."** Video Chat.

---

## 6. 10-Second Video to GIF Flow (`modules/media/MediaService.js`)

1. User replies to a video/video_note/video document with `/gif [start_sec] [duration<=10]`, or uploads a video with caption `/gif`.
2. `BotHandlers.js` validates file size <= 20 MB (Telegram `getFile` limit) and fetches temporary URL via `ctx.telegram.getFileLink(fileId)`.
3. `MediaService.convertVideoUrlToGif()` downloads to `tmp/gif_xxx/input.mp4` and runs `ffmpeg-static` with `-ss <start> -t <min(dur, 10)>` and `fps=12,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer`.
4. Bot sends via `ctx.replyWithAnimation(...)`, logs to `media_logs`, and removes `tmp/gif_xxx/`.

---

## 7. Group AI Auto-Reply & Chat Reply/Forwarding Flow

1. Every non-command text message in an authorized chat is logged to `chat_logs` (`direction = 'incoming'`).
2. `BotHandlers.js` checks `SettingService.isAiEnabled(chatId)` (global `settings.ai_enabled` AND per-group `allowed_groups.ai_enabled`).
3. In groups, if `settings.ai_auto_reply_group` is `true`, `AiService.isQuestionMessage(text, botUsername, isReplyToBot)` checks for `?`, `@botUsername`, direct reply to bot, or EN/ID question prefixes (`what`, `how`, `apa`, `bagaimana`, `kenapa`, `tolong`, `jelaskan`, etc.).
4. If matched (or in private DM when AI is ON), `AiService.askGroq()` fetches the last 6 messages from `chat_logs` as context, calls Groq (`openai/gpt-oss-120b`), sends the reply, and logs `is_ai_reply = 1` in `chat_logs`.
5. For manual replies/forwarding:
   - Telegram: `/reply <chat_id> <msg>`, `/forward <target_chat_id>` (replying to target message), `/id`.
   - Web `/chat`: `ChatController` calls `ChatService.sendReply()` / `ChatService.forwardMessage()` via the live Telegraf bot instance.
