@echo off
rem majja3d PHONE MODE: same UI, also reachable from other devices on your Wi-Fi with a PIN. The console prints the address and PIN (also saved in ui\majja3d\lan.txt).
rem Keep this window open while the UI is in use (closing it stops the UI and any run it started).
if /i "%~1"=="child" goto child
start "majja3d phone" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%"
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
rem stop an older copy of the UI that still holds the port(s)
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":7433 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":7440 .*LISTENING"') do taskkill /F /PID %%p >nul 2>&1
timeout /t 1 /nobreak >nul
if exist "%CD%\gs-env\Scripts\python.exe" (
  "%CD%\gs-env\Scripts\python.exe" "%CD%\ui\majja3d\server.py" --lan --no-browser --port 7440
) else (
  python "%CD%\ui\majja3d\server.py" --lan --no-browser --port 7440
)
echo.
echo majja3d stopped.
exit /b 0
