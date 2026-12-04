@echo off
rem E-003: convert alpha EXR to PNG16 (CorridorKey venv), then build the Brush datasets (gs-env). Log: experiments\E-003\logs\brush_data.log
if /i "%~1"=="child" goto child
start "E-003 brush data" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-003\logs mkdir experiments\E-003\logs
set "LOG=%CD%\experiments\E-003\logs\brush_data.log"
set "PYTHONUNBUFFERED=1"
echo Building Brush datasets. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] brush data end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] brush data start
venv\Scripts\python.exe tools\alpha_to_png.py
if errorlevel 1 exit /b 10
gs-env\Scripts\python.exe tools\make_brush_dataset.py
if errorlevel 1 exit /b 20
exit /b 0
