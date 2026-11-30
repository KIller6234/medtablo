#!/bin/sh
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js не знайдено. Встановіть його з https://nodejs.org (версія 18 або новіша)."
  exit 1
fi
node server.js
