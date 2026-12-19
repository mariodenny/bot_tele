# ==============================================================================
# One-File Installer — Bot Telegram (Windows / Laragon)
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\install.ps1
# ==============================================================================

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir = Split-Path -Parent $ScriptDir
Set-Location $AppDir

Write-Host "==================================================================" -ForegroundColor Cyan
Write-Host "  Bot Telegram — One-File Windows Installer" -ForegroundColor Cyan
Write-Host "  App Directory: $AppDir" -ForegroundColor Cyan
Write-Host "==================================================================" -ForegroundColor Cyan

# 1. Verify prerequisites
Write-Host "`n[1/5] Checking Node.js & Python..." -ForegroundColor Yellow
node -v
python --version

# 2. Install Node dependencies
Write-Host "`n[2/5] Installing Node.js dependencies (npm.cmd install)..." -ForegroundColor Yellow
npm.cmd install --no-audit --no-fund

# 3. Setup Python Voice Chat Assistant venv
Write-Host "`n[3/5] Setting up Python virtualenv & py-tgcalls..." -ForegroundColor Yellow
$VenvDir = Join-Path $AppDir "voice_worker\.venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$VenvPip = Join-Path $VenvDir "Scripts\pip.exe"

if (-not (Test-Path $VenvPython)) {
  python -m venv $VenvDir
}
& $VenvPython -m pip install --upgrade pip
& $VenvPip install -r (Join-Path $AppDir "voice_worker\requirements.txt")

# 4. Prepare .env
Write-Host "`n[4/5] Checking .env file..." -ForegroundColor Yellow
$EnvFile = Join-Path $AppDir ".env"
if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $AppDir ".env.example") $EnvFile
  Write-Host "      Created .env from .env.example — fill BOT_TELEGRAM, TELEGRAM_ID & GROQ_API_KEY!" -ForegroundColor Green
} else {
  Write-Host "      Existing .env preserved." -ForegroundColor Green
}

# 5. Initialize MySQL Database
Write-Host "`n[5/5] Initializing MySQL database..." -ForegroundColor Yellow
$DbUp = Test-NetConnection -ComputerName 127.0.0.1 -Port 3306 -InformationLevel Quiet
if ($DbUp) {
  node database/init.js
} else {
  Write-Host "      [WARN] MySQL/MariaDB on 127.0.0.1:3306 is not running yet." -ForegroundColor Red
  Write-Host "             Start Laragon MySQL, then run: node database/init.js" -ForegroundColor Red
}

Write-Host "`n==================================================================" -ForegroundColor Green
Write-Host "  INSTALLATION COMPLETE!" -ForegroundColor Green
Write-Host "  1. Fill credentials in .env (BOT_TELEGRAM, TELEGRAM_ID, GROQ_API_KEY)"
Write-Host "  2. (Optional, 1-time) Login Voice Chat Assistant: npm.cmd run voice:login"
Write-Host "  3. Start app: node app.js"
Write-Host "  4. Admin Panel: http://localhost:3000"
Write-Host "==================================================================" -ForegroundColor Green
