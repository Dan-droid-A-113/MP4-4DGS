@echo off
rem E-001 supplementary: clip A (iStock green-screen creature) at 720p and 1080p, report, previews, review videos. Log: experiments\E-001\logs\setup_a_hint.log
if /i "%~1"=="child" goto child
start "E-001 clip A" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
set "LOG=%CD%\experiments\E-001\logs\setup_a_hint.log"
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
echo Running clip A (about 40 minutes). Leave this window open.
echo Progress log: %LOG%
if not exist out mkdir out
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0keep_awake.ps1" -Flag "%CD%\out\_run.flag"
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
del "%CD%\out\_run.flag" >nul 2>&1
echo [%date% %time%] clip A end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. Full log: %LOG%
exit /b %RC%

:main
echo [%date% %time%] clip A start
echo [%time%] === PREPARE ===
venv\Scripts\python.exe tools\probe_e001.py prepare --only A_720_hint
echo prepare exit code %ERRORLEVEL%
echo [%time%] === RUN ===
venv\Scripts\python.exe tools\probe_e001.py run --only A_720_hint
echo run exit code %ERRORLEVEL%
echo [%time%] === REPORT, PREVIEWS ===
venv\Scripts\python.exe tools\probe_e001.py report
venv\Scripts\python.exe tools\probe_e001.py previews --only A_720_hint
echo [%time%] === REVIEW VIDEOS ===
venv\Scripts\python.exe tools\make_videos.py --only A_720_hint
echo [%time%] === DONE ===
exit /b 0
