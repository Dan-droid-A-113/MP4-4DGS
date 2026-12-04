@echo off
rem E-003: Brush on the step-2 exhaustive model (363 frames), rgb and alpha arms. Log: experiments\E-003\logs\run_brush_s2.log
if /i "%~1"=="child" goto child
start "E-003 brush s2" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-003\logs mkdir experiments\E-003\logs
set "LOG=%CD%\experiments\E-003\logs\run_brush_s2.log"
set "PYTHONUNBUFFERED=1"
echo Brush s2 data + training. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] brush s2 end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] brush s2 start
gs-env\Scripts\python.exe tools\make_brush_dataset.py clipA_s2_exh 1 brush_data_s2
if errorlevel 1 exit /b 10
for %%A in (rgb alpha) do call :train %%A
exit /b 0

:train
echo [%date% %time%] arm %1 start
if not exist experiments\E-003\brush_out_s2\%1 mkdir experiments\E-003\brush_out_s2\%1
third_party\brush\unz\brush_app.exe experiments\E-003\brush_data_s2\%1 --total-steps 15000 --max-splats 1000000 --max-resolution 720 --eval-split-every 8 --eval-every 5000 --eval-save-to-disk --export-every 15000 --export-path experiments\E-003\brush_out_s2\%1 --export-name clipA_%1_{iter}.ply --seed 42
echo [%date% %time%] arm %1 exit code %ERRORLEVEL%
exit /b 0
