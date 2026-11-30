@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js не знайдено. Встановіть його з https://nodejs.org ^(версія 18 або новіша^) і запустіть цей файл знову.
  pause
  exit /b 1
)
start "" http://localhost:3000
node server.js
pause
