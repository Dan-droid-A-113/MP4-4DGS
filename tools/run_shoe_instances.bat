@echo off
if /i "%~1"=="child" goto child
start "E-012 shoe instances all" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%CD%\experiments\E-012" mkdir "%CD%\experiments\E-012"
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
set "L=%CD%\experiments\E-012\run.log"
echo [%time%] shoe_b1_1 instances all >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\shoe_b1_1\video.MOV" --name ob_shoe_b1_1 --frames 150 --select uniform --target "shoe" --instances all --steps 7000 --rgb-arm --eval strict --no-open >> "%L%" 2>&1
echo [%time%] shoe_b1_0 instances all >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\shoe_b1_0\video.MOV" --name ob_shoe_b1_0 --frames 150 --select uniform --force --target "shoe" --instances all --steps 7000 --rgb-arm --eval strict --no-open >> "%L%" 2>&1
echo [%time%] done >> "%L%"
del "%CD%\out\_run.flag" >nul 2>&1
echo ALL DONE
exit /b 0
