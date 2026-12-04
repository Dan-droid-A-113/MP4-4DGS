@echo off
if /i "%~1"=="child" goto child
start "E-010 objectron poses" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%CD%\experiments\E-010" mkdir "%CD%\experiments\E-010"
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
set "L=%CD%\experiments\E-010\run.log"
echo [%time%] book_b1_0 frames 150 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\book_b1_0\video.MOV" --name ob_book_b1_0 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] book_b1_1 frames 150 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\book_b1_1\video.MOV" --name ob_book_b1_1 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] bottle_b1_0 frames 150 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\bottle_b1_0\video.MOV" --name ob_bottle_b1_0 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] bottle_b1_1 frames 150 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\bottle_b1_1\video.MOV" --name ob_bottle_b1_1 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] chair_b10_0 frames 75 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\chair_b10_0\video.MOV" --name ob_chair_b10_0 --frames 75 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] chair_b1_0 frames 90 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\chair_b1_0\video.MOV" --name ob_chair_b1_0 --frames 90 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] cup_b1_0 frames 65 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\cup_b1_0\video.MOV" --name ob_cup_b1_0 --frames 65 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] cup_b1_1 frames 40 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\cup_b1_1\video.MOV" --name ob_cup_b1_1 --frames 40 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] laptop_b1_0 frames 101 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\laptop_b1_0\video.MOV" --name ob_laptop_b1_0 --frames 101 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] laptop_b1_1 frames 134 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\laptop_b1_1\video.MOV" --name ob_laptop_b1_1 --frames 134 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] shoe_b1_0 frames 150 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\shoe_b1_0\video.MOV" --name ob_shoe_b1_0 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
echo [%time%] shoe_b1_1 frames 150 >> "%L%"
"%PY%" tools\pipeline.py "%CD%\data\objectron\shoe_b1_1\video.MOV" --name ob_shoe_b1_1 --frames 150 --select uniform --stop-after poses --force --no-open >> "%L%" 2>&1
"%PY%" tools\objectron_eval.py >> "%L%" 2>&1
echo [%time%] done >> "%L%"
del "%CD%\out\_run.flag" >nul 2>&1
echo ALL DONE
exit /b 0
