@echo off
rem One-time Kaggle sign-in for majja3d. Installs/updates the kaggle package in gs-env, then opens a browser page where YOU sign in.
cd /d "%~dp0"
if exist "%CD%\gs-env\Scripts\python.exe" ( set "PYX=%CD%\gs-env\Scripts\python.exe" ) else ( set "PYX=python" )
"%PYX%" -m pip install --upgrade kaggle six
echo.
echo A browser tab opens: sign in to Kaggle there. Nothing is typed in this window.
"%PYX%" -m kaggle auth login
echo.
"%PYX%" "%CD%\cloud\kaggle_run.py" check
pause
