@echo off
rem Preview the new web app (web\) at http://127.0.0.1:7450/ . Close this window to stop.
cd /d "%~dp0web"
if exist "%~dp0gs-env\Scripts\python.exe" ("%~dp0gs-env\Scripts\python.exe" -m http.server 7450 --bind 0.0.0.0) else (python -m http.server 7450 --bind 0.0.0.0)
