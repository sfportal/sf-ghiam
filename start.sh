#!/usr/bin/env bash
# Khởi động app. Mở http://localhost:8765 trên máy này.
cd "$(dirname "$0")"
export HF_HUB_OFFLINE=1 HF_HUB_DISABLE_XET=1
exec .venv/bin/python server.py
