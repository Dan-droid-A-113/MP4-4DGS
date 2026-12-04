@echo off
rem Installs the kaggle and modal packages into the majja3d python (gs-env). No login here: tokens and logins are done by you separately.
cd /d "%~dp0"
if exist "%CD%\gs-env\Scripts\python.exe" ( set "PYX=%CD%\gs-env\Scripts\python.exe" ) else ( set "PYX=python" )
"%PYX%" -m pip install --upgrade kaggle modal six > "%CD%\out\install_cloud_pkgs.log" 2>&1
echo exit code %ERRORLEVEL% >> "%CD%\out\install_cloud_pkgs.log"
"%PYX%" -m pip show kaggle modal >> "%CD%\out\install_cloud_pkgs.log" 2>&1
echo Done. See out\install_cloud_pkgs.log
timeout /t 5 >nul
