import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import session from 'express-session';
import { engine } from 'express-handlebars';
import dotenv from 'dotenv';
import { testConnection } from './db.js';
import { initializeDatabase } from './database/init.js';
import routes from './routes/index.js';
import { BotService } from './modules/bot/BotService.js';
import { MusicService } from './modules/music/MusicService.js';
import { VoiceWorkerClient } from './modules/music/VoiceWorkerClient.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Trust Nginx reverse proxy headers (X-Forwarded-For, X-Forwarded-Proto)
app.set('trust proxy', 1);

// Configure Express Handlebars
app.engine(
  'hbs',
  engine({
    extname: '.hbs',
    defaultLayout: 'main',
    layoutsDir: path.join(__dirname, 'views/layouts'),
    partialsDir: path.join(__dirname, 'views/partials'),
    helpers: {
      eq: (a, b) => String(a) === String(b),
      neq: (a, b) => String(a) !== String(b),
      statusBadge: (status) => {
        const map = {
          present: 'badge-green',
          late: 'badge-yellow',
          sick: 'badge-blue',
          permit: 'badge-purple',
          annual_leave: 'badge-purple',
          absent: 'badge-red',
          completed: 'badge-green',
          processing: 'badge-yellow',
          failed: 'badge-red',
          incoming: 'badge-blue',
          outgoing: 'badge-green',
          forwarded: 'badge-purple',
        };
        return map[status] || 'badge-gray';
      },
      truncate: (str, len = 80) => {
        if (!str) return '';
        return str.length > len ? `${str.slice(0, len)}...` : str;
      },
      shortTime: (dt) => {
        if (!dt) return '-';
        const str = String(dt);
        return str.length >= 16 ? str.slice(11, 16) : str;
      },
    },
  })
);
app.set('view engine', 'hbs');
app.set('views', path.join(__dirname, 'views'));

// Core Middleware
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    secret: process.env.SESSION_SECRET || 'bot_telegram_session_secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000, // 24 hours
    },
  })
);

app.use((req, res, next) => {
  res.locals.currentUser = req.session?.user || null;
  next();
});

// Mount central router
app.use('/', routes);

// 404 Handler
app.use((req, res) => {
  res.status(404).render('error', {
    title: '404 — Not Found',
    message: `Route "${req.originalUrl}" was not found.`,
  });
});

// Error Handler
app.use((err, req, res, next) => {
  console.error('[Express Error]:', err);
  res.status(500).render('error', {
    title: 'Server Error',
    message: err.message || 'An unexpected error occurred.',
  });
});

async function bootstrap() {
  try {
    await initializeDatabase();
    await testConnection();
    console.log('[DB] MySQL pool connection verified.');
  } catch (error) {
    console.error('[DB] Startup database error:', error.message);
    process.exit(1);
  }

  // Start Telegram Bot (non-blocking if token is invalid/offline)
  try {
    await BotService.start();
  } catch (error) {
    console.error('[Bot] Failed to start Telegram bot:', error.message);
  }

  // Start MTProto Voice Chat Assistant worker (if TELEGRAM_SESSION_STRING is configured)
  VoiceWorkerClient.start().catch((error) => {
    console.error('[VoiceWorker] Startup error:', error.message);
  });

  const server = app.listen(PORT, () => {
    console.log(`[Express] Admin dashboard running at http://localhost:${PORT}`);
  });

  const gracefulShutdown = async (signal) => {
    console.log(`\n[App] Received ${signal}, shutting down gracefully...`);
    MusicService.stopAll();
    await BotService.stop(signal);
    server.close(() => process.exit(0));
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

bootstrap();
