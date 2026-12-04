@echo off
rem E-001 supplementary: hint-path plumbing test on clip C with a synthetic hint. Log: experiments\E-001\logs\setup_hint_test.log
if /i "%~1"=="child" goto child
start "E-001 hint test" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
set "LOG=%CD%\experiments\E-001\logs\setup_hint_test.log"
set "PYTHONUNBUFFERED=1"
echo Running the E-001 hint test (about 6 minutes). Leave this window open.
echo Progress log: %LOG%
if not exist out mkdir out
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0keep_awake.ps1" -Flag "%CD%\out\_run.flag"
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
del "%CD%\out\_run.flag" >nul 2>&1
echo [%date% %time%] hint test end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. Full log: %LOG%
exit /b %RC%

:main
echo [%date% %time%] hint test start
echo [%time%] === RUN E001_C_720_hint ===
venv\Scripts\python.exe tools\probe_e001.py run --only C_720_hint
echo run exit code %ERRORLEVEL%
echo [%time%] === REPORT AND PREVIEWS ===
venv\Scripts\python.exe tools\probe_e001.py report --only C_
venv\Scripts\python.exe tools\probe_e001.py previews --only C_720_hint
echo [%time%] === DONE ===
exit /b 0
