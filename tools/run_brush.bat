@echo off
rem E-003: train Brush on the clip A model, two arms (rgb, alpha). Log: experiments\E-003\logs\run_brush.log
if /i "%~1"=="child" goto child
start "E-003 brush train" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-003\logs mkdir experiments\E-003\logs
set "LOG=%CD%\experiments\E-003\logs\run_brush.log"
set "PYTHONUNBUFFERED=1"
echo Training Brush (rgb then alpha). Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] brush train end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] brush train start
for %%A in (rgb alpha) do call :train %%A
exit /b 0

:train
echo [%date% %time%] arm %1 start
if not exist experiments\E-003\brush_out\%1 mkdir experiments\E-003\brush_out\%1
third_party\brush\unz\brush_app.exe experiments\E-003\brush_data\%1 --total-steps 15000 --max-splats 1000000 --max-resolution 720 --eval-split-every 8 --eval-every 5000 --eval-save-to-disk --export-every 15000 --export-path experiments\E-003\brush_out\%1 --export-name clipA_%1_{iter}.ply --seed 42
echo [%date% %time%] arm %1 exit code %ERRORLEVEL%
exit /b 0
