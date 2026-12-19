import fs from 'fs';
import { Markup } from 'telegraf';
import { SettingService } from '../setting/SettingService.js';
import { HrisService } from '../hris/HrisService.js';
import { ChatService } from '../chat/ChatService.js';
import { AiService } from '../ai/AiService.js';
import { MediaService } from '../media/MediaService.js';
import { MusicService, formatDuration } from '../music/MusicService.js';
import { registerMenuHandlers, handlePendingMenuInput } from './BotMenu.js';
import { invalidateMembershipCache, isBotOwner } from './BotMiddleware.js';

function maskSecret(str = '') {
  if (str.length <= 8) return '****';
  return `${str.slice(0, 4)}****${str.slice(-4)}`;
}

function musicControlsKeyboard(chatId, supportsPause = true) {
  const rows = [];
  if (supportsPause) {
    rows.push([
      Markup.button.callback('⏸ Pause', `music:pause:${chatId}`),
      Markup.button.callback('▶️ Resume', `music:resume:${chatId}`),
    ]);
  }
  rows.push([
    Markup.button.callback('⏭ Skip', `music:skip:${chatId}`),
    Markup.button.callback('📜 Queue', `music:queue:${chatId}`),
    Markup.button.callback('⏹ Stop', `music:stop:${chatId}`),
  ]);
  return Markup.inlineKeyboard(rows);
}

async function resolveMusicTargetChatId(ctx) {
  const chatType = ctx.chat?.type;
  if (chatType === 'group' || chatType === 'supergroup') {
    return ctx.chat.id;
  }
  // If run from private DM, target the first active group that has RTMP configured
  const groups = await SettingService.getActiveGroups();
  const configured = groups.find((g) => g.rtmp_url && g.rtmp_key);
  if (configured) return configured.chat_id;
  if (groups.length > 0 && process.env.DEFAULT_RTMP_URL && process.env.DEFAULT_RTMP_KEY) {
    return groups[0].chat_id;
  }
  return ctx.chat.id;
}

function buildQueueMessage(status) {
  if (!status.isPlaying && !status.isPreparing && status.queue.length === 0) {
    return '📭 Music queue is empty. Use /play <youtube_url> to start streaming in Video Chat.';
  }

  const lines = ['🎶 *Video Chat Music Queue*', ''];
  if (status.isPlaying && status.current) {
    lines.push(
      `▶️ *Now Playing:* ${status.current.title}`,
      `   ${status.current.performer} · \`${formatDuration(status.elapsedSeconds)} / ${formatDuration(
        status.current.duration
      )}\` · by ${status.current.requestedBy}`,
      ''
    );
  } else if (status.isPreparing) {
    lines.push('⏳ *Preparing next track...*', '');
  }

  if (status.queue.length === 0) {
    lines.push('Up next: _(empty)_');
  } else {
    lines.push(`*Up Next (${status.queue.length}):*`);
    status.queue.slice(0, 15).forEach((t, idx) => {
      lines.push(`${idx + 1}. *${t.title}* (\`${formatDuration(t.duration)}\`) — ${t.requestedBy}`);
    });
    if (status.queue.length > 15) {
      lines.push(`...and ${status.queue.length - 15} more track(s).`);
    }
  }

  return lines.join('\n');
}

function getSenderName(from) {
  if (!from) return 'Unknown';
  const full = [from.first_name, from.last_name].filter(Boolean).join(' ');
  return full || from.username || `User ${from.id}`;
}

function getCommandArgs(ctx) {
  const text = ctx.message?.text || ctx.message?.caption || '';
  const parts = text.trim().split(/\s+/);
  return parts.slice(1).join(' ').trim();
}

async function handleGifConversion(ctx, videoObj, argsText = '') {
  if (!videoObj || !videoObj.file_id) {
    return ctx.reply(
      '🎞️ Please reply to a video with /gif (optional: /gif [start_sec] [duration_sec]), or send a video with caption /gif.'
    );
  }

  // Telegram Bot API getFile download limit is 20 MB
  if (videoObj.file_size && videoObj.file_size > 20 * 1024 * 1024) {
    return ctx.reply('❌ Video is larger than 20 MB (Telegram Bot API download limit). Please send a smaller clip.');
  }

  const parts = argsText.trim().split(/\s+/).filter(Boolean);
  const startSeconds = parts[0] ? Math.max(0, Number(parts[0]) || 0) : 0;
  const durationSeconds = parts[1] ? Math.min(Math.max(1, Number(parts[1]) || 10), 10) : 10;

  const statusMsg = await ctx.reply(
    `⏳ Converting video to GIF (start: ${startSeconds}s, max: ${durationSeconds}s)...`
  );

  let result = null;
  try {
    const fileLink = await ctx.telegram.getFileLink(videoObj.file_id);
    result = await MediaService.convertVideoUrlToGif({
      fileUrl: fileLink.href,
      telegramUserId: ctx.from.id,
      chatId: ctx.chat.id,
      startSeconds,
      durationSeconds,
    });

    await ctx.replyWithAnimation(
      {
        source: fs.createReadStream(result.filePath),
        filename: 'converted_10s.gif',
      },
      {
        caption: `✅ GIF ready (${result.duration}s from ${result.startSeconds}s)`,
        reply_parameters: { message_id: ctx.message.message_id },
      }
    );

    await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id).catch(() => {});
  } catch (error) {
    await ctx.telegram
      .editMessageText(
        ctx.chat.id,
        statusMsg.message_id,
        undefined,
        `❌ Failed to convert GIF: ${error.message}`
      )
      .catch(() => ctx.reply(`❌ Failed to convert GIF: ${error.message}`));
  } finally {
    if (result?.cleanup) await result.cleanup();
  }
}

export function registerBotHandlers(bot) {
  // 1. Handle bot being added to or removed from a group
  bot.on('my_chat_member', async (ctx) => {
    try {
      const update = ctx.myChatMember;
      const chat = update.chat;
      const newStatus = update.new_chat_member?.status;
      const oldStatus = update.old_chat_member?.status;

      if (chat.type === 'group' || chat.type === 'supergroup') {
        const joined =
          ['member', 'administrator'].includes(newStatus) &&
          ['left', 'kicked'].includes(oldStatus);

        if (joined) {
          await SettingService.registerGroup({
            chatId: chat.id,
            title: chat.title || `Group ${chat.id}`,
            chatType: chat.type,
            addedBy: update.from?.id || null,
          });
          invalidateMembershipCache();

          await ctx.telegram
            .sendMessage(
              chat.id,
              `👋 Hello *${chat.title || 'Group'}*!\n\n` +
                `I have registered this group as an authorized group.\n` +
                `• Members of this group can now access all bot features (YouTube Music, 10s GIF, HRIS Attendance, Chat Relay, & AI Q&A).\n` +
                `• Toggle AI auto-reply anytime with /ai on or /ai off.\n` +
                `• Type /help to see all commands.`,
              { parse_mode: 'Markdown' }
            )
            .catch(() => {});
        }
      }
    } catch (error) {
      console.error('[Bot] my_chat_member handler error:', error.message);
    }
  });

  // 2. /start and /help
  const sendHelp = async (ctx) => {
    const aiActive = await SettingService.isAiEnabled(ctx.chat?.id);
    const helpText = [
      `🤖 *Bot Telegram — All-in-One Assistant*`,
      `AI Mode: ${aiActive ? '🟢 ON' : '🔴 OFF'}`,
      `Tip: Ketik /menu untuk membuka tombol menu interaktif!`,
      ``,
      `🎵 *Video Chat Music (Discord-style)*`,
      `• /play <youtube_url> — Auto-join & play YouTube in Group Video Chat`,
      `• /pause | /resume — Pause or resume playback`,
      `• /queue — Show current song & upcoming queue`,
      `• /skip — Skip to the next song in queue`,
      `• /stop — Stop & leave Video Chat`,
      `• /nowplaying — Show currently playing track & elapsed time`,
      ``,
      `🎞️ *Video to GIF (Max 10s)*`,
      `• Reply to a video with /gif [start_sec] [duration<=10]`,
      `• Or send a video with caption /gif`,
      ``,
      `💬 *Chat Reply & Forwarding*`,
      `• /reply <chat_id> <message> — Send a message to a chat/user`,
      `• /forward <target_chat_id> — Reply to a message to forward it`,
      `• /id — Show current Chat ID & User ID`,
      ``,
      `🧠 *AI Bot (Groq)*`,
      `• /ai — Open AI ON/OFF switch panel`,
      `• /ai on | /ai off | /ai status — Toggle AI mode`,
      `• /ask <question> — Ask AI directly`,
      `• In groups: ask any question (e.g. ending with ?) and AI will auto-reply when ON`,
      ``,
      `🏢 *HRIS Employee Attendance*`,
      `• /register Full Name | Dept | Position — Register employee profile`,
      `• /checkin [note] — Clock in for today`,
      `• /checkout [note] — Clock out & compute work hours`,
      `• /leave <sick|permit|annual> <reason> — Submit leave/permit`,
      `• /attendance — View your attendance history`,
      `• /recap [YYYY-MM-DD] — Daily team attendance recap`,
      ``,
      `🔐 *Group Access Control*`,
      `• /setgroup — Register current group as allowed group (owner/admin)`,
      `• /groups — List authorized groups`,
    ].join('\n');

    await ctx.reply(helpText, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('📋 Open Interactive Menu', 'menu:main')]]),
    });
  };

  bot.start(sendHelp);
  bot.help(sendHelp);

  // Interactive Menu & Callback Flows (/menu)
  registerMenuHandlers(bot);

  // 3. /id — inspect chat and user IDs
  bot.command('id', async (ctx) => {
    const repliedId = ctx.message?.reply_to_message?.message_id;
    const lines = [
      `🆔 *Telegram Identifiers*`,
      `• Your User ID: \`${ctx.from.id}\``,
      `• Current Chat ID: \`${ctx.chat.id}\``,
      `• Chat Type: \`${ctx.chat.type}\``,
    ];
    if (repliedId) {
      lines.push(`• Replied Message ID: \`${repliedId}\``);
    }
    await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
  });

  // 4. /setgroup & /groups — Group Access Control
  bot.command(['setgroup', 'registergroup'], async (ctx) => {
    const chatType = ctx.chat?.type;
    if (chatType !== 'group' && chatType !== 'supergroup') {
      return ctx.reply('⚠️ Please run /setgroup inside the Telegram group you want to authorize.');
    }

    // Check if user is bot owner or group administrator
    let authorized = isBotOwner(ctx.from.id);
    if (!authorized) {
      try {
        const member = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
        authorized = ['creator', 'administrator'].includes(member.status);
      } catch {
        authorized = false;
      }
    }

    if (!authorized) {
      return ctx.reply('🔒 Only the bot owner or group administrators can register this group.');
    }

    const group = await SettingService.registerGroup({
      chatId: ctx.chat.id,
      title: ctx.chat.title || `Group ${ctx.chat.id}`,
      chatType,
      addedBy: ctx.from.id,
    });
    invalidateMembershipCache();

    await ctx.reply(
      `✅ Group *${group.title}* (\`${group.chat_id}\`) is now registered as an authorized group!\n` +
        `Only members of registered groups can use this bot.`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.command('groups', async (ctx) => {
    const groups = await SettingService.getAllGroups();
    if (groups.length === 0) {
      return ctx.reply('ℹ️ No groups registered yet. Add me to a group and run /setgroup.');
    }
    const lines = ['🔐 *Registered Allowed Groups:*', ''];
    for (const g of groups) {
      lines.push(
        `• *${g.title}* (\`${g.chat_id}\`) — Active: ${g.is_active ? '✅' : '❌'} | AI: ${
          g.ai_enabled ? '🟢 ON' : '🔴 OFF'
        }`
      );
    }
    await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
  });

  // 5. /ai — Switch to activate/deactivate AI-ish BOT
  bot.command('ai', async (ctx) => {
    const arg = getCommandArgs(ctx).toLowerCase();
    const isGroup = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
    const targetChatId = isGroup ? ctx.chat.id : null;
    const actor = getSenderName(ctx.from);

    if (arg === 'on' || arg === 'enable' || arg === '1') {
      await SettingService.setAiEnabled(true, actor, targetChatId);
      return ctx.reply(
        `🟢 *AI Bot Activated!*${isGroup ? ' (for this group)' : ' (globally)'}\n` +
          `Ask any question or use /ask <question>.`,
        { parse_mode: 'Markdown' }
      );
    }

    if (arg === 'off' || arg === 'disable' || arg === '0') {
      await SettingService.setAiEnabled(false, actor, targetChatId);
      return ctx.reply(
        `🔴 *AI Bot Deactivated.*${isGroup ? ' (for this group)' : ' (globally)'}\n` +
          `Use /ai on whenever you want to re-enable AI responses.`,
        { parse_mode: 'Markdown' }
      );
    }

    const currentStatus = await SettingService.isAiEnabled(targetChatId);
    if (arg === 'status') {
      return ctx.reply(`🧠 AI Bot Status: ${currentStatus ? '🟢 ON (Active)' : '🔴 OFF (Inactive)'}`);
    }

    // Show interactive ON/OFF switch buttons
    return ctx.reply(
      `🧠 *AI Bot Control Switch*\nCurrent Status: ${currentStatus ? '🟢 ON' : '🔴 OFF'}\n\nChoose an action:`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([
          [
            Markup.button.callback('🟢 Activate AI (ON)', 'ai_switch:on'),
            Markup.button.callback('🔴 Deactivate AI (OFF)', 'ai_switch:off'),
          ],
        ]),
      }
    );
  });

  bot.action(/^ai_switch:(on|off)$/, async (ctx) => {
    const mode = ctx.match[1] === 'on';
    const isGroup = ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup';
    const targetChatId = isGroup ? ctx.chat.id : null;
    const actor = getSenderName(ctx.from);

    await SettingService.setAiEnabled(mode, actor, targetChatId);
    await ctx.answerCbQuery(`AI Bot is now ${mode ? 'ON' : 'OFF'}`);
    await ctx
      .editMessageText(
        `🧠 *AI Bot Control Switch*\nCurrent Status: ${mode ? '🟢 ON (Active)' : '🔴 OFF (Inactive)'}\nUpdated by: ${actor}`,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([
            [
              Markup.button.callback('🟢 Activate AI (ON)', 'ai_switch:on'),
              Markup.button.callback('🔴 Deactivate AI (OFF)', 'ai_switch:off'),
            ],
          ]),
        }
      )
      .catch(() => {});
  });

  // 6. /ask — Direct Groq AI Question
  bot.command('ask', async (ctx) => {
    const question = getCommandArgs(ctx);
    if (!question) {
      return ctx.reply('❓ Usage: /ask <your question>');
    }

    const aiEnabled = await SettingService.isAiEnabled(ctx.chat.id);
    if (!aiEnabled) {
      return ctx.reply('🔴 AI Bot is currently OFF. Run /ai on to activate it.');
    }

    await ctx.sendChatAction('typing');
    try {
      const answer = await AiService.askGroq({
        prompt: question,
        chatId: ctx.chat.id,
        senderName: getSenderName(ctx.from),
      });

      const sent = await ctx.reply(answer, {
        reply_parameters: { message_id: ctx.message.message_id },
      });

      await ChatService.logMessage({
        direction: 'outgoing',
        chatId: ctx.chat.id,
        chatTitle: ctx.chat.title || getSenderName(ctx.from),
        messageId: sent.message_id,
        senderName: 'AI Bot',
        replyToMessageId: ctx.message.message_id,
        messageText: answer,
        isAiReply: true,
      });
    } catch (error) {
      await ctx.reply(`❌ AI Error: ${error.message}`);
    }
  });

  // 7. /setstream, /play, /queue, /skip, /stop, /nowplaying — Discord-style Video Chat RTMP Streaming
  bot.command('setstream', async (ctx) => {
    const chatType = ctx.chat?.type;
    if (chatType !== 'group' && chatType !== 'supergroup') {
      return ctx.reply(
        '⚠️ Please run `/setstream <rtmp_url> <stream_key>` inside the Telegram group, or configure it in the Web Admin Panel (`/setting`).',
        { parse_mode: 'Markdown' }
      );
    }

    // Delete the command message immediately so the secret RTMP Stream Key isn't left in chat
    await ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});

    let authorized = isBotOwner(ctx.from.id);
    if (!authorized) {
      try {
        const member = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
        authorized = ['creator', 'administrator'].includes(member.status);
      } catch {
        authorized = false;
      }
    }

    if (!authorized) {
      return ctx.reply('🔒 Only the bot owner or group administrators can configure the RTMP stream key.');
    }

    const args = getCommandArgs(ctx).split(/\s+/).filter(Boolean);
    if (args.length < 2) {
      return ctx.reply(
        '📡 *Setup Group Video Chat Streaming (RTMP)*\n\n' +
          '1. In this group, tap Group Name → Video Chat → **Stream With...**\n' +
          '2. Copy the **Server URL** and **Stream Key**\n' +
          '3. Run:\n`/setstream <server_url> <stream_key>`\n\n' +
          '_(Your message will be auto-deleted to protect your Stream Key.)_',
        { parse_mode: 'Markdown' }
      );
    }

    try {
      const [rtmpUrl, rtmpKey] = args;
      const saved = await SettingService.setGroupStreamConfig({
        chatId: ctx.chat.id,
        title: ctx.chat.title || `Group ${ctx.chat.id}`,
        chatType,
        rtmpUrl,
        rtmpKey,
        addedBy: ctx.from.id,
      });

      return ctx.reply(
        `✅ *Video Chat RTMP Stream Saved for ${saved.title}*\n` +
          `• Server: \`${saved.rtmp_url}\`\n` +
          `• Key: \`${maskSecret(saved.rtmp_key)}\`\n\n` +
          `Start the group Video Chat via *"Stream With..."*, then run \`/play <youtube_url>\`!`,
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      return ctx.reply(`❌ Failed to save RTMP config: ${error.message}`);
    }
  });

  bot.command(['play', 'music'], async (ctx) => {
    const url = getCommandArgs(ctx);
    if (!url) {
      return ctx.reply(
        '🎵 Usage: `/play <youtube_url>`\nExample: `/play https://youtu.be/dQw4w9WgXcQ`\n\nStreams live into your Group Video Chat (just like Discord)!',
        { parse_mode: 'Markdown' }
      );
    }

    const targetChatId = await resolveMusicTargetChatId(ctx);
    const statusMsg = await ctx.reply('🔎 Fetching YouTube track info...');

    try {
      const notifyFn = async (text, opts = {}) => {
        const extra = { parse_mode: 'Markdown' };
        if (opts.showControls) {
          Object.assign(extra, musicControlsKeyboard(targetChatId, opts.supportsPause !== false));
        }
        await ctx.telegram.sendMessage(targetChatId, text, extra);
      };

      const result = await MusicService.enqueueAndPlay({
        chatId: targetChatId,
        url,
        requestedBy: getSenderName(ctx.from),
        requestedById: ctx.from.id,
        notifyFn,
      });

      if (result.queued) {
        await ctx.telegram
          .editMessageText(
            ctx.chat.id,
            statusMsg.message_id,
            undefined,
            `➕ *Added to Video Chat Queue (#${result.position})*\n` +
              `• Track: *${result.track.title}*\n` +
              `• Artist: ${result.track.performer}\n` +
              `• Duration: \`${formatDuration(result.track.duration)}\``,
            {
              parse_mode: 'Markdown',
              ...musicControlsKeyboard(targetChatId),
            }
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
            )}\`) to stream in Video Chat...`,
            { parse_mode: 'Markdown' }
          )
          .catch(() => {});
      }
    } catch (error) {
      if (error.code === 'VOICE_NOT_CONFIGURED' || error.code === 'RTMP_NOT_CONFIGURED') {
        const guide =
          `🎙️ *Voice Chat Assistant Belum Login*\n\n` +
          `Supaya bot bisa langsung masuk ke **Video Chat biasa** (seperti Discord):\n` +
          `1. Ambil \`API_ID\` & \`API_HASH\` gratis di https://my.telegram.org\n` +
          `2. Jalankan sekali di terminal server:\n` +
          `   \`npm.cmd run voice:login\`\n` +
          `3. Restart server (\`node app.js\`), pastikan akun assistant sudah join grup ini, lalu jalankan \`/play <link_yt>\`!`;

        await ctx.telegram
          .editMessageText(ctx.chat.id, statusMsg.message_id, undefined, guide, {
            parse_mode: 'Markdown',
          })
          .catch(() => ctx.reply(guide, { parse_mode: 'Markdown' }));
        return;
      }

      await ctx.telegram
        .editMessageText(
          ctx.chat.id,
          statusMsg.message_id,
          undefined,
          `❌ Failed to play YouTube track: ${error.message}`
        )
        .catch(() => ctx.reply(`❌ Failed to play YouTube track: ${error.message}`));
    }
  });

  bot.command('pause', async (ctx) => {
    const targetChatId = await resolveMusicTargetChatId(ctx);
    try {
      const res = await MusicService.pause(targetChatId);
      if (!res.ok) return ctx.reply(`ℹ️ ${res.message}`);
      return ctx.reply(`⏸ Paused *${res.title}*.`, { parse_mode: 'Markdown' });
    } catch (err) {
      return ctx.reply(`❌ Pause failed: ${err.message}`);
    }
  });

  bot.command('resume', async (ctx) => {
    const targetChatId = await resolveMusicTargetChatId(ctx);
    try {
      const res = await MusicService.resume(targetChatId);
      if (!res.ok) return ctx.reply(`ℹ️ ${res.message}`);
      return ctx.reply(`▶️ Resumed *${res.title}*.`, { parse_mode: 'Markdown' });
    } catch (err) {
      return ctx.reply(`❌ Resume failed: ${err.message}`);
    }
  });

  bot.command(['queue', 'q'], async (ctx) => {
    const targetChatId = await resolveMusicTargetChatId(ctx);
    const status = MusicService.getQueueStatus(targetChatId);
    const msg = buildQueueMessage(status);
    const extra = { parse_mode: 'Markdown' };
    if (status.isPlaying || status.queue.length > 0) {
      Object.assign(extra, musicControlsKeyboard(targetChatId));
    }
    return ctx.reply(msg, extra);
  });

  bot.command(['nowplaying', 'np'], async (ctx) => {
    const targetChatId = await resolveMusicTargetChatId(ctx);
    const status = MusicService.getQueueStatus(targetChatId);
    if (!status.isPlaying || !status.current) {
      return ctx.reply('🔇 Nothing is currently playing in Video Chat.');
    }
    const c = status.current;
    return ctx.reply(
      `🎶 *Now Playing in Video Chat*\n` +
        `• Track: *${c.title}*\n` +
        `• Artist: ${c.performer}\n` +
        `• Progress: \`${formatDuration(status.elapsedSeconds)} / ${formatDuration(c.duration)}\`\n` +
        `• Requested by: ${c.requestedBy}\n` +
        `• Upcoming in queue: ${status.queue.length}`,
      { parse_mode: 'Markdown', ...musicControlsKeyboard(targetChatId) }
    );
  });

  bot.command(['skip', 'next'], async (ctx) => {
    const targetChatId = await resolveMusicTargetChatId(ctx);
    const res = await MusicService.skip(targetChatId);
    if (!res.skipped) {
      return ctx.reply(`ℹ️ ${res.message}`);
    }
    return ctx.reply(
      `⏭ Skipped *${res.skippedTitle}*.` +
        (res.remaining > 0 ? ` Playing next track (${res.remaining} left in queue)...` : ' Queue is now empty.'),
      { parse_mode: 'Markdown' }
    );
  });

  bot.command(['stop', 'leavevc'], async (ctx) => {
    const targetChatId = await resolveMusicTargetChatId(ctx);
    const res = await MusicService.stop(targetChatId);
    if (!res.stopped) {
      return ctx.reply(`ℹ️ ${res.message}`);
    }
    return ctx.reply(
      `⏹ Stopped Video Chat music` +
        (res.clearedCount > 0 ? ` and cleared ${res.clearedCount} queued track(s).` : '.')
    );
  });

  bot.action(/^music:(pause|resume|skip|queue|stop):(-?\d+)$/, async (ctx) => {
    const action = ctx.match[1];
    const targetChatId = Number(ctx.match[2]);

    if (action === 'pause') {
      try {
        const res = await MusicService.pause(targetChatId);
        await ctx.answerCbQuery(res.ok ? `Paused: ${res.title}` : res.message);
      } catch (err) {
        await ctx.answerCbQuery(err.message.slice(0, 150), { show_alert: true });
      }
      return;
    }

    if (action === 'resume') {
      try {
        const res = await MusicService.resume(targetChatId);
        await ctx.answerCbQuery(res.ok ? `Resumed: ${res.title}` : res.message);
      } catch (err) {
        await ctx.answerCbQuery(err.message.slice(0, 150), { show_alert: true });
      }
      return;
    }

    if (action === 'skip') {
      const res = await MusicService.skip(targetChatId);
      await ctx.answerCbQuery(res.skipped ? `Skipped: ${res.skippedTitle}` : res.message);
      if (res.skipped) {
        await ctx.reply(`⏭ *${getSenderName(ctx.from)}* skipped *${res.skippedTitle}*.`, {
          parse_mode: 'Markdown',
        });
      }
      return;
    }

    if (action === 'stop') {
      const res = await MusicService.stop(targetChatId);
      await ctx.answerCbQuery(res.stopped ? 'Stopped Video Chat stream' : res.message);
      if (res.stopped) {
        await ctx.reply(`⏹ *${getSenderName(ctx.from)}* stopped the Video Chat music.`, {
          parse_mode: 'Markdown',
        });
      }
      return;
    }

    if (action === 'queue') {
      const status = MusicService.getQueueStatus(targetChatId);
      await ctx.answerCbQuery('Showing music queue');
      await ctx.reply(buildQueueMessage(status), { parse_mode: 'Markdown' });
    }
  });

  // 8. /gif — Convert 10s video to GIF (reply to video)
  bot.command('gif', async (ctx) => {
    const replied = ctx.message?.reply_to_message;
    const videoObj =
      replied?.video ||
      replied?.video_note ||
      (replied?.document?.mime_type?.startsWith('video/') ? replied.document : null);

    await handleGifConversion(ctx, videoObj, getCommandArgs(ctx));
  });

  // Also support sending a video directly with caption starting with /gif
  bot.on('video', async (ctx, next) => {
    const caption = (ctx.message?.caption || '').trim();
    if (/^\/gif(@\w+)?\b/i.test(caption)) {
      const argsText = caption.replace(/^\/gif(@\w+)?\s*/i, '');
      return handleGifConversion(ctx, ctx.message.video, argsText);
    }
    return next();
  });

  // 9. /reply & /forward — Chat Reply & Chat Forwarding
  bot.command('reply', async (ctx) => {
    const args = getCommandArgs(ctx);
    const replied = ctx.message?.reply_to_message;

    // Mode A: Reply to a message inside the same chat: /reply <message>
    // Mode B: Send to another chat ID: /reply <chat_id> <message>
    const firstToken = args.split(/\s+/)[0];
    const isNumericChatId = /^-?\d+$/.test(firstToken);

    try {
      if (isNumericChatId) {
        const targetChatId = Number(firstToken);
        const text = args.slice(firstToken.length).trim();
        if (!text) {
          return ctx.reply('💬 Usage: /reply <chat_id> <message>');
        }
        await ChatService.sendReply({
          chatId: targetChatId,
          text,
          senderName: getSenderName(ctx.from),
        });
        return ctx.reply(`✅ Reply sent to chat \`${targetChatId}\`.`, { parse_mode: 'Markdown' });
      }

      if (replied && args) {
        await ChatService.sendReply({
          chatId: ctx.chat.id,
          text: args,
          replyToMessageId: replied.message_id,
          senderName: getSenderName(ctx.from),
        });
        return;
      }

      return ctx.reply(
        '💬 Usage:\n• /reply <chat_id> <message> — Send message to a specific user/group\n• Or reply to a message with /reply <message>'
      );
    } catch (error) {
      return ctx.reply(`❌ Reply failed: ${error.message}`);
    }
  });

  bot.command('forward', async (ctx) => {
    const replied = ctx.message?.reply_to_message;
    const args = getCommandArgs(ctx);
    const targetChatId = args.split(/\s+/)[0];

    if (!replied || !targetChatId || !/^-?\d+$/.test(targetChatId)) {
      return ctx.reply(
        '↪️ Usage: Reply to any message and send:\n/forward <target_chat_id>\n\nTip: Run /id in the destination chat to get its Chat ID.'
      );
    }

    try {
      await ChatService.forwardMessage({
        fromChatId: ctx.chat.id,
        toChatId: Number(targetChatId),
        messageId: replied.message_id,
        senderName: getSenderName(ctx.from),
      });
      return ctx.reply(`✅ Message forwarded to \`${targetChatId}\`.`, { parse_mode: 'Markdown' });
    } catch (error) {
      return ctx.reply(`❌ Forward failed: ${error.message}`);
    }
  });

  // 10. HRIS Employee Attendance Commands
  bot.command('register', async (ctx) => {
    const raw = getCommandArgs(ctx);
    if (!raw) {
      return ctx.reply(
        '🏢 Usage: /register Full Name | Department | Position\nExample: /register Budi Santoso | Engineering | Backend Developer'
      );
    }

    const parts = raw.split('|').map((p) => p.trim());
    const fullName = parts[0];
    const department = parts[1] || 'General';
    const position = parts[2] || 'Staff';

    try {
      const emp = await HrisService.registerEmployee({
        telegramUserId: ctx.from.id,
        telegramUsername: ctx.from.username || null,
        fullName,
        department,
        position,
      });

      return ctx.reply(
        `✅ *Employee Profile Saved*\n` +
          `• Code: \`${emp.employee_code}\`\n` +
          `• Name: ${emp.full_name}\n` +
          `• Department: ${emp.department}\n` +
          `• Position: ${emp.position}\n\n` +
          `You can now use /checkin and /checkout daily!`,
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      return ctx.reply(`❌ Registration failed: ${error.message}`);
    }
  });

  bot.command(['checkin', 'absen', 'masuk'], async (ctx) => {
    try {
      const notes = getCommandArgs(ctx);
      const result = await HrisService.checkInTelegram(ctx.from, notes);

      if (result.alreadyCheckedIn) {
        return ctx.reply(
          `ℹ️ *${result.employee.full_name}*, you already checked in today at \`${result.attendance.check_in_time}\` (Status: *${result.attendance.status}*).`,
          { parse_mode: 'Markdown' }
        );
      }

      const badge = result.attendance.status === 'late' ? '🟡 LATE' : '🟢 PRESENT';
      return ctx.reply(
        `✅ *Check-In Recorded*\n` +
          `• Employee: ${result.employee.full_name} (${result.employee.employee_code})\n` +
          `• Dept: ${result.employee.department} — ${result.employee.position}\n` +
          `• Time: \`${result.attendance.check_in_time}\`\n` +
          `• Status: *${badge}*` +
          (result.attendance.notes ? `\n• Note: ${result.attendance.notes}` : ''),
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      return ctx.reply(`❌ Check-in failed: ${error.message}`);
    }
  });

  bot.command(['checkout', 'pulang'], async (ctx) => {
    try {
      const notes = getCommandArgs(ctx);
      const result = await HrisService.checkOutTelegram(ctx.from, notes);

      if (result.alreadyCheckedOut) {
        return ctx.reply(
          `ℹ️ *${result.employee.full_name}*, you already checked out today at \`${result.attendance.check_out_time}\` (${result.attendance.work_hours} hrs).`,
          { parse_mode: 'Markdown' }
        );
      }

      return ctx.reply(
        `👋 *Check-Out Recorded*\n` +
          `• Employee: ${result.employee.full_name}\n` +
          `• Check-In: \`${result.attendance.check_in_time}\`\n` +
          `• Check-Out: \`${result.attendance.check_out_time}\`\n` +
          `• Work Hours: *${result.attendance.work_hours} hrs*`,
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      return ctx.reply(`❌ Check-out failed: ${error.message}`);
    }
  });

  bot.command(['leave', 'izin'], async (ctx) => {
    const args = getCommandArgs(ctx);
    const parts = args.split(/\s+/);
    const leaveType = parts[0];
    const reason = parts.slice(1).join(' ');

    if (!leaveType) {
      return ctx.reply(
        '📝 Usage: /leave <sick|permit|annual> <reason>\nExample: /leave sick Fever and rest at home'
      );
    }

    try {
      const { employee, attendance } = await HrisService.submitLeaveTelegram(
        ctx.from,
        leaveType,
        reason
      );
      return ctx.reply(
        `📝 *Leave / Permission Recorded*\n` +
          `• Employee: ${employee.full_name}\n` +
          `• Date: \`${attendance.attendance_date}\`\n` +
          `• Status: *${attendance.status.toUpperCase()}*\n` +
          `• Reason: ${attendance.notes || '-'}`,
        { parse_mode: 'Markdown' }
      );
    } catch (error) {
      return ctx.reply(`❌ Leave submission failed: ${error.message}`);
    }
  });

  bot.command(['attendance', 'myattendance'], async (ctx) => {
    try {
      const { employee, records } = await HrisService.getEmployeeAttendanceHistory(ctx.from.id, 7);
      if (!employee) {
        return ctx.reply(
          'ℹ️ You have no HRIS record yet. Use /register Name | Dept | Position or /checkin.'
        );
      }

      const lines = [
        `📊 *Attendance History — ${employee.full_name}*`,
        `${employee.employee_code} | ${employee.department} (${employee.position})`,
        ``,
      ];

      if (records.length === 0) {
        lines.push('No attendance records yet.');
      } else {
        for (const r of records) {
          const inTime = r.check_in_time ? r.check_in_time.slice(11, 16) : '-';
          const outTime = r.check_out_time ? r.check_out_time.slice(11, 16) : '-';
          const hrs = r.work_hours !== null ? ` (${r.work_hours}h)` : '';
          lines.push(`• \`${r.attendance_date}\` | *${r.status.toUpperCase()}* | ${inTime} → ${outTime}${hrs}`);
        }
      }

      return ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    } catch (error) {
      return ctx.reply(`❌ Failed to fetch attendance: ${error.message}`);
    }
  });

  bot.command('recap', async (ctx) => {
    try {
      const argDate = getCommandArgs(ctx);
      const validDate = /^\d{4}-\d{2}-\d{2}$/.test(argDate) ? argDate : null;
      const { date, summary, records } = await HrisService.getDailyRecap(validDate);

      const lines = [
        `📋 *HRIS Daily Attendance Recap (${date})*`,
        `Total: ${summary.total_records || 0} | Present: ${summary.present_count || 0} | Late: ${
          summary.late_count || 0
        } | Leave: ${summary.leave_count || 0} | Checked Out: ${summary.checked_out_count || 0}`,
        ``,
      ];

      if (records.length === 0) {
        lines.push('No attendance recorded on this date.');
      } else {
        for (const r of records.slice(0, 30)) {
          const inTime = r.check_in_time ? r.check_in_time.slice(11, 16) : '-';
          const outTime = r.check_out_time ? r.check_out_time.slice(11, 16) : '-';
          lines.push(`• *${r.full_name}* (${r.department}) — ${r.status.toUpperCase()} [${inTime} - ${outTime}]`);
        }
      }

      return ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    } catch (error) {
      return ctx.reply(`❌ Failed to load recap: ${error.message}`);
    }
  });

  // 11. General Text Listener — Pending Menu Prompts + Chat logging + Group Auto-Reply AI
  bot.on('text', async (ctx) => {
    const text = ctx.message?.text || '';
    if (!text || text.startsWith('/')) return;

    // Intercept replies to interactive /menu prompts first (Play Music, Work Hours, Break Hours, Employee)
    const handledByMenu = await handlePendingMenuInput(ctx);
    if (handledByMenu) return;

    const senderName = getSenderName(ctx.from);
    const chatTitle = ctx.chat.title || senderName;

    // Log incoming message
    await ChatService.logMessage({
      direction: 'incoming',
      chatId: ctx.chat.id,
      chatTitle,
      messageId: ctx.message.message_id,
      senderId: ctx.from.id,
      senderName,
      messageText: text,
      isAiReply: false,
    }).catch((err) => console.error('[ChatLog] Error:', err.message));

    const isGroup = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
    const aiEnabled = await SettingService.isAiEnabled(ctx.chat.id);
    if (!aiEnabled) return;

    if (isGroup) {
      const autoReplyGroup = await SettingService.getBoolean('ai_auto_reply_group', true);
      if (!autoReplyGroup) return;

      const botUsername = ctx.botInfo?.username || '';
      const isReplyToBot = Boolean(
        ctx.message.reply_to_message?.from?.is_bot &&
          ctx.message.reply_to_message?.from?.id === ctx.botInfo?.id
      );

      if (!AiService.isQuestionMessage(text, botUsername, isReplyToBot)) {
        return;
      }
    }

    // Answer the question via Groq AI
    try {
      await ctx.sendChatAction('typing');
      const cleanedPrompt = ctx.botInfo?.username
        ? text.replace(new RegExp(`@${ctx.botInfo.username}`, 'gi'), '').trim() || text
        : text;

      const answer = await AiService.askGroq({
        prompt: cleanedPrompt,
        chatId: ctx.chat.id,
        senderName,
      });

      const sent = await ctx.reply(answer, {
        reply_parameters: { message_id: ctx.message.message_id },
      });

      await ChatService.logMessage({
        direction: 'outgoing',
        chatId: ctx.chat.id,
        chatTitle,
        messageId: sent.message_id,
        senderName: 'AI Bot',
        replyToMessageId: ctx.message.message_id,
        messageText: answer,
        isAiReply: true,
      }).catch(() => {});
    } catch (error) {
      console.error('[Bot AI Auto-Reply] Error:', error.message);
      if (!isGroup) {
        await ctx.reply(`❌ AI Error: ${error.message}`).catch(() => {});
      }
    }
  });
}
