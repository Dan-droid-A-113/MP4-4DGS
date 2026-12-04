@echo off
if /i "%~1"=="child" goto child
start "E-011 objectron full pipeline" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%CD%\experiments\E-011" mkdir "%CD%\experiments\E-011"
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
set "L=%CD%\experiments\E-011\run.log"
echo [%time%] bottle_b1_1 target bottle >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\bottle_b1_1\video.MOV" --name ob_bottle_b1_1 --frames 150 --select uniform --force --target "bottle" --steps 7000 --rgb-arm --eval strict --no-open >> "%L%" 2>&1
echo [%time%] laptop_b1_1 target laptop >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\laptop_b1_1\video.MOV" --name ob_laptop_b1_1 --frames 134 --select uniform --force --target "laptop" --steps 7000 --rgb-arm --eval strict --no-open >> "%L%" 2>&1
echo [%time%] book_b1_1 target book >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\book_b1_1\video.MOV" --name ob_book_b1_1 --frames 150 --select uniform --force --target "book" --steps 7000 --rgb-arm --eval strict --no-open >> "%L%" 2>&1
echo [%time%] shoe_b1_1 target shoe >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\shoe_b1_1\video.MOV" --name ob_shoe_b1_1 --frames 150 --select uniform --force --target "shoe" --steps 7000 --rgb-arm --eval strict --no-open >> "%L%" 2>&1
echo [%time%] done >> "%L%"
del "%CD%\out\_run.flag" >nul 2>&1
echo ALL DONE
exit /b 0
