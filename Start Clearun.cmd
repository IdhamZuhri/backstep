@echo off
title Clearun
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Clearun needs Node.js 24 or newer. Get it free from https://nodejs.org
  pause
  exit /b 1
)
echo Keep this window open while you use Clearun. Close it to stop.
echo.
node --disable-warning=ExperimentalWarning server/launch.ts %*
if errorlevel 1 pause
