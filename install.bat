@echo off
rem Cai dat mot lan tren Windows: bam dup file nay. Can Python 3.10+ va ffmpeg (winget install ffmpeg).
cd /d %~dp0
where ffmpeg >nul 2>nul || (echo Can cai ffmpeg truoc: mo PowerShell, go: winget install ffmpeg & pause & exit /b 1)
python -m venv .venv || (echo Can cai Python 3.10+ tu python.org & pause & exit /b 1)
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python download_models.py
pause
