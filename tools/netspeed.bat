@echo off
rem Quick link-speed diagnostic. Safe to run while pass 1 downloads. Appends to experiments\E-001\logs\netspeed.log
cd /d "%~dp0.."
set "OUT=%CD%\experiments\E-001\logs\netspeed.log"
echo [%date% %time%] netspeed start >> "%OUT%"
curl.exe -L -s -r 0-30000000 -o NUL --max-time 60 -w "cloudflare_baseline http=%%{http_code} bytes=%%{size_download} Bps=%%{speed_download} secs=%%{time_total}\n" "https://speed.cloudflare.com/__down?bytes=30000000" >> "%OUT%" 2>&1
curl.exe -L -s -r 0-30000000 -o NUL --max-time 60 -w "hf_cdn_range http=%%{http_code} bytes=%%{size_download} Bps=%%{speed_download} secs=%%{time_total}\n" "https://huggingface.co/nvidia/C-RADIOv4-SO400M/resolve/c0457f5dc26ca145f954cd4fc5bb6114e5705ad8/model.safetensors" >> "%OUT%" 2>&1
echo [%date% %time%] netspeed end >> "%OUT%"
exit
