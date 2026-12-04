@echo off
rem E-002 poses s2 for clip A. Log: experiments\E-002\logs\run_poses_s2.log
if /i "%~1"=="child" goto child
start "E-002 poses s2" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-002\logs mkdir experiments\E-002\logs
set "LOG=%CD%\experiments\E-002\logs\run_poses_s2.log"
set "PYTHONUNBUFFERED=1"
echo Running COLMAP poses for clip A. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] poses end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] poses start
gs-env\Scripts\python.exe tools\run_poses.py 2 exh
exit /b %ERRORLEVEL%
