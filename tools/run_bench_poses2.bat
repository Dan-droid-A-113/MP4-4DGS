@echo off
if /i "%~1"=="child" goto child
start "bench poses2" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "PYTHONUNBUFFERED=1"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%CD%\out" mkdir "%CD%\out"
if not exist "%CD%\jobs\_bench" mkdir "%CD%\jobs\_bench"
echo running> "%CD%\out\_run.flag"
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%CD%\tools\keep_awake.ps1" -Flag "%CD%\out\_run.flag"
set "O=%CD%\jobs\_probe\caps.txt"
echo ---pycolmap > "%O%"
"%CD%\gs-env\Scripts\python.exe" tools\probe_caps.py >> "%O%" 2>&1
echo ---toolchain >> "%O%"
for %%T in (nvcc cl rustc cargo cmake git ninja) do (where %%T >> "%O%" 2>&1)
echo ---vs >> "%O%"
if exist "%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" ("%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath >> "%O%" 2>&1) else (echo no vswhere >> "%O%")
if exist "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA" (dir /b "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA" >> "%O%" 2>&1) else (echo no CUDA toolkit dir >> "%O%")
echo ---done >> "%O%"
"%CD%\gs-env\Scripts\python.exe" tools\bench_poses2.py %* >> "%CD%\jobs\_bench\poses2.log" 2>&1
del "%CD%\out\_run.flag" >nul 2>&1
echo BENCH FINISHED. See jobs\_bench\poses2.md
exit /b 0
