import fs from 'fs/promises';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import ffmpegPath from 'ffmpeg-static';
import ytdlp from 'yt-dlp-exec';
import { MediaRepository } from './MediaRepository.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TMP_ROOT = path.resolve(__dirname, '../../tmp');

const YOUTUBE_URL_REGEX =
  /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com\/(watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)[\w-]{6,}/i;

async function ensureTmpDir() {
  await fs.mkdir(TMP_ROOT, { recursive: true });
}

async function safeRemoveDir(dirPath) {
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore cleanup failures
  }
}

function normalizeYouTubeUrl(rawUrl) {
  const trimmed = (rawUrl || '').trim();
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const videoId = parsed.searchParams.get('v');
    if (videoId && /(^|\.)youtube\.com$/i.test(parsed.hostname)) {
      return `https://www.youtube.com/watch?v=${videoId}`;
    }
  } catch {
    // Fallback to raw trimmed URL
  }
  return trimmed;
}

function formatYtDlpError(error) {
  const raw = error?.stderr || error?.message || 'Unknown download error';
  const match = raw.match(/ERROR:\s*(.+)/i);
  return match ? match[1].trim() : raw.slice(0, 220);
}

export const MediaService = {
  isValidYouTubeUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return YOUTUBE_URL_REGEX.test(url.trim());
  },

  async downloadYouTubeAudio({ url, telegramUserId, chatId }) {
    const rawUrl = (url || '').trim();
    if (!this.isValidYouTubeUrl(rawUrl)) {
      throw new Error('Please provide a valid YouTube link (youtube.com or youtu.be).');
    }
    const cleanUrl = normalizeYouTubeUrl(rawUrl);

    await ensureTmpDir();
    const jobDir = path.join(TMP_ROOT, `yt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    await fs.mkdir(jobDir, { recursive: true });

    const logId = await MediaRepository.createLog({
      mediaType: 'youtube_audio',
      telegramUserId,
      chatId,
      sourceRef: cleanUrl,
      status: 'processing',
    });

    const jsRuntimeArg = `node:${process.execPath}`;

    try {
      // 1. Fetch video metadata first to validate duration
      const info = await ytdlp(cleanUrl, {
        dumpSingleJson: true,
        noPlaylist: true,
        noWarnings: true,
        skipDownload: true,
        jsRuntimes: jsRuntimeArg,
      });

      const duration = Number(info?.duration || 0);
      if (duration > 900) {
        throw new Error('Audio is longer than 15 minutes. Please send a shorter YouTube video.');
      }

      const title = (info?.title || 'YouTube Audio').slice(0, 100);
      const performer = (info?.uploader || info?.channel || 'YouTube').slice(0, 80);

      // 2. Download audio and convert to MP3 using Node JS runtime + bundled ffmpeg-static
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
        await ytdlp(cleanUrl, baseDownloadOpts);
      } catch (firstErr) {
        // Fallback retry using android_vr/tv client if YouTube returns 403 on default client
        console.warn('[MediaService] First yt-dlp attempt failed, retrying with fallback client:', formatYtDlpError(firstErr));
        await ytdlp(cleanUrl, {
          ...baseDownloadOpts,
          extractorArgs: 'youtube:player_client=android_vr,tv,web',
        });
      }

      const files = await fs.readdir(jobDir);
      const audioFile = files.find((f) => f.endsWith('.mp3') || f.endsWith('.m4a') || f.endsWith('.opus'));
      if (!audioFile) {
        throw new Error('Failed to extract audio file from YouTube.');
      }

      const filePath = path.join(jobDir, audioFile);
      const stat = await fs.stat(filePath);
      if (stat.size > 49 * 1024 * 1024) {
        throw new Error('Converted audio exceeds Telegram 50 MB upload limit.');
      }

      await MediaRepository.updateStatus(logId, 'completed');

      return {
        filePath,
        title,
        performer,
        duration: Math.round(duration),
        sizeBytes: stat.size,
        cleanup: () => safeRemoveDir(jobDir),
      };
    } catch (error) {
      const cleanMessage = formatYtDlpError(error);
      console.error('[MediaService] YouTube download error:', error.message);
      await MediaRepository.updateStatus(logId, 'failed', cleanMessage.slice(0, 500));
      await safeRemoveDir(jobDir);
      throw new Error(cleanMessage);
    }
  },

  async convertVideoUrlToGif({ fileUrl, telegramUserId, chatId, startSeconds = 0, durationSeconds = 10 }) {
    if (!fileUrl) {
      throw new Error('Missing video file URL.');
    }

    await ensureTmpDir();
    const jobDir = path.join(TMP_ROOT, `gif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    await fs.mkdir(jobDir, { recursive: true });

    const safeStart = Math.max(0, Number(startSeconds) || 0);
    const safeDuration = Math.min(Math.max(1, Number(durationSeconds) || 10), 10);

    const logId = await MediaRepository.createLog({
      mediaType: 'video_to_gif',
      telegramUserId,
      chatId,
      sourceRef: `start=${safeStart}s,duration=${safeDuration}s`,
      status: 'processing',
    });

    try {
      const inputPath = path.join(jobDir, 'input.mp4');
      const outputPath = path.join(jobDir, 'output.gif');

      // Download Telegram video file
      const res = await fetch(fileUrl);
      if (!res.ok) {
        throw new Error(`Failed to download video from Telegram (HTTP ${res.status}).`);
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      await fs.writeFile(inputPath, buffer);

      // Convert max 10 seconds to high-quality optimized GIF using palettegen + paletteuse
      const filterGraph =
        'fps=12,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer';

      await execFileAsync(
        ffmpegPath,
        [
          '-y',
          '-ss',
          String(safeStart),
          '-t',
          String(safeDuration),
          '-i',
          inputPath,
          '-vf',
          filterGraph,
          '-loop',
          '0',
          outputPath,
        ],
        { timeout: 90000 }
      );

      const stat = await fs.stat(outputPath);
      if (stat.size === 0) {
        throw new Error('GIF conversion produced an empty file.');
      }

      await MediaRepository.updateStatus(logId, 'completed');

      return {
        filePath: outputPath,
        duration: safeDuration,
        startSeconds: safeStart,
        sizeBytes: stat.size,
        cleanup: () => safeRemoveDir(jobDir),
      };
    } catch (error) {
      await MediaRepository.updateStatus(logId, 'failed', error.message?.slice(0, 500));
      await safeRemoveDir(jobDir);
      throw error;
    }
  },
};
