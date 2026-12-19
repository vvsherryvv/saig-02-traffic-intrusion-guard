#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

export ULTRALYTICS_OFFLINE=1
export YOLO_OFFLINE=1

if [ -x ".venv/bin/uvicorn" ]; then
  UVICORN=".venv/bin/uvicorn"
elif [ -x "../crowd-risk-guard/.venv/bin/uvicorn" ]; then
  UVICORN="../crowd-risk-guard/.venv/bin/uvicorn"
else
  UVICORN="uvicorn"
fi

PORT="${PORT:-8020}"
echo "=========================================================="
echo "  步行街区车流统计与穿行风险识别辅助平台 (#02 · 本地离线版)"
echo "  访问地址: http://127.0.0.1:${PORT}"
echo "  合规声明: 100%本地离线 | 零人脸/号牌识别 | 人工复核提示制"
echo "=========================================================="

exec "${UVICORN}" backend.app.main:app --host 127.0.0.1 --port "${PORT}"
