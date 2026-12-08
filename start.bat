@echo off
title Little Reel
cd /d "%~dp0"
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:8787"
node server.js
pause
