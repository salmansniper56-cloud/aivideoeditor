@echo off
title FrameCut launcher
cd /d "%~dp0"
echo Stopping old FrameCut servers (ports 3001, 3002, 5173)...
for %%p in (3001 3002 5173) do (
  for /f "tokens=5" %%a in ('netstat -ano ^| findstr :%%p ^| findstr LISTENING') do taskkill /PID %%a /F >nul 2>&1
)
timeout /t 2 /nobreak >nul
echo Starting the admin agent and API server...
start "FrameCut admin agent" cmd /k npm run admin
timeout /t 4 /nobreak >nul
echo Starting the website...
start "FrameCut website" cmd /k npm run dev
timeout /t 8 /nobreak >nul
start "" "http://localhost:5173/#/admin"
echo.
echo Done. Your admin token is shown in the "FrameCut admin agent" window
echo and saved in .framecut-learning\admin-token.txt
echo.
pause
