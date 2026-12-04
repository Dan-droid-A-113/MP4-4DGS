@echo off
rem E-002 setup: separate environment gs-env (D-002) with pycolmap, opencv, numpy. Log: experiments\E-001\logs\setup_colmap.log (written to experiments\E-002\logs)
if /i "%~1"=="child" goto child
start "E-002 setup" cmd /k call "%~f0" child
exit /b
:child
cd /d "%~dp0.."
if not exist experiments\E-002\logs mkdir experiments\E-002\logs
set "LOG=%CD%\experiments\E-002\logs\setup_colmap.log"
set "PYTHONUNBUFFERED=1"
echo Installing pycolmap into gs-env. Log: %LOG%
call :main >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] setup end, exit code %RC% >> "%LOG%"
echo Finished with exit code %RC%. You can close this window.
exit /b %RC%

:main
echo [%date% %time%] setup start
if not exist gs-env\Scripts\python.exe "C:\Users\maild\AppData\Local\Programs\Python\Python312\python.exe" -m venv gs-env
if errorlevel 1 exit /b 10
gs-env\Scripts\python.exe -m pip install --retries 10 --timeout 60 --progress-bar off --upgrade pip
gs-env\Scripts\python.exe -m pip install --retries 10 --timeout 60 --progress-bar off pycolmap opencv-python-headless numpy matplotlib
if errorlevel 1 exit /b 20
gs-env\Scripts\python.exe -c "import pycolmap,cv2,numpy; print(chr(112)+chr(121)+chr(99)+chr(111)+chr(108)+chr(109)+chr(97)+chr(112), pycolmap.__version__, chr(99)+chr(118)+chr(50), cv2.__version__)"
if errorlevel 1 exit /b 30
gs-env\Scripts\python.exe -m pip freeze > experiments\E-002\logs\pip_freeze_gs_env.txt
exit /b 0
