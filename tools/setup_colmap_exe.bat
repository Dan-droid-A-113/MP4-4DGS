@echo off
if /i "%~1"=="child" goto child
start "setup colmap exe" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "ROOT=%CD%"
set "DST=%ROOT%\third_party\colmap"
if not exist "%ROOT%\jobs\_probe" mkdir "%ROOT%\jobs\_probe"
set "LOG=%ROOT%\jobs\_probe\setup_colmap_exe.log"
echo [%time%] start > "%LOG%"
if not exist "%DST%" mkdir "%DST%"
set "ZIP=%DST%\colmap-x64-windows-cuda.zip"
set "URL=https://github.com/colmap/colmap/releases/download/4.2.1/colmap-x64-windows-cuda.zip"
if exist "%DST%\_ok.txt" goto probe
echo downloading COLMAP 4.2.1 CUDA build, about 415 MB
curl.exe -L --fail --retry 8 --retry-delay 5 -C - -o "%ZIP%" "%URL%" >> "%LOG%" 2>&1
for %%A in ("%ZIP%") do set "SZ=%%~zA"
echo [%time%] size %SZ% >> "%LOG%"
if not "%SZ%"=="414666626" goto badsize
tar -xf "%ZIP%" -C "%DST%" >> "%LOG%" 2>&1
echo ok > "%DST%\_ok.txt"
:probe
set "CE="
for /f "delims=" %%F in ('dir /s /b "%DST%\colmap.exe" 2^>nul') do if not defined CE set "CE=%%F"
echo [%time%] colmap exe: %CE% >> "%LOG%"
if not defined CE goto fail
echo %CE% > "%DST%\colmap_path.txt"
"%CE%" help > "%DST%\help_main.txt" 2>&1
"%CE%" feature_extractor -h > "%DST%\help_feature_extractor.txt" 2>&1
"%CE%" sequential_matcher -h > "%DST%\help_sequential_matcher.txt" 2>&1
"%CE%" mapper -h > "%DST%\help_mapper.txt" 2>&1
"%CE%" global_mapper -h > "%DST%\help_global_mapper.txt" 2>&1
"%CE%" view_graph_calibrator -h > "%DST%\help_view_graph_calibrator.txt" 2>&1
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv > "%DST%\gpu.txt" 2>&1
echo [%time%] DONE >> "%LOG%"
echo DONE. You can close this window.
exit /b 0
:badsize
echo [%time%] SIZE MISMATCH, expected 414666626 >> "%LOG%"
echo download incomplete or wrong size; rerun this file to resume
exit /b 1
:fail
echo [%time%] FAILED >> "%LOG%"
exit /b 1
