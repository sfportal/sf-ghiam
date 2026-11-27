#!/usr/bin/env bash
# Cài đặt một lần trên Mac hoặc Linux:  ./install.sh
set -e
cd "$(dirname "$0")"
if ! command -v ffmpeg >/dev/null; then
  echo "Cần cài ffmpeg trước:  Mac: brew install ffmpeg   |   Ubuntu: sudo apt install ffmpeg"; exit 1
fi
if command -v uv >/dev/null; then
  uv venv -q .venv --python 3.11 && uv pip install -q --python .venv/bin/python -r requirements.txt
else
  python3 -m venv .venv && .venv/bin/pip install -q --upgrade pip && .venv/bin/pip install -q -r requirements.txt
fi
.venv/bin/python download_models.py
