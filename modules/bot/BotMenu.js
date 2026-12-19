import { Markup } from 'telegraf';
import { SettingService } from '../setting/SettingService.js';
import { HrisService, getLocalDateAndDateTime } from '../hris/HrisService.js';
import { MusicService, formatDuration } from '../music/MusicService.js';
import { VoiceWorkerClient } from '../music/VoiceWorkerClient.js';
import { isBotOwner } from './BotMiddleware.js';

const PENDING_TTL_MS = 3 * 60 * 1000;
// Map<`${chatId}:${userId}`, { type, targetChatId, expiresAt }>
const pendingInputs = new Map();

function pendingKey(chatId, userId) {
  return `${chatId}:${userId}`;
}

function setPendingInput(chatId, userId, data) {
  pendingInputs.set(pendingKey(chatId, userId), {
    ...data,
    expiresAt: Date.now() + PENDING_TTL_MS,
  });
}

function getPendingInput(chatId, userId) {
  const key = pendingKey(chatId, userId);
  const entry = pendingInputs.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    pendingInputs.delete(key);
    return null;
  }
  return entry;
}

function clearPendingInput(chatId, userId) {
  pendingInputs.delete(pendingKey(chatId, userId));
}

function shortTime(dt) {
  if (!dt) return '-';
  const s = String(dt);
  return s.length >= 16 ? s.slice(11, 16) : s;
}

function getSenderName(from) {
  if (!from) return 'Unknown';
  const full = [from.first_name, from.last_name].filter(Boolean).join(' ');
  return full || from.username || `User ${from.id}`;
}

function maskSecret(str = '') {
  if (str.length <= 8) return '****';
  return `${str.slice(0, 4)}****${str.slice(-4)}`;
}

async function isAdminOrOwner(ctx) {
  if (isBotOwner(ctx.from?.id)) return true;
  if (ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup') {
    try {
      const member = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
      return ['creator', 'administrator'].includes(member.status);
    } catch {
      return false;
    }
  }
  return false;
}

async function resolveMusicTargetChatId(ctx) {
  const chatType = ctx.chat?.type;
  if (chatType === 'group' || chatType === 'supergroup') {
    return ctx.chat.id;
  }
  const groups = await SettingService.getActiveGroups();
  const configured = groups.find((g) => g.rtmp_url && g.rtmp_key);
  if (configured) return configured.chat_id;
  if (groups.length > 0 && process.env.DEFAULT_RTMP_URL && process.env.DEFAULT_RTMP_KEY) {
    return groups[0].chat_id;
  }
  return ctx.chat.id;
}

function mainMenuMarkup() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🏢 Employee Attendance', 'menu:attendance')],
    [Markup.button.callback('⚙️ Setting Attendance', 'menu:att_setting')],
    [Markup.button.callback('🎵 Play Music (Video Chat)', 'menu:music')],
    [Markup.button.callback('🧠 AI Bot Switch', 'menu:ai')],
  ]);
}

async function buildMainMenuText(chatId) {
  const [aiActive, schedule] = await Promise.all([
    SettingService.isAiEnabled(chatId),
    SettingService.getAttendanceSchedule(),
  ]);
  const { date } = getLocalDateAndDateTime();
  return [
    `📋 *Main Menu — Bot Telegram*`,
    `📅 Date: \`${date}\``,
    `🕒 Work: \`${schedule.workStart} - ${schedule.workEnd}\` | ☕ Break: \`${schedule.breakStart} - ${schedule.breakEnd}\``,
    `🧠 AI Mode: ${aiActive ? '🟢 ON' : '🔴 OFF'}`,
    ``,
    `Pilih menu di bawah ini:`,
  ].join('\n');
}

async function buildAttendanceMenuView(telegramUser) {
  const [{ date, employee, attendance }, schedule] = await Promise.all([
    HrisService.getTodayStatusTelegram(telegramUser),
    SettingService.getAttendanceSchedule(),
  ]);

  const name = employee?.full_name || getSenderName(telegramUser);
  const hadirStr = attendance?.check_in_time
    ? `\`${shortTime(attendance.check_in_time)}\` (${attendance.status.toUpperCase()})`
    : '_Belum Hadir_';
  const breakStartStr = attendance?.break_start_time
    ? `\`${shortTime(attendance.break_start_time)}\``
    : '-';
  const breakEndStr = attendance?.break_end_time
    ? `\`${shortTime(attendance.break_end_time)}\` (${attendance.break_minutes ?? 0}m)`
    : '-';
  const pulangStr = attendance?.check_out_time
    ? `\`${shortTime(attendance.check_out_time)}\` (${attendance.work_hours ?? 0} jam)`
    : '-';

  const text = [
    `🏢 *Employee Attendance*`,
    `📅 Tanggal: \`${date}\``,
    `👤 Karyawan: *${name}*`,
    `🕒 Jadwal: \`${schedule.workStart} - ${schedule.workEnd}\` (Istirahat \`${schedule.breakStart} - ${schedule.breakEnd}\`)`,
    ``,
    `• ✅ Hadir: ${hadirStr}`,
    `• ☕ Istirahat Start: ${breakStartStr}`,
    `• 🔄 Istirahat End: ${breakEndStr}`,
    `• 🏠 Pulang: ${pulangStr}`,
    ``,
    `Klik tombol di bawah untuk mencatat absensi:`,
  ].join('\n');

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback('✅ Hadir', 'att:hadir'),
      Markup.button.callback('☕ Istirahat Start', 'att:break_start'),
    ],
    [
      Markup.button.callback('🔄 Istirahat End', 'att:break_end'),
      Markup.button.callback('🏠 Pulang', 'att:pulang'),
    ],
    [
      Markup.button.callback('🔄 Refresh', 'menu:attendance'),
      Markup.button.callback('⬅️ Main Menu', 'menu:main'),
    ],
  ]);

  return { text, keyboard };
}

async function buildSettingAttendanceMenuView() {
  const [schedule, empCount, recap] = await Promise.all([
    SettingService.getAttendanceSchedule(),
    HrisService.countActiveEmployees(),
    HrisService.getDailyRecap(),
  ]);

  const text = [
    `⚙️ *Setting Attendance (HRIS)*`,
    `📅 Hari Ini: \`${recap.date}\``,
    `👥 Active Employees: *${empCount}*`,
    `🕒 Work Hours: \`${schedule.workStart} - ${schedule.workEnd}\``,
    `☕ Break Hours: \`${schedule.breakStart} - ${schedule.breakEnd}\` (${schedule.breakDurationMinutes} min)`,
    `📊 Absen Hari Ini: *${recap.summary.total_records || 0}* (Present: ${
      recap.summary.present_count || 0
    }, Late: ${recap.summary.late_count || 0})`,
    ``,
    `Pilih pengaturan di bawah:`,
  ].join('\n');

  const keyboard = Markup.inlineKeyboard([
    [Markup.button.callback(`📋 Check Attendance List (${recap.date})`, 'attset:today_list')],
    [Markup.button.callback('👤 Setting Employee', 'attset:employees')],
    [
      Markup.button.callback('🕒 Work Hours', 'attset:prompt_work_hours'),
      Markup.button.callback('☕ Break Hours', 'attset:prompt_break_hours'),
    ],
    [Markup.button.callback('⬅️ Main Menu', 'menu:main')],
  ]);

  return { text, keyboard };
}

async function buildTodayAttendanceListView() {
  const { date, summary, records } = await HrisService.getDailyRecap();
  const lines = [
    `📋 *Attendance List — Hari Ini (${date})*`,
    `Total: *${summary.total_records || 0}* | Hadir: ${summary.present_count || 0} | Telat: ${
      summary.late_count || 0
    } | Izin/Sakit: ${summary.leave_count || 0} | Pulang: ${summary.checked_out_count || 0}`,
    ``,
  ];

  if (records.length === 0) {
    lines.push('_Belum ada karyawan yang absen hari ini._');
  } else {
    records.forEach((r, idx) => {
      const inT = shortTime(r.check_in_time);
      const bStart = shortTime(r.break_start_time);
      const bEnd = shortTime(r.break_end_time);
      const outT = shortTime(r.check_out_time);
      const breakInfo =
        r.break_start_time || r.break_end_time ? ` | ☕ ${bStart}-${bEnd}` : '';
      const hrs = r.work_hours !== null ? ` (${r.work_hours}h)` : '';
      lines.push(
        `${idx + 1}. *${r.full_name}* (${r.department}) — *${r.status.toUpperCase()}*\n   ✅ ${inT}${breakInfo} | 🏠 ${outT}${hrs}`
      );
    });
  }

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback('🔄 Refresh Today', 'attset:today_list'),
      Markup.button.callback('⬅️ Back to Setting', 'menu:att_setting'),
    ],
    [Markup.button.callback('🏠 Main Menu', 'menu:main')],
  ]);

  return { text: lines.join('\n'), keyboard };
}

async function buildEmployeeListView() {
  const employees = await HrisService.listEmployees();
  const lines = [`👤 *Setting Employee* (Total: ${employees.length})`, ''];

  if (employees.length === 0) {
    lines.push('_Belum ada karyawan terdaftar._');
  } else {
    employees.slice(0, 20).forEach((e, idx) => {
      const tg = e.telegram_user_id ? ` · TG:\`${e.telegram_user_id}\`` : '';
      lines.push(`${idx + 1}. *${e.full_name}* (\`${e.employee_code}\`) — ${e.department}/${e.position}${tg}`);
    });
    if (employees.length > 20) {
      lines.push(`...and ${employees.length - 20} more (view all at /hris).`);
    }
  }

  const keyboard = Markup.inlineKeyboard([
    [Markup.button.callback('➕ Add / Update Employee', 'attset:prompt_employee')],
    [
      Markup.button.callback('⬅️ Back to Setting', 'menu:att_setting'),
      Markup.button.callback('🏠 Main Menu', 'menu:main'),
    ],
  ]);

  return { text: lines.join('\n'), keyboard };
}

async function buildMusicMenuView(ctx) {
  const targetChatId = await resolveMusicTargetChatId(ctx);
  const [status, voiceHealth] = await Promise.all([
    Promise.resolve(MusicService.getQueueStatus(targetChatId)),
    VoiceWorkerClient.refreshHealth(),
  ]);

  const voiceBadge = voiceHealth.ready
    ? `🟢 Ready (${voiceHealth.assistantName || 'Assistant'})`
    : voiceHealth.configured
      ? '🟡 Starting...'
      : '🔴 Not Logged In (run npm.cmd run voice:login)';

  const lines = [
    `🎵 *Play Music — Group Video Chat*`,
    `🎙️ Voice Assistant: ${voiceBadge}`,
    ``,
  ];

  if (status.isPlaying && status.current) {
    lines.push(
      `${status.isPaused ? '⏸ *Paused:*' : '▶️ *Now Playing:*'} ${status.current.title}`,
      `   ${status.current.performer} · \`${formatDuration(status.elapsedSeconds)} / ${formatDuration(
        status.current.duration
      )}\``,
      `📜 Queue: ${status.queue.length} upcoming`
    );
  } else if (status.isPreparing) {
    lines.push(`⏳ *Preparing track to play in Video Chat...*`);
  } else {
    lines.push(`🔇 _No music currently playing._`);
  }

  const keyboard = Markup.inlineKeyboard([
    [Markup.button.callback('▶️ Play YouTube Link', 'musicmenu:prompt_play')],
    [
      Markup.button.callback('⏸ Pause', `music:pause:${targetChatId}`),
      Markup.button.callback('▶️ Resume', `music:resume:${targetChatId}`),
    ],
    [
      Markup.button.callback('⏭ Skip', `music:skip:${targetChatId}`),
      Markup.button.callback('📜 Queue', `music:queue:${targetChatId}`),
      Markup.button.callback('⏹ Stop', `music:stop:${targetChatId}`),
    ],
    [
      Markup.button.callback('🔄 Refresh', 'menu:music'),
      Markup.button.callback('⬅️ Main Menu', 'menu:main'),
    ],
  ]);

  return { text: lines.join('\n'), keyboard };
}

async function editOrReply(ctx, text, keyboard) {
  const opts = { parse_mode: 'Markdown', ...keyboard };
  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(text, opts);
      return;
    } catch {
      // Fallback if message content is identical or too old to edit
    }
  }
  await ctx.reply(text, opts);
}

export async function handlePendingMenuInput(ctx) {
  const text = (ctx.message?.text || '').trim();
  if (!text || text.startsWith('/')) return false;

  const pending = getPendingInput(ctx.chat.id, ctx.from.id);
  if (!pending) return false;

  clearPendingInput(ctx.chat.id, ctx.from.id);
  const actor = getSenderName(ctx.from);

  // 1. Pending: Play YouTube Link
  if (pending.type === 'play_music') {
    const targetChatId = pending.targetChatId || (await resolveMusicTargetChatId(ctx));
    const statusMsg = await ctx.reply('🔎 Fetching YouTube track info...');

    try {
      const notifyFn = async (msgText, opts = {}) => {
        const extra = { parse_mode: 'Markdown' };
        if (opts.showControls) {
          Object.assign(
            extra,
            Markup.inlineKeyboard([
              [
                Markup.button.callback('⏭ Skip', `music:skip:${targetChatId}`),
                Markup.button.callback('📜 Queue', `music:queue:${targetChatId}`),
                Markup.button.callback('⏹ Stop', `music:stop:${targetChatId}`),
              ],
            ])
          );
        }
        await ctx.telegram.sendMessage(targetChatId, msgText, extra);
      };

      const result = await MusicService.enqueueAndPlay({
        chatId: targetChatId,
        url: text,
        requestedBy: actor,
        requestedById: ctx.from.id,
        notifyFn,
      });

      if (result.queued) {
        await ctx.telegram
          .editMessageText(
            ctx.chat.id,
            statusMsg.message_id,
            undefined,
            `➕ *Added to Video Chat Queue (#${result.position})*\n• *${result.track.title}* (\`${formatDuration(
              result.track.duration
            )}\`)`,
            { parse_mode: 'Markdown' }
          )
          .catch(() => {});
      } else {
        await ctx.telegram
          .editMessageText(
            ctx.chat.id,
            statusMsg.message_id,
            undefined,
            `⏳ Preparing *${result.track.title}* (\`${formatDuration(
              result.track.duration
            )}\`) for Group Video Chat...`,
            { parse_mode: 'Markdown' }
          )
          .catch(() => {});
      }
    } catch (error) {
      const msg =
        error.code === 'VOICE_NOT_CONFIGURED' || error.code === 'RTMP_NOT_CONFIGURED'
          ? '🎙️ Voice Chat Assistant belum login. Jalankan `npm.cmd run voice:login` di terminal server, lalu restart `node app.js`.'
          : `❌ Failed to play link: ${error.message}`;
      await ctx.telegram
        .editMessageText(ctx.chat.id, statusMsg.message_id, undefined, msg, {
          parse_mode: 'Markdown',
        })
        .catch(() => ctx.reply(msg, { parse_mode: 'Markdown' }));
    }
    return true;
  }

  // 2. Pending: Set Work Hours
  if (pending.type === 'set_work_hours') {
    const match = text.match(/(\d{2}:\d{2})\s*(?:-|to|s\/d|\s)\s*(\d{2}:\d{2})/i);
    if (!match) {
      await ctx.reply('❌ Format salah. Contoh: `08:30 - 17:30`', {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back to Setting', 'menu:att_setting')]]),
      });
      return true;
    }
    try {
      const saved = await SettingService.setWorkHours(match[1], match[2], actor);
      await ctx.reply(
        `✅ *Work Hours Updated*\n🕒 Jam Kerja: \`${saved.workStart} - ${saved.workEnd}\``,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([[Markup.button.callback('⚙️ Back to Setting Attendance', 'menu:att_setting')]]),
        }
      );
    } catch (err) {
      await ctx.reply(`❌ ${err.message}`);
    }
    return true;
  }

  // 3. Pending: Set Break Hours
  if (pending.type === 'set_break_hours') {
    const match = text.match(/(\d{2}:\d{2})\s*(?:-|to|s\/d|\s)\s*(\d{2}:\d{2})/i);
    if (!match) {
      await ctx.reply('❌ Format salah. Contoh: `12:00 - 13:00`', {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Back to Setting', 'menu:att_setting')]]),
      });
      return true;
    }
    try {
      const saved = await SettingService.setBreakHours(match[1], match[2], actor);
      await ctx.reply(
        `✅ *Break Hours Updated*\n☕ Jam Istirahat: \`${saved.breakStart} - ${saved.breakEnd}\` (${saved.breakDurationMinutes} menit)`,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([[Markup.button.callback('⚙️ Back to Setting Attendance', 'menu:att_setting')]]),
        }
      );
    } catch (err) {
      await ctx.reply(`❌ ${err.message}`);
    }
    return true;
  }

  // 4. Pending: Add / Update Employee
  if (pending.type === 'set_employee') {
    const parts = text.split('|').map((p) => p.trim()).filter(Boolean);
    try {
      let telegramUserId = ctx.from.id;
      let telegramUsername = ctx.from.username || null;
      let fullName = '';
      let department = 'General';
      let position = 'Staff';

      if (parts.length >= 4 && /^\d+$/.test(parts[0])) {
        telegramUserId = Number(parts[0]);
        telegramUsername = null;
        fullName = parts[1];
        department = parts[2] || 'General';
        position = parts[3] || 'Staff';
      } else {
        fullName = parts[0];
        department = parts[1] || 'General';
        position = parts[2] || 'Staff';
      }

      const emp = await HrisService.registerEmployee({
        telegramUserId,
        telegramUsername,
        fullName,
        department,
        position,
      });

      await ctx.reply(
        `✅ *Employee Saved*\n` +
          `• Code: \`${emp.employee_code}\`\n` +
          `• Name: *${emp.full_name}*\n` +
          `• Dept/Pos: ${emp.department} / ${emp.position}\n` +
          `• Telegram ID: \`${emp.telegram_user_id || '-'}\``,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([[Markup.button.callback('👤 Back to Employees', 'attset:employees')]]),
        }
      );
    } catch (err) {
      await ctx.reply(`❌ Failed to save employee: ${err.message}`);
    }
    return true;
  }

  // 5. Pending: Setup RTMP Stream
  if (pending.type === 'set_rtmp') {
    await ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
    const parts = text.split(/\s+/).filter(Boolean);
    if (parts.length < 2) {
      await ctx.reply('❌ Format salah. Kirim: `<rtmp_url> <stream_key>`', {
        parse_mode: 'Markdown',
      });
      return true;
    }
    try {
      const targetChatId = pending.targetChatId || ctx.chat.id;
      const saved = await SettingService.setGroupStreamConfig({
        chatId: targetChatId,
        title: ctx.chat.title || `Group ${targetChatId}`,
        chatType: ctx.chat.type === 'group' ? 'group' : 'supergroup',
        rtmpUrl: parts[0],
        rtmpKey: parts[1],
        addedBy: ctx.from.id,
      });
      await ctx.reply(
        `✅ *RTMP Stream Saved*\n• Server: \`${saved.rtmp_url}\`\n• Key: \`${maskSecret(saved.rtmp_key)}\``,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([[Markup.button.callback('🎵 Back to Music Menu', 'menu:music')]]),
        }
      );
    } catch (err) {
      await ctx.reply(`❌ ${err.message}`);
    }
    return true;
  }

  return false;
}

export function registerMenuHandlers(bot) {
  // Summon interactive main menu
  bot.command('menu', async (ctx) => {
    const text = await buildMainMenuText(ctx.chat.id);
    await ctx.reply(text, { parse_mode: 'Markdown', ...mainMenuMarkup() });
  });

  // Back to Main Menu
  bot.action('menu:main', async (ctx) => {
    clearPendingInput(ctx.chat.id, ctx.from.id);
    await ctx.answerCbQuery();
    const text = await buildMainMenuText(ctx.chat.id);
    await editOrReply(ctx, text, mainMenuMarkup());
  });

  // Cancel any pending text prompt
  bot.action('menu:cancel', async (ctx) => {
    clearPendingInput(ctx.chat.id, ctx.from.id);
    await ctx.answerCbQuery('Cancelled');
    const text = await buildMainMenuText(ctx.chat.id);
    await editOrReply(ctx, text, mainMenuMarkup());
  });

  // --- 1. Employee Attendance Menu & 4 Flow Buttons ---
  bot.action('menu:attendance', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, keyboard } = await buildAttendanceMenuView(ctx.from);
    await editOrReply(ctx, text, keyboard);
  });

  bot.action('att:hadir', async (ctx) => {
    try {
      const result = await HrisService.checkInTelegram(ctx.from);
      if (result.alreadyCheckedIn) {
        await ctx.answerCbQuery(`Sudah Hadir pukul ${shortTime(result.attendance.check_in_time)}`, {
          show_alert: true,
        });
      } else {
        const badge = result.attendance.status === 'late' ? 'TERLAMBAT' : 'HADIR';
        await ctx.answerCbQuery(`✅ ${badge} tercatat!`);
        await ctx.reply(
          `✅ *${result.employee.full_name}* — *Hadir* tercatat pukul \`${shortTime(
            result.attendance.check_in_time
          )}\` (${result.attendance.status.toUpperCase()})`,
          { parse_mode: 'Markdown' }
        );
      }
      const { text, keyboard } = await buildAttendanceMenuView(ctx.from);
      await editOrReply(ctx, text, keyboard);
    } catch (err) {
      await ctx.answerCbQuery(err.message.slice(0, 180), { show_alert: true });
    }
  });

  bot.action('att:break_start', async (ctx) => {
    try {
      const result = await HrisService.breakStartTelegram(ctx.from);
      if (result.alreadyStarted) {
        await ctx.answerCbQuery(
          `Sudah Istirahat Start pukul ${shortTime(result.attendance.break_start_time)}`,
          { show_alert: true }
        );
      } else {
        await ctx.answerCbQuery('☕ Istirahat Start tercatat!');
        await ctx.reply(
          `☕ *${result.employee.full_name}* — *Istirahat Start* pukul \`${shortTime(
            result.attendance.break_start_time
          )}\``,
          { parse_mode: 'Markdown' }
        );
      }
      const { text, keyboard } = await buildAttendanceMenuView(ctx.from);
      await editOrReply(ctx, text, keyboard);
    } catch (err) {
      await ctx.answerCbQuery(err.message.slice(0, 180), { show_alert: true });
    }
  });

  bot.action('att:break_end', async (ctx) => {
    try {
      const result = await HrisService.breakEndTelegram(ctx.from);
      if (result.alreadyEnded) {
        await ctx.answerCbQuery(
          `Sudah Istirahat End pukul ${shortTime(result.attendance.break_end_time)}`,
          { show_alert: true }
        );
      } else {
        const warn = result.exceededBreak
          ? ` ⚠️ (melebihi batas ${result.allowedBreakMinutes} menit)`
          : '';
        await ctx.answerCbQuery(`🔄 Istirahat End (${result.attendance.break_minutes}m)`);
        await ctx.reply(
          `🔄 *${result.employee.full_name}* — *Istirahat End* pukul \`${shortTime(
            result.attendance.break_end_time
          )}\` (Durasi: *${result.attendance.break_minutes} menit*)${warn}`,
          { parse_mode: 'Markdown' }
        );
      }
      const { text, keyboard } = await buildAttendanceMenuView(ctx.from);
      await editOrReply(ctx, text, keyboard);
    } catch (err) {
      await ctx.answerCbQuery(err.message.slice(0, 180), { show_alert: true });
    }
  });

  bot.action('att:pulang', async (ctx) => {
    try {
      const result = await HrisService.checkOutTelegram(ctx.from);
      if (result.alreadyCheckedOut) {
        await ctx.answerCbQuery(
          `Sudah Pulang pukul ${shortTime(result.attendance.check_out_time)}`,
          { show_alert: true }
        );
      } else {
        await ctx.answerCbQuery(`🏠 Pulang tercatat (${result.attendance.work_hours} jam)`);
        await ctx.reply(
          `🏠 *${result.employee.full_name}* — *Pulang* pukul \`${shortTime(
            result.attendance.check_out_time
          )}\` | Total Kerja: *${result.attendance.work_hours} jam*`,
          { parse_mode: 'Markdown' }
        );
      }
      const { text, keyboard } = await buildAttendanceMenuView(ctx.from);
      await editOrReply(ctx, text, keyboard);
    } catch (err) {
      await ctx.answerCbQuery(err.message.slice(0, 180), { show_alert: true });
    }
  });

  // --- 2. Setting Attendance Menu ---
  bot.action('menu:att_setting', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, keyboard } = await buildSettingAttendanceMenuView();
    await editOrReply(ctx, text, keyboard);
  });

  bot.action('attset:today_list', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, keyboard } = await buildTodayAttendanceListView();
    await editOrReply(ctx, text, keyboard);
  });

  bot.action('attset:employees', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, keyboard } = await buildEmployeeListView();
    await editOrReply(ctx, text, keyboard);
  });

  bot.action('attset:prompt_employee', async (ctx) => {
    await ctx.answerCbQuery();
    setPendingInput(ctx.chat.id, ctx.from.id, { type: 'set_employee' });
    await ctx.reply(
      `👤 *Add / Update Employee*\n\n` +
        `Kirim data karyawan dengan salah satu format:\n` +
        `• Untuk diri sendiri:\n  \`Nama Lengkap | Departemen | Posisi\`\n` +
        `• Untuk karyawan lain (dengan Telegram ID):\n  \`TelegramID | Nama Lengkap | Departemen | Posisi\`\n\n` +
        `Contoh: \`Budi Santoso | IT | Backend Developer\``,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'menu:cancel')]]),
      }
    );
  });

  bot.action('attset:prompt_work_hours', async (ctx) => {
    if (!(await isAdminOrOwner(ctx))) {
      return ctx.answerCbQuery('🔒 Hanya admin grup / owner yang bisa ubah Work Hours.', {
        show_alert: true,
      });
    }
    await ctx.answerCbQuery();
    const schedule = await SettingService.getAttendanceSchedule();
    setPendingInput(ctx.chat.id, ctx.from.id, { type: 'set_work_hours' });
    await ctx.reply(
      `🕒 *Setting Work Hours*\n` +
        `Saat ini: \`${schedule.workStart} - ${schedule.workEnd}\`\n\n` +
        `Kirim jam kerja baru dengan format \`HH:mm - HH:mm\`\nContoh: \`08:30 - 17:30\``,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'menu:cancel')]]),
      }
    );
  });

  bot.action('attset:prompt_break_hours', async (ctx) => {
    if (!(await isAdminOrOwner(ctx))) {
      return ctx.answerCbQuery('🔒 Hanya admin grup / owner yang bisa ubah Break Hours.', {
        show_alert: true,
      });
    }
    await ctx.answerCbQuery();
    const schedule = await SettingService.getAttendanceSchedule();
    setPendingInput(ctx.chat.id, ctx.from.id, { type: 'set_break_hours' });
    await ctx.reply(
      `☕ *Setting Break Hours*\n` +
        `Saat ini: \`${schedule.breakStart} - ${schedule.breakEnd}\` (${schedule.breakDurationMinutes} menit)\n\n` +
        `Kirim jam istirahat baru dengan format \`HH:mm - HH:mm\`\nContoh: \`12:00 - 13:00\``,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'menu:cancel')]]),
      }
    );
  });

  // --- 3. Play Music Menu ---
  bot.action('menu:music', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, keyboard } = await buildMusicMenuView(ctx);
    await editOrReply(ctx, text, keyboard);
  });

  bot.action('musicmenu:prompt_play', async (ctx) => {
    await ctx.answerCbQuery();
    const targetChatId = await resolveMusicTargetChatId(ctx);
    setPendingInput(ctx.chat.id, ctx.from.id, {
      type: 'play_music',
      targetChatId,
    });
    await ctx.reply(
      `🎵 *Play YouTube Music in Video Chat*\n\nKirim link YouTube sekarang (contoh: \`https://youtu.be/...\`) untuk langsung diputar di Video Chat!`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'menu:cancel')]]),
      }
    );
  });

  bot.action('musicmenu:prompt_rtmp', async (ctx) => {
    if (!(await isAdminOrOwner(ctx))) {
      return ctx.answerCbQuery('🔒 Hanya admin grup / owner yang bisa set RTMP Stream.', {
        show_alert: true,
      });
    }
    await ctx.answerCbQuery();
    const targetChatId = await resolveMusicTargetChatId(ctx);
    setPendingInput(ctx.chat.id, ctx.from.id, {
      type: 'set_rtmp',
      targetChatId,
    });
    await ctx.reply(
      `📡 *Setup Video Chat RTMP Stream*\n\n` +
        `Kirim Server URL & Stream Key dipisahkan spasi:\n` +
        `\`rtmps://dc4-1.rtmp.t.me/s/ YOUR_STREAM_KEY\`\n\n` +
        `_(Pesan kamu akan otomatis dihapus agar Stream Key tetap aman.)_`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'menu:cancel')]]),
      }
    );
  });

  // --- 4. AI Switch Submenu ---
  bot.action('menu:ai', async (ctx) => {
    await ctx.answerCbQuery();
    const isGroup = ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup';
    const currentStatus = await SettingService.isAiEnabled(isGroup ? ctx.chat.id : null);
    await editOrReply(
      ctx,
      `🧠 *AI Bot Control Switch*\nCurrent Status: ${
        currentStatus ? '🟢 ON (Active)' : '🔴 OFF (Inactive)'
      }\n\nPilih aksi:`,
      Markup.inlineKeyboard([
        [
          Markup.button.callback('🟢 Activate AI (ON)', 'ai_switch:on'),
          Markup.button.callback('🔴 Deactivate AI (OFF)', 'ai_switch:off'),
        ],
        [Markup.button.callback('⬅️ Main Menu', 'menu:main')],
      ])
    );
  });
}
