import fs from 'fs/promises';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import ffmpegPath from 'ffmpeg-static';
import ytdlp from 'yt-dlp-exec';
import { SettingService } from '../setting/SettingService.js';
import { MediaRepository } from '../media/MediaRepository.js';
import { VoiceWorkerClient } from './VoiceWorkerClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TMP_ROOT = path.resolve(__dirname, '../../tmp');

const YOUTUBE_URL_REGEX =
  /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)[\w-]{6,}/i;

// Map<string(chatId), GroupPlayerState>
const groupPlayers = new Map();

function normalizeYouTubeUrl(rawUrl) {
  const trimmed = (rawUrl || '').trim();
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const videoId = parsed.searchParams.get('v');
    if (videoId && /(^|\.)youtube\.com$/i.test(parsed.hostname)) {
      return `https://www.youtube.com/watch?v=${videoId}`;
    }
  } catch {
    // Keep trimmed URL
  }
  return trimmed;
}

function formatYtDlpError(error) {
  const raw = error?.stderr || error?.message || 'Unknown YouTube error';
  const match = raw.match(/ERROR:\s*(.+)/i);
  return match ? match[1].trim() : raw.slice(0, 220);
}

export function formatDuration(seconds) {
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function buildRtmpEndpoint(rtmpUrl, rtmpKey) {
  const base = rtmpUrl.endsWith('/') ? rtmpUrl : `${rtmpUrl}/`;
  return `${base}${rtmpKey}`;
}

async function safeRemoveDir(dirPath) {
  if (!dirPath) return;
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

async function downloadThumbnail(thumbnailUrl, destPath) {
  if (!thumbnailUrl) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(thumbnailUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(destPath, buf);
    return destPath;
  } catch {
    return null;
  }
}

function getOrCreatePlayer(chatId) {
  const key = String(chatId);
  if (!groupPlayers.has(key)) {
    groupPlayers.set(key, {
      chatId: Number(chatId),
      mode: null, // 'assistant' | 'rtmp'
      isProcessing: false,
      isPaused: false,
      current: null,
      queue: [],
      ffmpegProcess: null,
      activeLogId: null,
      isSkipping: false,
      isStopping: false,
      notifyFn: null,
    });
  }
  return groupPlayers.get(key);
}

async function downloadTrackAudio(track, needThumb = false) {
  await fs.mkdir(TMP_ROOT, { recursive: true });
  const jobDir = path.join(TMP_ROOT, `stream_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  await fs.mkdir(jobDir, { recursive: true });

  const jsRuntimeArg = `node:${process.execPath}`;
  const outputTemplate = path.join(jobDir, 'audio.%(ext)s');
  const baseDownloadOpts = {
    extractAudio: true,
    audioFormat: 'mp3',
    audioQuality: '128K',
    noPlaylist: true,
    noWarnings: true,
    jsRuntimes: jsRuntimeArg,
    ffmpegLocation: ffmpegPath,
    output: outputTemplate,
  };

  try {
    try {
      await ytdlp(track.url, baseDownloadOpts);
    } catch (firstErr) {
      console.warn(
        '[MusicService] First yt-dlp download failed, retrying fallback client:',
        formatYtDlpError(firstErr)
      );
      await ytdlp(track.url, {
        ...baseDownloadOpts,
        extractorArgs: 'youtube:player_client=android_vr,tv,web',
      });
    }

    const files = await fs.readdir(jobDir);
    const audioFile = files.find(
      (f) => f.endsWith('.mp3') || f.endsWith('.m4a') || f.endsWith('.opus') || f.endsWith('.webm')
    );
    if (!audioFile) {
      throw new Error('Could not find downloaded audio file.');
    }

    const thumbPath = needThumb
      ? await downloadThumbnail(track.thumbnailUrl, path.join(jobDir, 'thumb.jpg'))
      : null;

    return {
      jobDir,
      audioPath: path.join(jobDir, audioFile),
      thumbPath,
    };
  } catch (err) {
    await safeRemoveDir(jobDir);
    throw err;
  }
}

export function buildFfmpegRtmpArgs({ audioPath, thumbPath, rtmpEndpoint }) {
  const args = ['-hide_banner', '-loglevel', 'error'];

  if (thumbPath) {
    args.push('-re', '-loop', '1', '-framerate', '30', '-i', thumbPath);
  } else {
    args.push('-re', '-f', 'lavfi', '-i', 'color=c=#111827:s=1280x720:r=30');
  }

  args.push('-re', '-i', audioPath);

  if (thumbPath) {
    args.push(
      '-vf',
      'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=#111827,format=yuv420p'
    );
  } else {
    args.push('-pix_fmt', 'yuv420p');
  }

  args.push(
    '-c:v',
    'libx264',
    '-profile:v',
    'baseline',
    '-level',
    '3.1',
    '-preset',
    'ultrafast',
    '-tune',
    'stillimage',
    '-threads',
    '2',
    '-r',
    '30',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-b:v',
    '1000k',
    '-maxrate',
    '1200k',
    '-bufsize',
    '2400k',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-shortest',
    '-flvflags',
    'no_duration_filesize',
    '-f',
    'flv',
    rtmpEndpoint
  );

  return args;
}

async function resolvePlaybackMode(chatId) {
  // Primary mode: MTProto Voice Chat Assistant (py-tgcalls) -> joins normal Video Chat like Discord
  if (VoiceWorkerClient.isConfigured()) {
    const health = await VoiceWorkerClient.refreshHealth();
    if (health.ready) {
      return { mode: 'assistant', health };
    }
  }

  // Fallback mode: RTMP "Stream With..."
  const rtmpConfig = await SettingService.getGroupStreamConfig(chatId);
  if (rtmpConfig) {
    return { mode: 'rtmp', rtmpConfig };
  }

  return null;
}

async function playNextInGroup(chatId) {
  const player = getOrCreatePlayer(chatId);

  if (player.isProcessing || player.ffmpegProcess || (player.mode === 'assistant' && player.current)) {
    return;
  }

  const nextTrack = player.queue.shift();
  if (!nextTrack) {
    const prevMode = player.mode;
    player.current = null;
    player.mode = null;
    player.isPaused = false;

    if (prevMode === 'assistant') {
      await VoiceWorkerClient.leave(chatId).catch(() => {});
    }

    if (player.notifyFn && !player.isStopping) {
      await player
        .notifyFn('🏁 Music queue finished. Left Video Chat.')
        .catch(() => {});
    }
    player.isStopping = false;
    return;
  }

  player.isProcessing = true;
  player.isSkipping = false;
  player.isStopping = false;
  player.isPaused = false;

  const resolved = await resolvePlaybackMode(chatId);
  if (!resolved) {
    player.isProcessing = false;
    player.current = null;
    player.queue = [];
    if (player.notifyFn) {
      await player
        .notifyFn('❌ Voice Chat Assistant is not connected yet. Run `npm.cmd run voice:login` on the server.')
        .catch(() => {});
    }
    return;
  }

  const logId = await MediaRepository.createLog({
    mediaType: 'rtmp_stream',
    telegramUserId: nextTrack.requestedById || 0,
    chatId: Number(chatId),
    sourceRef: `[${resolved.mode}] ${nextTrack.title} (${nextTrack.url})`,
    status: 'processing',
  });
  player.activeLogId = logId;

  let downloaded = null;
  try {
    downloaded = await downloadTrackAudio(nextTrack, resolved.mode === 'rtmp');

    if (player.isStopping) {
      await safeRemoveDir(downloaded.jobDir);
      await MediaRepository.updateStatus(logId, 'completed', 'Stopped before stream started');
      player.isProcessing = false;
      player.activeLogId = null;
      return;
    }

    // --- MODE A: MTProto Voice Chat Assistant (py-tgcalls, normal Video Chat like Discord) ---
    if (resolved.mode === 'assistant') {
      console.log(
        `[MusicService DEBUG] Sending to VoiceWorker: chat=${chatId} file=${downloaded.audioPath} title="${nextTrack.title}"`
      );
      await VoiceWorkerClient.play(chatId, downloaded.audioPath);
      console.log(`[MusicService DEBUG] VoiceWorker /play accepted for chat=${chatId}`);

      player.mode = 'assistant';
      player.current = {
        ...nextTrack,
        startedAt: Date.now(),
        jobDir: downloaded.jobDir,
      };
      player.isProcessing = false;

      if (player.notifyFn) {
        await player
          .notifyFn(
            `🎶 *Now Playing in Video Chat* (Voice Assistant)\n` +
              `• Track: *${nextTrack.title}*\n` +
              `• Artist: ${nextTrack.performer}\n` +
              `• Duration: \`${formatDuration(nextTrack.duration)}\`\n` +
              `• Requested by: ${nextTrack.requestedBy}\n` +
              `• Up next in queue: ${player.queue.length}`,
            { showControls: true, supportsPause: true }
          )
          .catch(() => {});
      }
      return;
    }

    // --- MODE B: RTMP Stream ("Stream With...") ---
    const rtmpEndpoint = buildRtmpEndpoint(resolved.rtmpConfig.rtmpUrl, resolved.rtmpConfig.rtmpKey);
    const ffmpegArgs = buildFfmpegRtmpArgs({
      audioPath: downloaded.audioPath,
      thumbPath: downloaded.thumbPath,
      rtmpEndpoint,
    });

    const proc = spawn(ffmpegPath, ffmpegArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    player.mode = 'rtmp';
    player.ffmpegProcess = proc;
    player.current = {
      ...nextTrack,
      startedAt: Date.now(),
      jobDir: downloaded.jobDir,
    };
    player.isProcessing = false;

    let stderrBuffer = '';
    proc.stderr.on('data', (chunk) => {
      stderrBuffer = (stderrBuffer + chunk.toString()).slice(-1500);
    });

    if (player.notifyFn) {
      await player
        .notifyFn(
          `🎶 *Now Playing in Video Chat* (RTMP Stream)\n` +
            `• Track: *${nextTrack.title}*\n` +
            `• Artist: ${nextTrack.performer}\n` +
            `• Duration: \`${formatDuration(nextTrack.duration)}\`\n` +
            `• Requested by: ${nextTrack.requestedBy}\n` +
            `• Up next in queue: ${player.queue.length}`,
          { showControls: true, supportsPause: false }
        )
        .catch(() => {});
    }

    proc.on('close', async (code) => {
      const wasSkipping = player.isSkipping;
      const wasStopping = player.isStopping;
      const jobDir = player.current?.jobDir || downloaded?.jobDir;

      player.ffmpegProcess = null;
      player.current = null;
      player.activeLogId = null;
      player.isSkipping = false;

      await safeRemoveDir(jobDir);

      if (wasStopping) {
        await MediaRepository.updateStatus(logId, 'completed', 'Stopped by user');
        player.isStopping = false;
        return;
      }

      if (wasSkipping || code === 0) {
        await MediaRepository.updateStatus(
          logId,
          'completed',
          wasSkipping ? 'Skipped by user' : null
        );
        playNextInGroup(chatId);
        return;
      }

      const errSummary = (stderrBuffer || `FFmpeg exited with code ${code}`).trim();
      console.error(`[MusicService] RTMP stream error in chat ${chatId}:`, errSummary);
      await MediaRepository.updateStatus(logId, 'failed', errSummary.slice(0, 500));

      if (player.notifyFn) {
        await player
          .notifyFn(`❌ *Video Chat Stream Error:* ${errSummary.slice(0, 220)}`)
          .catch(() => {});
      }
      player.queue = [];
    });

    proc.on('error', async (err) => {
      console.error('[MusicService] FFmpeg spawn error:', err.message);
      player.ffmpegProcess = null;
      player.current = null;
      player.isProcessing = false;
      await safeRemoveDir(downloaded?.jobDir);
      await MediaRepository.updateStatus(logId, 'failed', err.message);
    });
  } catch (error) {
    const cleanErr = formatYtDlpError(error);
    console.error('[MusicService] Track play error:', error.message);
    await safeRemoveDir(downloaded?.jobDir);
    await MediaRepository.updateStatus(logId, 'failed', cleanErr.slice(0, 500));
    player.isProcessing = false;
    player.current = null;
    player.activeLogId = null;

    if (player.notifyFn) {
      await player
        .notifyFn(`❌ Failed to play *${nextTrack.title}*: ${cleanErr}`)
        .catch(() => {});
    }

    if (player.queue.length > 0 && !player.isStopping) {
      playNextInGroup(chatId);
    }
  }
}

export const MusicService = {
  isValidYouTubeUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return YOUTUBE_URL_REGEX.test(url.trim());
  },

  async fetchTrackInfo(rawUrl) {
    const cleanUrl = normalizeYouTubeUrl(rawUrl);
    if (!this.isValidYouTubeUrl(cleanUrl)) {
      throw new Error('Please provide a valid YouTube link (youtube.com or youtu.be).');
    }

    const info = await ytdlp(cleanUrl, {
      dumpSingleJson: true,
      noPlaylist: true,
      noWarnings: true,
      skipDownload: true,
      jsRuntimes: `node:${process.execPath}`,
    });

    if (info?.is_live) {
      throw new Error('YouTube live broadcasts cannot be pre-downloaded. Please send a regular video link.');
    }

    const duration = Number(info?.duration || 0);
    const maxDuration = Number(process.env.MAX_TRACK_DURATION_SECONDS || 0);
    if (maxDuration > 0 && duration > maxDuration) {
      throw new Error(
        `Video is longer than ${Math.round(maxDuration / 60)} minutes. Please pick a shorter track.`
      );
    }

    return {
      url: cleanUrl,
      title: (info?.title || 'YouTube Track').slice(0, 120),
      performer: (info?.uploader || info?.channel || 'YouTube').slice(0, 80),
      duration: Math.round(duration),
      thumbnailUrl: info?.thumbnail || null,
    };
  },

  async enqueueAndPlay({ chatId, url, requestedBy, requestedById, notifyFn }) {
    const resolved = await resolvePlaybackMode(chatId);
    if (!resolved) {
      const setupErr = new Error('VOICE_NOT_CONFIGURED');
      setupErr.code = 'VOICE_NOT_CONFIGURED';
      throw setupErr;
    }

    const trackInfo = await this.fetchTrackInfo(url);
    const track = {
      ...trackInfo,
      requestedBy: requestedBy || 'Member',
      requestedById: requestedById || 0,
    };

    const player = getOrCreatePlayer(chatId);
    if (notifyFn) {
      player.notifyFn = notifyFn;
    }

    const alreadyActive = Boolean(player.current || player.isProcessing || player.ffmpegProcess);
    player.queue.push(track);

    if (alreadyActive) {
      return {
        queued: true,
        position: player.queue.length,
        track,
        mode: resolved.mode,
      };
    }

    playNextInGroup(chatId);
    return {
      queued: false,
      position: 0,
      track,
      mode: resolved.mode,
    };
  },

  async handleAssistantStreamEnded(chatId, reason = 'stream_end') {
    console.log(`[MusicService DEBUG] handleAssistantStreamEnded chat=${chatId} reason=${reason}`);
    const player = groupPlayers.get(String(chatId));
    if (!player || player.mode !== 'assistant') {
      console.log(`[MusicService DEBUG] Ignored stream_ended (no active assistant player for chat=${chatId})`);
      return;
    }

    const jobDir = player.current?.jobDir;
    const logId = player.activeLogId;
    const finishedTitle = player.current?.title || 'track';

    player.current = null;
    player.activeLogId = null;
    player.isPaused = false;

    if (logId) {
      await MediaRepository.updateStatus(logId, 'completed', reason !== 'stream_end' ? reason : null).catch(
        () => {}
      );
    }
    await safeRemoveDir(jobDir);

    // If the assistant was kicked/dropped from the Video Chat (e.g. same account joined elsewhere), inform chat!
    if (reason.startsWith('chat_update:')) {
      player.queue = [];
      player.mode = null;
      if (player.notifyFn) {
        await player
          .notifyFn(
            `⚠️ *Playback terputus* untuk *${finishedTitle}* (\`${reason}\`).\n` +
              `Tips: Jika akun assistant sama dengan akun yang dipakai join Video Chat di Telegram Desktop/HP, Telegram memutus sesi call sebelumnya.`
          )
          .catch(() => {});
      }
      return;
    }

    if (!player.isStopping) {
      await playNextInGroup(chatId);
    }
  },

  async pause(chatId) {
    const player = groupPlayers.get(String(chatId));
    if (!player || !player.current) {
      return { ok: false, message: 'Nothing is currently playing.' };
    }
    if (player.mode !== 'assistant') {
      return { ok: false, message: 'Pause is only supported in Voice Chat Assistant mode.' };
    }
    await VoiceWorkerClient.pause(chatId);
    player.isPaused = true;
    return { ok: true, title: player.current.title };
  },

  async resume(chatId) {
    const player = groupPlayers.get(String(chatId));
    if (!player || !player.current) {
      return { ok: false, message: 'Nothing is currently playing.' };
    }
    if (player.mode !== 'assistant') {
      return { ok: false, message: 'Resume is only supported in Voice Chat Assistant mode.' };
    }
    await VoiceWorkerClient.resume(chatId);
    player.isPaused = false;
    return { ok: true, title: player.current.title };
  },

  async skip(chatId) {
    const player = groupPlayers.get(String(chatId));
    if (!player || (!player.current && !player.ffmpegProcess)) {
      return { skipped: false, message: 'Nothing is currently playing in Video Chat.' };
    }

    const skippedTitle = player.current?.title || 'Current track';
    const remaining = player.queue.length;
    player.isSkipping = true;

    if (player.mode === 'assistant') {
      const jobDir = player.current?.jobDir;
      const logId = player.activeLogId;
      player.current = null;
      player.activeLogId = null;
      player.isPaused = false;
      if (logId) await MediaRepository.updateStatus(logId, 'completed', 'Skipped by user').catch(() => {});
      await safeRemoveDir(jobDir);

      if (remaining > 0) {
        playNextInGroup(chatId);
      } else {
        player.mode = null;
        await VoiceWorkerClient.leave(chatId).catch(() => {});
      }
      return { skipped: true, skippedTitle, remaining };
    }

    if (player.ffmpegProcess) {
      player.ffmpegProcess.kill('SIGTERM');
    }

    return { skipped: true, skippedTitle, remaining };
  },

  async stop(chatId) {
    const player = groupPlayers.get(String(chatId));
    if (
      !player ||
      (!player.current && !player.ffmpegProcess && player.queue.length === 0 && !player.isProcessing)
    ) {
      return { stopped: false, message: 'No active music stream in this group.' };
    }

    const clearedCount = player.queue.length;
    const prevMode = player.mode;
    const jobDir = player.current?.jobDir;
    const logId = player.activeLogId;

    player.queue = [];
    player.isStopping = true;
    player.isPaused = false;

    if (prevMode === 'assistant') {
      player.current = null;
      player.mode = null;
      player.activeLogId = null;
      await VoiceWorkerClient.leave(chatId).catch(() => {});
      if (logId) await MediaRepository.updateStatus(logId, 'completed', 'Stopped by user').catch(() => {});
      await safeRemoveDir(jobDir);
      player.isStopping = false;
      return { stopped: true, clearedCount };
    }

    if (player.ffmpegProcess) {
      player.ffmpegProcess.kill('SIGTERM');
    }

    return { stopped: true, clearedCount };
  },

  getQueueStatus(chatId) {
    const player = groupPlayers.get(String(chatId));
    if (!player || (!player.current && !player.isProcessing && player.queue.length === 0)) {
      return {
        isPlaying: false,
        isPreparing: false,
        isPaused: false,
        mode: null,
        current: null,
        elapsedSeconds: 0,
        queue: [],
      };
    }

    const elapsedSeconds = player.current?.startedAt
      ? Math.floor((Date.now() - player.current.startedAt) / 1000)
      : 0;

    return {
      isPlaying: Boolean(player.current),
      isPreparing: Boolean(player.isProcessing && !player.current),
      isPaused: Boolean(player.isPaused),
      mode: player.mode,
      current: player.current,
      elapsedSeconds,
      queue: [...player.queue],
    };
  },

  getActiveStreams() {
    const list = [];
    for (const player of groupPlayers.values()) {
      if (player.current || player.isProcessing) {
        list.push({
          chatId: player.chatId,
          mode: player.mode || 'preparing',
          title: player.current?.title || 'Preparing track...',
          performer: player.current?.performer || '-',
          requestedBy: player.current?.requestedBy || '-',
          queueLength: player.queue.length,
        });
      }
    }
    return list;
  },

  stopAll() {
    for (const player of groupPlayers.values()) {
      player.queue = [];
      player.isStopping = true;
      if (player.ffmpegProcess) {
        try {
          player.ffmpegProcess.kill('SIGTERM');
        } catch {
          // Ignore
        }
      }
      if (player.current?.jobDir) {
        safeRemoveDir(player.current.jobDir);
      }
    }
    groupPlayers.clear();
    VoiceWorkerClient.stop();
  },
};
