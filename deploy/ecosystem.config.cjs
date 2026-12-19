// PM2 Process Manager Configuration (CommonJS for PM2 compatibility with ESM package.json)
module.exports = {
  apps: [
    {
      name: 'bot-telegram',
      script: 'app.js',
      cwd: __dirname + '/..',
      instances: 1, // IMPORTANT: Must stay 1 (Telegram polling & Voice Chat queue are stateful)
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '750M',
      kill_timeout: 5000,
      env: {
        NODE_ENV: 'production',
      },
      out_file: './logs/pm2-out.log',
      error_file: './logs/pm2-error.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs: true,
    },
  ],
};
