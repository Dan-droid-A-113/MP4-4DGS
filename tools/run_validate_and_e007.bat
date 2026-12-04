@echo off
if /i "%~1"=="child" goto child
start "validate + E-007" cmd /k call "%~f0" child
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
echo waiting for the pose benchmark to finish... %N%
timeout /t 30 /nobreak >nul
goto wait
:go
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%CD%\tools\keep_awake.ps1" -Flag "%CD%\out\_run.flag"
echo [%time%] validation run start >> "%CD%\experiments\E-007\chain.log"
"%CD%\gs-env\Scripts\python.exe" tools\pipeline.py "C:\Users\maild\Downloads\Horse.mp4" --name val_v2 --quick --rgb-arm --crop auto --eval strict --no-open >> "%CD%\experiments\E-007\validate.log" 2>&1
echo [%time%] validation run end, sweep start >> "%CD%\experiments\E-007\chain.log"
"%CD%\gs-env\Scripts\python.exe" tools\sweep_brush.py "C:\Games\3dgs\E-006\job\brush_data\alpha" "%CD%\experiments\E-007" >> "%CD%\experiments\E-007\sweep.log" 2>&1
echo [%time%] sweep end >> "%CD%\experiments\E-007\chain.log"
del "%CD%\out\_run.flag" >nul 2>&1
echo ALL DONE
exit /b 0
