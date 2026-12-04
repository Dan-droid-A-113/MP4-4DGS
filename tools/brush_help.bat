@echo off
cd /d "%~dp0.."
if not exist experiments\E-003\logs mkdir experiments\E-003\logs
third_party\brush\unz\brush_app.exe --help > experiments\E-003\logs\brush_help.txt 2>&1
echo done > experiments\E-003\logs\brush_help.done
exit
