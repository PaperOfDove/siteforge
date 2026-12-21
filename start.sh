#!/usr/bin/env sh
# SiteForge · 织站工坊 启动脚本（macOS / Linux）
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[SiteForge] 未找到 Node.js，请先安装 18.17 或更高版本：https://nodejs.org/zh-cn"
  exit 1
fi

exec node server.mjs
