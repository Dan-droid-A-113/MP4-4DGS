@echo off
rem One-time setup for the Modal option in majja3d: installs the modal package into the UI python (gs-env) and opens the browser login.
cd /d "%~dp0"
if exist "%CD%\gs-env\Scripts\python.exe" ( set "PYX=%CD%\gs-env\Scripts\python.exe" ) else ( set "PYX=python" )
"%PYX%" -m pip install --upgrade modal
echo.
echo A browser tab opens: log in to Modal there. Nothing is typed here.
"%PYX%" -m modal setup
echo.
"%PYX%" -m modal profile current
pause
