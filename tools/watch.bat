@echo off
rem Live progress window for an E-001 run. Default: clip A 720p. Usage: watch.bat E001_D_1080_nohint setup_d.log
title E-001 progress
set "R=%~1"
if "%R%"=="" set "R=E001_A_720_nohint"
set "L=%~2"
if "%L%"=="" set "L=setup_a.log"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0watch_progress.ps1" -Run %R% -SetupLog %L%
pause
