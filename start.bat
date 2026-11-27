@echo off
rem Khoi dong app. Mo http://localhost:8765 tren may nay.
cd /d %~dp0
set HF_HUB_OFFLINE=1
set HF_HUB_DISABLE_XET=1
start "" http://localhost:8765
.venv\Scripts\python server.py
