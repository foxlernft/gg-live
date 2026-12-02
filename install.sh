#!/usr/bin/env bash
# GG Live Markets — установка на сервер (devnet). Повторный запуск безопасен.
set -euo pipefail
echo "Сервер: $(hostname)"
read -r -p "Ставим GG Live Markets на ЭТОТ сервер в $(pwd)? [y/N] " ok </dev/tty
[[ "$ok" == "y" || "$ok" == "Y" ]] || { echo "Отмена"; exit 1; }

command -v node >/dev/null || { echo "Нужен Node.js 20+ (node не найден)"; exit 1; }
major=$(node -p 'process.versions.node.split(".")[0]')
(( major >= 20 )) || { echo "Нужен Node.js 20+, сейчас $(node -v)"; exit 1; }

npm ci --no-audit --no-fund 2>/dev/null || npm install --no-audit --no-fund
npm test
npx tsx scripts/offline-check.ts
npm run wallet
echo
echo "Готово. Дальше: npm run faucet  →  npm run smoke  →  npm run bot"
