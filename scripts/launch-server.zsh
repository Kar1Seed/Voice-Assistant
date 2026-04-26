#!/bin/zsh

PROJECT_DIR="/Users/kar1/Documents/旭来/语音助理"
LOG_FILE="${PROJECT_DIR}/data/server.log"

mkdir -p "${PROJECT_DIR}/data"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] launchd starting voice assistant" >> "${LOG_FILE}"
cd "${PROJECT_DIR}" || exit 78
exec /usr/local/bin/node "${PROJECT_DIR}/src/server.mjs"
