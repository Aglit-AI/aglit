@echo off
cd /d "%~dp0..\.."
node scripts/dev/dev.js %*
pause
