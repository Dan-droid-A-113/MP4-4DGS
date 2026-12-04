@echo off
rem E-004 v2: stop the old exhaustive pose job, then sequential matching on the existing features, dataset, Brush rgb. Log: experiments\E-004\logs\run_horse3.log
if /i "%~1"=="child" goto child
start "E-004 horse v2" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
set "LOG=%CD%\experiments\E-004\logs\run_horse3.log"
set "PYTHONUNBUFFERED=1"
echo Horse v2. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] horse v2 end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] horse v2 start
powershell -NoProfile -ExecutionPolicy Bypass -File tools\stop_horse.ps1
timeout /t 5 /nobreak >nul
echo [%date% %time%] poses (sequential, reuse features)
gs-env\Scripts\python.exe tools\run_poses_horse.py 2 seq reuse
if errorlevel 1 exit /b 10
echo [%date% %time%] dataset
gs-env\Scripts\python.exe tools\make_brush_dataset_rgb.py horse_s2_exh best brush_data
if errorlevel 1 exit /b 11
echo [%date% %time%] brush rgb start
if not exist experiments\E-004\brush_out\rgb mkdir experiments\E-004\brush_out\rgb
third_party\brush\unz\brush_app.exe experiments\E-004\brush_data\rgb --total-steps 15000 --max-splats 600000 --max-resolution 720 --eval-split-every 8 --eval-every 5000 --eval-save-to-disk --export-every 15000 --export-path experiments\E-004\brush_out\rgb --export-name horse_rgb_{iter}.ply --seed 42
echo [%date% %time%] brush rgb exit code %ERRORLEVEL%
exit /b 0
