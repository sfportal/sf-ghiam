#!/bin/zsh
# Mac: bấm đúp file này để mở app
cd "$(dirname "$0")"
if ! lsof -ti :8765 >/dev/null; then
  ./start.sh &
  sleep 4
fi
open "http://localhost:8765"
wait
