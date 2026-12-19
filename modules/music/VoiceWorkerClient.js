import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const VENV_PYTHON =
  process.platform === 'win32'
    ? path.join(ROOT_DIR, 'voice_worker', '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT_DIR, 'voice_worker', '.venv', 'bin', 'python');
const WORKER_SCRIPT = path.join(ROOT_DIR, 'voice_worker', 'worker.py');

let workerProcess = null;
let cachedStatus = {
  configured: false,
  running: false,
  ready: false,
  assistantName: null,
  assistantUsername: null,
  assistantId: null,
  lastError: null,
};

function getWorkerBaseUrl() {
  const port = Number(process.env.VOICE_WORKER_PORT || 3099);
  return `http://127.0.0.1:${port}`;
}

async function postWorker(endpoint, payload, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${getWorkerBaseUrl()}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      throw new Error(data.error || `Voice worker HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export const VoiceWorkerClient = {
  isConfigured() {
    return Boolean(
      (process.env.TELEGRAM_API_ID || '').trim() &&
        (process.env.TELEGRAM_API_HASH || '').trim() &&
        (process.env.TELEGRAM_SESSION_STRING || '').trim() &&
        fs.existsSync(VENV_PYTHON) &&
        fs.existsSync(WORKER_SCRIPT)
    );
  },

  async refreshHealth() {
    cachedStatus.configured = this.isConfigured();
    if (!cachedStatus.configured) {
      cachedStatus.running = false;
      cachedStatus.ready = false;
      return { ...cachedStatus };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`${getWorkerBaseUrl()}/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        cachedStatus = {
          configured: true,
          running: true,
          ready: Boolean(data.ready),
          assistantName: data.assistant_name || null,
          assistantUsername: data.assistant_username || null,
          assistantId: data.assistant_id || null,
          lastError: null,
        };
        return { ...cachedStatus };
      }
    } catch {
      cachedStatus.ready = false;
    }
    return { ...cachedStatus };
  },

  getStatus() {
    return { ...cachedStatus, configured: this.isConfigured() };
  },

  async start() {
    cachedStatus.configured = this.isConfigured();
    if (!cachedStatus.configured) {
      console.log(
        '[VoiceWorker] Not configured yet (missing TELEGRAM_API_ID / TELEGRAM_API_HASH / TELEGRAM_SESSION_STRING). Run "npm.cmd run voice:login" to enable Discord-style Video Chat Assistant.'
      );
      return false;
    }

    // If an instance is already listening on localhost, reuse it
    const existing = await this.refreshHealth();
    if (existing.ready) {
      console.log(`[VoiceWorker] Connected to existing assistant: ${existing.assistantName}`);
      return true;
    }

    if (workerProcess) {
      return true;
    }

    console.log('[VoiceWorker] Spawning Python py-tgcalls Voice Chat Assistant...');
    const proc = spawn(VENV_PYTHON, [WORKER_SCRIPT], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    workerProcess = proc;
    cachedStatus.running = true;
    cachedStatus.lastError = null;

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) console.log(text);
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) {
        console.error(`[VoiceWorker stderr] ${text}`);
        cachedStatus.lastError = text.slice(-250);
      }
    });

    proc.on('close', (code) => {
      console.log(`[VoiceWorker] Process exited with code ${code}`);
      workerProcess = null;
      cachedStatus.running = false;
      cachedStatus.ready = false;
    });

    // Wait up to 15s for worker health to become ready (non-fatal if slower)
    for (let i = 0; i < 15; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!workerProcess) break;
      const health = await this.refreshHealth();
      if (health.ready) {
        return true;
      }
    }

    return cachedStatus.ready;
  },

  async getDebug() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${getWorkerBaseUrl()}/debug`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) return await res.json();
      return { error: `HTTP ${res.status}` };
    } catch (err) {
      return { error: err.message };
    }
  },

  async play(chatId, audioPath) {
    return postWorker('/play', { chat_id: Number(chatId), audio_path: audioPath }, 25000);
  },

  async pause(chatId) {
    return postWorker('/pause', { chat_id: Number(chatId) });
  },

  async resume(chatId) {
    return postWorker('/resume', { chat_id: Number(chatId) });
  },

  async leave(chatId) {
    return postWorker('/leave', { chat_id: Number(chatId) });
  },

  stop() {
    if (workerProcess) {
      try {
        workerProcess.kill('SIGTERM');
      } catch {
        // Ignore
      }
      workerProcess = null;
    }
    cachedStatus.running = false;
    cachedStatus.ready = false;
  },
};
