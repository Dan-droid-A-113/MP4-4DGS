@echo off
rem Drag one or more videos onto this file (or double-click and paste a path).
rem Runs: frames -> pre-flight check -> COLMAP poses -> auto hint masks -> CorridorKey alpha -> alpha-aware Brush splat -> cleanup -> report.
rem Options: set PIPE_ARGS first, e.g.  set PIPE_ARGS=--quality high --target "red mug" --review
rem Results land in results\<video name>\ ; per-job work and logs are in jobs\<video name>\
if /i "%~1"=="child" goto child
start "3DGS pipeline" cmd /k call "%~f0" child %*
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%"
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist out mkdir out
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%CD%\tools\keep_awake.ps1" -Flag "%CD%\out\_run.flag"
set "LIST="
:collect
if "%~1"=="" goto run
set LIST=%LIST% "%~1"
shift
goto collect
:run
if defined LIST goto go
set "VID="
set /p VID=Drag a video into this window and press Enter: 
if not defined VID goto done
set "VID=%VID:"=%"
set LIST="%VID%"
:go
gs-env\Scripts\python.exe tools\pipeline.py %LIST% %PIPE_ARGS%
:done
del "%CD%\out\_run.flag" >nul 2>&1
echo.
echo Finished. Results: %CD%\results
exit /b 0
