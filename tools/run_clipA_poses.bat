@echo off
if /i "%~1"=="child" goto child
start "E-009 clip A adaptive vs uniform" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%CD%\experiments\E-009" mkdir "%CD%\experiments\E-009"
set /a N=0
:wait
if not exist "%CD%\out\_run.flag" goto go
set /a N+=1
if %N% GEQ 240 goto go
timeout /t 30 /nobreak >nul
goto wait
:go
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%CD%\tools\keep_awake.ps1" -Flag "%CD%\out\_run.flag"
set "PY=%CD%\gs-env\Scripts\python.exe"
set "V=%CD%\data\clips\clipA.mp4"
set "L=%CD%\experiments\E-009\run.log"
echo [%time%] uniform 250 >> "%L%"
"%PY%" tools\pipeline.py "%V%" --name pa_uniform --frames 250 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] adaptive 250 >> "%L%"
"%PY%" tools\pipeline.py "%V%" --name pa_adaptive --frames 250 --select adaptive --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] adaptive 150 >> "%L%"
"%PY%" tools\pipeline.py "%V%" --name pa_adaptive150 --frames 150 --select adaptive --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] uniform 150 >> "%L%"
"%PY%" tools\pipeline.py "%V%" --name pa_uniform150 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] done >> "%L%"
del "%CD%\out\_run.flag" >nul 2>&1
echo ALL DONE
exit /b 0
