@echo off
rem E-001 pass 1: preflight, ffmpeg via winget, venv, torch, weights, probe on clip C. Every stage is logged.
rem Relaunches itself in a console that stays open, so a failure cannot vanish with the window.
if /i not "%~1"=="child" (
  start "E-001 pass 1" cmd /k call "%~f0" child
  exit /b 0
)
setlocal enableextensions
cd /d "%~dp0.."
if not exist experiments\E-001\logs mkdir experiments\E-001\logs
set "LOG=%CD%\experiments\E-001\logs\setup_pass1.log"
set "PIP_DISABLE_PIP_VERSION_CHECK=1"
set "HF_HUB_DISABLE_PROGRESS_BARS=1"
set "HF_HUB_DOWNLOAD_TIMEOUT=60"
set "PYTHONUNBUFFERED=1"
echo Running E-001 pass 1. This can take an hour or more. Leave this window open.
echo Progress log: %LOG%
echo [%date% %time%] pass 1 start > "%LOG%"
if not exist out mkdir out
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0keep_awake.ps1" -Flag "%CD%\out\_run.flag"
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
del "%CD%\out\_run.flag" >nul 2>&1
echo [%date% %time%] pass 1 end, exit code %RC% >> "%LOG%"
echo.
echo Finished with exit code %RC%. Full log: %LOG%
exit /b %RC%

:main
echo [%time%] === STAGE 1: tools present ===
ver
where python
python --version
where git
git --version
echo [%time%] checking ffmpeg
where ffmpeg
if not errorlevel 1 goto have_ffmpeg
echo [%time%] ffmpeg missing, installing Gyan.FFmpeg with winget
winget --version
winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
set "PATH=%PATH%;%LOCALAPPDATA%\Microsoft\WinGet\Links"
echo [%time%] winget exit code handled, rechecking ffmpeg
where ffmpeg
:have_ffmpeg
echo [%time%] ffmpeg version line follows
ffmpeg -version
echo [%time%] GPU line follows
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv
echo [%time%] tool checks
python --version >nul 2>&1
if errorlevel 1 (echo ERROR: python not found on PATH or it is the Microsoft Store stub & exit /b 10)
git --version >nul 2>&1
if errorlevel 1 (echo ERROR: git not found on PATH & exit /b 11)
ffmpeg -version >nul 2>&1
if errorlevel 1 (echo ERROR: ffmpeg still not found on PATH after winget & exit /b 12)
python -c "import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] <= (3,13) else 1)"
if errorlevel 1 (echo ERROR: need Python 3.10 to 3.13 for torch 2.9.1 & exit /b 13)

echo [%time%] === STAGE 2: venv ===
if not exist venv\Scripts\python.exe (python -m venv venv)
if not exist venv\Scripts\python.exe (echo ERROR: venv creation failed & exit /b 20)
venv\Scripts\python.exe --version

echo [%time%] === STAGE 3: torch 2.9.1 and torchvision 0.24.1, cu128 ===
venv\Scripts\python.exe -m pip install --retries 10 --timeout 60 --progress-bar off torch==2.9.1 torchvision==0.24.1 --index-url https://download.pytorch.org/whl/cu128
if errorlevel 1 exit /b 30

echo [%time%] === STAGE 4: requirements.txt ===
venv\Scripts\python.exe -m pip install --retries 10 --timeout 60 --progress-bar off -r requirements.txt
if errorlevel 1 exit /b 40
venv\Scripts\python.exe -c "import torch; print('torch', torch.__version__, 'cuda build', torch.version.cuda, 'cuda available', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
venv\Scripts\python.exe -c "import sys, torch; sys.exit(0 if torch.cuda.is_available() else 1)"
if errorlevel 1 (echo ERROR: torch cannot see a CUDA GPU, check the NVIDIA driver, stopping before the 5 GB download & exit /b 41)

echo [%time%] === STAGE 5: weights, about 5 GB ===
set /a TRIES=0
:dl_try
set /a TRIES+=1
echo [%time%] weights attempt %TRIES% of 15
venv\Scripts\python.exe scripts\download_weights.py
if not errorlevel 1 goto dl_ok
if %TRIES% GEQ 15 exit /b 50
echo [%time%] download failed, waiting 60 s then retrying
ping -n 61 127.0.0.1 >nul
goto dl_try
:dl_ok

echo [%time%] === STAGE 6: probe check ===
venv\Scripts\python.exe tools\probe_e001.py check --hash-weights
echo check exit code %ERRORLEVEL%, FAIL lines for clips A and B are expected in pass 1

echo [%time%] === STAGE 7: prepare clip C ===
venv\Scripts\python.exe tools\probe_e001.py prepare --only C_
if errorlevel 1 exit /b 70

echo [%time%] === STAGE 8: run clip C ===
venv\Scripts\python.exe tools\probe_e001.py run --only C_
echo run exit code %ERRORLEVEL%

echo [%time%] === STAGE 9: report and previews ===
venv\Scripts\python.exe tools\probe_e001.py report --only C_
venv\Scripts\python.exe tools\probe_e001.py previews --only C_
echo [%time%] === DONE ===
exit /b 0
