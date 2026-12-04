@echo off
rem E-003: download Brush v0.3.0 (official GitHub release), verify SHA-256, unzip, and build the datasets.
rem Log: experiments\E-003\logs\setup_brush.log
if /i "%~1"=="child" goto child
start "E-003 brush setup" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-003\logs mkdir experiments\E-003\logs
set "LOG=%CD%\experiments\E-003\logs\setup_brush.log"
set "PYTHONUNBUFFERED=1"
echo Brush setup. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] brush setup end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] brush setup start
if not exist third_party\brush mkdir third_party\brush
set "BASE=https://github.com/ArthurBrussee/brush/releases/download/v0.3.0"
if not exist third_party\brush\brush.zip (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri '%BASE%/brush-app-x86_64-pc-windows-msvc.zip' -OutFile 'third_party\brush\brush.zip'; Invoke-WebRequest -UseBasicParsing -Uri '%BASE%/brush-app-x86_64-pc-windows-msvc.zip.sha256' -OutFile 'third_party\brush\brush.zip.sha256'"
  if errorlevel 1 exit /b 10
)
dir third_party\brush
type third_party\brush\brush.zip.sha256
certutil -hashfile third_party\brush\brush.zip SHA256
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Force -Path 'third_party\brush\brush.zip' -DestinationPath 'third_party\brush\unz'"
if errorlevel 1 exit /b 20
dir /s /b third_party\brush\unz
echo [%date% %time%] building datasets
gs-env\Scripts\python.exe tools\make_brush_dataset.py
if errorlevel 1 exit /b 30
exit /b 0
