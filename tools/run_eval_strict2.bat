@echo off
if /i "%~1"=="child" goto child
start "E-008 strict rerun (cache test)" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
set /a N=0
:wait
if not exist "%CD%\out\_run.flag" goto go
set /a N+=1
if %N% GEQ 240 goto go
echo waiting for the standard-eval run to finish... %N%
timeout /t 30 /nobreak >nul
goto wait
:go
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%CD%\tools\keep_awake.ps1" -Flag "%CD%\out\_run.flag"
copy /y "%CD%\jobs\val_v2\report.json" "%CD%\jobs\val_v2\report_std.json" >nul
echo [%time%] strict rerun (cache test) start >> "%CD%\experiments\E-007\chain.log"
"%CD%\gs-env\Scripts\python.exe" tools\pipeline.py "C:\Users\maild\Downloads\Horse.mp4" --name val_v2 --quick --rgb-arm --crop auto --eval strict --no-open >> "%CD%\experiments\E-007\validate_strict2.log" 2>&1
echo [%time%] strict rerun end >> "%CD%\experiments\E-007\chain.log"
del "%CD%\out\_run.flag" >nul 2>&1
echo ALL DONE
exit /b 0
