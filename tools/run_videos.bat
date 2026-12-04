@echo off
rem Builds one review MP4 per clip C run (input | fg over new background). Log: experiments\E-001\logs\make_videos.log
if /i "%~1"=="child" goto child
start "E-001 review videos" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
set "LOG=%CD%\experiments\E-001\logs\make_videos.log"
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
echo Building the review videos (a few minutes). Leave this window open.
echo Progress log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] videos end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. Videos are in out\E001\<run>\<run>_review.mp4
exit /b %RC%

:main
echo [%date% %time%] videos start
venv\Scripts\python.exe tools\make_videos.py --only C_
exit /b %ERRORLEVEL%
