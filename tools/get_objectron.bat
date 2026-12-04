@echo off
if /i "%~1"=="child" goto child
start "objectron download" cmd /k call "%~f0" child
exit /b
:child
set "HERE=%~dp0"
shift
cd /d "%HERE%.."
set "D=%CD%\data\objectron"
if not exist "%D%\cup_b1_0" mkdir "%D%\cup_b1_0"
if not exist "%D%\cup_b1_0\video.MOV" curl.exe -L -f -sS -o "%D%\cup_b1_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/cup/batch-1/0/video.MOV" && move /y "%D%\cup_b1_0\video.MOV.part" "%D%\cup_b1_0\video.MOV" >nul
if not exist "%D%\cup_b1_0" mkdir "%D%\cup_b1_0"
if not exist "%D%\cup_b1_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\cup_b1_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/cup/batch-1/0/geometry.pbdata" && move /y "%D%\cup_b1_0\geometry.pbdata.part" "%D%\cup_b1_0\geometry.pbdata" >nul
if not exist "%D%\cup_b1_1" mkdir "%D%\cup_b1_1"
if not exist "%D%\cup_b1_1\video.MOV" curl.exe -L -f -sS -o "%D%\cup_b1_1\video.MOV.part" "https://storage.googleapis.com/objectron/videos/cup/batch-1/1/video.MOV" && move /y "%D%\cup_b1_1\video.MOV.part" "%D%\cup_b1_1\video.MOV" >nul
if not exist "%D%\cup_b1_1" mkdir "%D%\cup_b1_1"
if not exist "%D%\cup_b1_1\geometry.pbdata" curl.exe -L -f -sS -o "%D%\cup_b1_1\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/cup/batch-1/1/geometry.pbdata" && move /y "%D%\cup_b1_1\geometry.pbdata.part" "%D%\cup_b1_1\geometry.pbdata" >nul
if not exist "%D%\shoe_b1_0" mkdir "%D%\shoe_b1_0"
if not exist "%D%\shoe_b1_0\video.MOV" curl.exe -L -f -sS -o "%D%\shoe_b1_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/shoe/batch-1/0/video.MOV" && move /y "%D%\shoe_b1_0\video.MOV.part" "%D%\shoe_b1_0\video.MOV" >nul
if not exist "%D%\shoe_b1_0" mkdir "%D%\shoe_b1_0"
if not exist "%D%\shoe_b1_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\shoe_b1_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/shoe/batch-1/0/geometry.pbdata" && move /y "%D%\shoe_b1_0\geometry.pbdata.part" "%D%\shoe_b1_0\geometry.pbdata" >nul
if not exist "%D%\shoe_b1_1" mkdir "%D%\shoe_b1_1"
if not exist "%D%\shoe_b1_1\video.MOV" curl.exe -L -f -sS -o "%D%\shoe_b1_1\video.MOV.part" "https://storage.googleapis.com/objectron/videos/shoe/batch-1/1/video.MOV" && move /y "%D%\shoe_b1_1\video.MOV.part" "%D%\shoe_b1_1\video.MOV" >nul
if not exist "%D%\shoe_b1_1" mkdir "%D%\shoe_b1_1"
if not exist "%D%\shoe_b1_1\geometry.pbdata" curl.exe -L -f -sS -o "%D%\shoe_b1_1\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/shoe/batch-1/1/geometry.pbdata" && move /y "%D%\shoe_b1_1\geometry.pbdata.part" "%D%\shoe_b1_1\geometry.pbdata" >nul
if not exist "%D%\chair_b1_0" mkdir "%D%\chair_b1_0"
if not exist "%D%\chair_b1_0\video.MOV" curl.exe -L -f -sS -o "%D%\chair_b1_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/chair/batch-1/0/video.MOV" && move /y "%D%\chair_b1_0\video.MOV.part" "%D%\chair_b1_0\video.MOV" >nul
if not exist "%D%\chair_b1_0" mkdir "%D%\chair_b1_0"
if not exist "%D%\chair_b1_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\chair_b1_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/chair/batch-1/0/geometry.pbdata" && move /y "%D%\chair_b1_0\geometry.pbdata.part" "%D%\chair_b1_0\geometry.pbdata" >nul
if not exist "%D%\chair_b10_0" mkdir "%D%\chair_b10_0"
if not exist "%D%\chair_b10_0\video.MOV" curl.exe -L -f -sS -o "%D%\chair_b10_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/chair/batch-10/0/video.MOV" && move /y "%D%\chair_b10_0\video.MOV.part" "%D%\chair_b10_0\video.MOV" >nul
if not exist "%D%\chair_b10_0" mkdir "%D%\chair_b10_0"
if not exist "%D%\chair_b10_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\chair_b10_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/chair/batch-10/0/geometry.pbdata" && move /y "%D%\chair_b10_0\geometry.pbdata.part" "%D%\chair_b10_0\geometry.pbdata" >nul
if not exist "%D%\bottle_b1_0" mkdir "%D%\bottle_b1_0"
if not exist "%D%\bottle_b1_0\video.MOV" curl.exe -L -f -sS -o "%D%\bottle_b1_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/bottle/batch-1/0/video.MOV" && move /y "%D%\bottle_b1_0\video.MOV.part" "%D%\bottle_b1_0\video.MOV" >nul
if not exist "%D%\bottle_b1_0" mkdir "%D%\bottle_b1_0"
if not exist "%D%\bottle_b1_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\bottle_b1_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/bottle/batch-1/0/geometry.pbdata" && move /y "%D%\bottle_b1_0\geometry.pbdata.part" "%D%\bottle_b1_0\geometry.pbdata" >nul
if not exist "%D%\bottle_b1_1" mkdir "%D%\bottle_b1_1"
if not exist "%D%\bottle_b1_1\video.MOV" curl.exe -L -f -sS -o "%D%\bottle_b1_1\video.MOV.part" "https://storage.googleapis.com/objectron/videos/bottle/batch-1/1/video.MOV" && move /y "%D%\bottle_b1_1\video.MOV.part" "%D%\bottle_b1_1\video.MOV" >nul
if not exist "%D%\bottle_b1_1" mkdir "%D%\bottle_b1_1"
if not exist "%D%\bottle_b1_1\geometry.pbdata" curl.exe -L -f -sS -o "%D%\bottle_b1_1\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/bottle/batch-1/1/geometry.pbdata" && move /y "%D%\bottle_b1_1\geometry.pbdata.part" "%D%\bottle_b1_1\geometry.pbdata" >nul
if not exist "%D%\book_b1_0" mkdir "%D%\book_b1_0"
if not exist "%D%\book_b1_0\video.MOV" curl.exe -L -f -sS -o "%D%\book_b1_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/book/batch-1/0/video.MOV" && move /y "%D%\book_b1_0\video.MOV.part" "%D%\book_b1_0\video.MOV" >nul
if not exist "%D%\book_b1_0" mkdir "%D%\book_b1_0"
if not exist "%D%\book_b1_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\book_b1_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/book/batch-1/0/geometry.pbdata" && move /y "%D%\book_b1_0\geometry.pbdata.part" "%D%\book_b1_0\geometry.pbdata" >nul
if not exist "%D%\book_b1_1" mkdir "%D%\book_b1_1"
if not exist "%D%\book_b1_1\video.MOV" curl.exe -L -f -sS -o "%D%\book_b1_1\video.MOV.part" "https://storage.googleapis.com/objectron/videos/book/batch-1/1/video.MOV" && move /y "%D%\book_b1_1\video.MOV.part" "%D%\book_b1_1\video.MOV" >nul
if not exist "%D%\book_b1_1" mkdir "%D%\book_b1_1"
if not exist "%D%\book_b1_1\geometry.pbdata" curl.exe -L -f -sS -o "%D%\book_b1_1\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/book/batch-1/1/geometry.pbdata" && move /y "%D%\book_b1_1\geometry.pbdata.part" "%D%\book_b1_1\geometry.pbdata" >nul
if not exist "%D%\laptop_b1_0" mkdir "%D%\laptop_b1_0"
if not exist "%D%\laptop_b1_0\video.MOV" curl.exe -L -f -sS -o "%D%\laptop_b1_0\video.MOV.part" "https://storage.googleapis.com/objectron/videos/laptop/batch-1/0/video.MOV" && move /y "%D%\laptop_b1_0\video.MOV.part" "%D%\laptop_b1_0\video.MOV" >nul
if not exist "%D%\laptop_b1_0" mkdir "%D%\laptop_b1_0"
if not exist "%D%\laptop_b1_0\geometry.pbdata" curl.exe -L -f -sS -o "%D%\laptop_b1_0\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/laptop/batch-1/0/geometry.pbdata" && move /y "%D%\laptop_b1_0\geometry.pbdata.part" "%D%\laptop_b1_0\geometry.pbdata" >nul
if not exist "%D%\laptop_b1_1" mkdir "%D%\laptop_b1_1"
if not exist "%D%\laptop_b1_1\video.MOV" curl.exe -L -f -sS -o "%D%\laptop_b1_1\video.MOV.part" "https://storage.googleapis.com/objectron/videos/laptop/batch-1/1/video.MOV" && move /y "%D%\laptop_b1_1\video.MOV.part" "%D%\laptop_b1_1\video.MOV" >nul
if not exist "%D%\laptop_b1_1" mkdir "%D%\laptop_b1_1"
if not exist "%D%\laptop_b1_1\geometry.pbdata" curl.exe -L -f -sS -o "%D%\laptop_b1_1\geometry.pbdata.part" "https://storage.googleapis.com/objectron/videos/laptop/batch-1/1/geometry.pbdata" && move /y "%D%\laptop_b1_1\geometry.pbdata.part" "%D%\laptop_b1_1\geometry.pbdata" >nul
"%CD%\gs-env\Scripts\python.exe" tools\objectron_verify.py > "%D%\verify.txt" 2>&1
type "%D%\verify.txt"
echo DOWNLOAD DONE
exit /b 0
