@echo off
rem E-004: horse.mp4 -> frames -> pycolmap poses -> Brush (rgb). Log: experiments\E-004\logs\run_horse.log
if /i "%~1"=="child" goto child
start "E-004 horse" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-004\logs mkdir experiments\E-004\logs
set "LOG=%CD%\experiments\E-004\logs\run_horse.log"
set "PYTHONUNBUFFERED=1"
echo Horse pipeline. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] horse end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] horse start
where ffmpeg
if errorlevel 1 exit /b 5
if exist data\derived\horse\f4\00001.jpg goto have_frames
if not exist data\derived\horse\f4 mkdir data\derived\horse\f4
echo [%date% %time%] extracting frames (4 fps, 1280x720)
ffmpeg -y -hide_banner -loglevel error -i "%USERPROFILE%\Downloads\Horse.mp4" -vf "fps=4,scale=1280:720:flags=area" -q:v 2 -start_number 1 data\derived\horse\f4\%%05d.jpg
if errorlevel 1 exit /b 6
:have_frames
echo [%date% %time%] poses
gs-env\Scripts\python.exe tools\run_poses_horse.py 2
if errorlevel 1 exit /b 10
echo [%date% %time%] dataset
gs-env\Scripts\python.exe tools\make_brush_dataset_rgb.py horse_s2_exh best brush_data
if errorlevel 1 exit /b 11
echo [%date% %time%] brush rgb start
if not exist experiments\E-004\brush_out\rgb mkdir experiments\E-004\brush_out\rgb
third_party\brush\unz\brush_app.exe experiments\E-004\brush_data\rgb --total-steps 15000 --max-splats 600000 --max-resolution 720 --eval-split-every 8 --eval-every 5000 --eval-save-to-disk --export-every 15000 --export-path experiments\E-004\brush_out\rgb --export-name horse_rgb_{iter}.ply --seed 42
echo [%date% %time%] brush rgb exit code %ERRORLEVEL%
exit /b 0
