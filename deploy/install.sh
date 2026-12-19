#!/usr/bin/env bash
# ==============================================================================
# One-File Production Installer — Bot Telegram (HRIS, AI, Media & Voice Chat)
# Supported OS: Ubuntu 20.04/22.04/24.04 & Debian 11/12
#
# Usage:
#   sudo bash deploy/install.sh
#   sudo bash deploy/install.sh --domain bot.example.com
#   sudo bash deploy/install.sh --domain bot.example.com --ssl
# ==============================================================================

set -euo pipefail

DOMAIN="_"
ENABLE_SSL="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain)
      DOMAIN="${2:-_}"
      shift 2
      ;;
    --ssl)
      ENABLE_SSL="true"
      shift
      ;;
    -h|--help)
      echo "Usage: sudo bash deploy/install.sh [--domain yourdomain.com] [--ssl]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      exit 1
      ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "[ERROR] Please run this installer with sudo: sudo bash deploy/install.sh"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
RUN_USER="${SUDO_USER:-root}"

echo "=================================================================="
echo "  Bot Telegram — One-File Hosting Installer"
echo "  App Directory : ${APP_DIR}"
echo "  Domain        : ${DOMAIN}"
echo "  Run User      : ${RUN_USER}"
echo "=================================================================="

# ------------------------------------------------------------------------------
# 1. System Packages (FFmpeg, Python3 + venv, MariaDB, Nginx, Certbot)
# ------------------------------------------------------------------------------
echo "[1/8] Installing system packages..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y \
  curl \
  git \
  ca-certificates \
  gnupg \
  build-essential \
  ffmpeg \
  python3 \
  python3-venv \
  python3-pip \
  mariadb-server \
  nginx \
  certbot \
  python3-certbot-nginx

# ------------------------------------------------------------------------------
# 2. Node.js 22 LTS + PM2
# ------------------------------------------------------------------------------
echo "[2/8] Checking Node.js & PM2..."
NEED_NODE="true"
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
  if [[ "${NODE_MAJOR}" -ge 20 ]]; then
    NEED_NODE="false"
    echo "      Node.js $(node -v) already installed."
  fi
fi

if [[ "${NEED_NODE}" == "true" ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  echo "      Installed Node.js $(node -v)"
fi

if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2
fi

# ------------------------------------------------------------------------------
# 3. Prepare .env Configuration
# ------------------------------------------------------------------------------
echo "[3/8] Preparing .env configuration..."
cd "${APP_DIR}"

if [[ ! -f "${APP_DIR}/.env" ]]; then
  cp "${APP_DIR}/.env.example" "${APP_DIR}/.env"
  RAND_SECRET="$(openssl rand -hex 24)"
  RAND_DB_PASS="$(openssl rand -hex 12)"
  sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=${RAND_SECRET}|" "${APP_DIR}/.env"
  sed -i "s|^DB_USER=.*|DB_USER=bot_telegram_user|" "${APP_DIR}/.env"
  sed -i "s|^DB_PASSWORD=.*|DB_PASSWORD=${RAND_DB_PASS}|" "${APP_DIR}/.env"
  echo "      Created .env from .env.example with generated SESSION_SECRET & DB credentials."
else
  echo "      Existing .env detected — preserving your settings."
fi

# Helper to read key from .env
get_env() {
  local key="$1"
  local default_val="$2"
  local val
  val="$(grep -E "^${key}=" "${APP_DIR}/.env" | tail -n 1 | cut -d '=' -f2- | tr -d '\r' || true)"
  if [[ -z "${val}" ]]; then
    echo "${default_val}"
  else
    echo "${val}"
  fi
}

DB_USER="$(get_env DB_USER bot_telegram_user)"
DB_PASSWORD="$(get_env DB_PASSWORD '')"
DB_NAME="$(get_env DB_NAME bot_telegram_db)"
APP_PORT="$(get_env PORT 3000)"

# ------------------------------------------------------------------------------
# 4. MariaDB Setup & TCP User Provisioning
# ------------------------------------------------------------------------------
echo "[4/8] Starting MariaDB and configuring database '${DB_NAME}'..."
systemctl enable --now mariadb

mysql -u root <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASSWORD}';
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${DB_PASSWORD}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'127.0.0.1';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL

# ------------------------------------------------------------------------------
# 5. Install Node.js & Python Voice Worker Dependencies
# ------------------------------------------------------------------------------
echo "[5/8] Installing Node.js dependencies..."
mkdir -p "${APP_DIR}/logs" "${APP_DIR}/tmp"
npm install --no-audit --no-fund

echo "[6/8] Setting up Python virtualenv & py-tgcalls Voice Worker..."
if [[ ! -d "${APP_DIR}/voice_worker/.venv" ]]; then
  python3 -m venv "${APP_DIR}/voice_worker/.venv"
fi
"${APP_DIR}/voice_worker/.venv/bin/pip" install --upgrade pip
"${APP_DIR}/voice_worker/.venv/bin/pip" install -r "${APP_DIR}/voice_worker/requirements.txt"

# Fix file ownership if invoked via sudo by a non-root user
if [[ "${RUN_USER}" != "root" ]]; then
  chown -R "${RUN_USER}:${RUN_USER}" "${APP_DIR}"
fi

# ------------------------------------------------------------------------------
# 6. Initialize MySQL Schema & Default Seeds
# ------------------------------------------------------------------------------
echo "[7/8] Initializing MySQL schema & default seeds..."
node "${APP_DIR}/database/init.js"

# ------------------------------------------------------------------------------
# 7. Configure & Reload Nginx Reverse Proxy
# ------------------------------------------------------------------------------
echo "[8/8] Configuring Nginx & starting app with PM2..."
NGINX_SITE="/etc/nginx/sites-available/bot-telegram"
sed \
  -e "s|__DOMAIN__|${DOMAIN}|g" \
  -e "s|__APP_DIR__|${APP_DIR}|g" \
  -e "s|127.0.0.1:3000|127.0.0.1:${APP_PORT}|g" \
  "${APP_DIR}/deploy/nginx.conf" > "${NGINX_SITE}"

ln -sf "${NGINX_SITE}" /etc/nginx/sites-enabled/bot-telegram
if [[ "${DOMAIN}" == "_" && -L /etc/nginx/sites-enabled/default ]]; then
  rm -f /etc/nginx/sites-enabled/default
fi

nginx -t
systemctl enable --now nginx
systemctl reload nginx

if [[ "${ENABLE_SSL}" == "true" && "${DOMAIN}" != "_" ]]; then
  echo "      Requesting Let's Encrypt SSL certificate for ${DOMAIN}..."
  certbot --nginx -d "${DOMAIN}" --non-interactive --agree-tos --register-unsafely-without-email || \
    echo "[WARN] Certbot failed — make sure DNS A record for ${DOMAIN} points to this VPS, then run: sudo certbot --nginx -d ${DOMAIN}"
fi

# ------------------------------------------------------------------------------
# 8. Start Application via PM2 + Auto-Start on Reboot
# ------------------------------------------------------------------------------
if [[ "${RUN_USER}" != "root" ]]; then
  su - "${RUN_USER}" -c "cd '${APP_DIR}' && (pm2 reload deploy/ecosystem.config.cjs || pm2 start deploy/ecosystem.config.cjs) && pm2 save"
  env PATH=$PATH:/usr/bin pm2 startup systemd -u "${RUN_USER}" --hp "/home/${RUN_USER}" >/dev/null 2>&1 || true
else
  cd "${APP_DIR}"
  (pm2 reload deploy/ecosystem.config.cjs || pm2 start deploy/ecosystem.config.cjs)
  pm2 save
  pm2 startup systemd >/dev/null 2>&1 || true
fi

echo ""
echo "=================================================================="
echo "  INSTALLATION COMPLETE!"
echo "=================================================================="
if [[ "${DOMAIN}" != "_" ]]; then
  echo "  Admin Panel : http://${DOMAIN} (or https://${DOMAIN} if SSL enabled)"
else
  echo "  Admin Panel : http://$(hostname -I | awk '{print $1}')"
fi
echo "  Health Check: http://127.0.0.1:${APP_PORT}/health"
echo ""
echo "  Next Steps:"
echo "  1. Edit credentials in ${APP_DIR}/.env (BOT_TELEGRAM, TELEGRAM_ID, GROQ_API_KEY)"
echo "  2. Login Voice Chat Assistant (1-time):"
echo "       cd ${APP_DIR} && ./voice_worker/.venv/bin/python voice_worker/generate_session.py"
echo "  3. Restart after editing .env:"
echo "       pm2 restart bot-telegram"
echo "  4. View live logs:"
echo "       pm2 logs bot-telegram"
echo "=================================================================="
