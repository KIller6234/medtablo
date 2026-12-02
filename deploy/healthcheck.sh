#!/usr/bin/env bash
# MedTablo health check. Uses the existing GET /api/health (apps/server/src/routes/health.ts):
# 200 {"status":"ok","db":"ok"} or 503 {"status":"degraded","db":"down"}.
# It only proves the process is alive and the database answers. The age of the last alert poll is
# not part of the endpoint yet (it will arrive with the alerts module), so this script says nothing about it.
#
# Usage: healthcheck.sh [--retries N] [--delay SEC] [URL]
#   URL defaults to http://127.0.0.1:3000/api/health (bypasses the proxy).
#   To check the whole chain domain -> proxy -> app pass https://<domain>/api/health.
# Exit code: 0 healthy, 1 not.
set -euo pipefail

retries=1
delay=2
url="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
while [ $# -gt 0 ]; do
  case "$1" in
    --retries) retries="${2:?}"; shift 2 ;;
    --delay) delay="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) url="$1"; shift ;;
  esac
done

for ((i = 1; i <= retries; i++)); do
  # No curl -f: we want to see and show a 503. Response = body, newline, status code.
  resp="$(curl -sS --max-time 5 -w '\n%{http_code}' "$url" 2>/dev/null || true)"
  code="${resp##*$'\n'}"
  body="${resp%$'\n'*}"
  if [ "$code" = "200" ] && [[ "$body" == *'"status":"ok"'* ]]; then
    echo "OK ($url): $body"
    exit 0
  fi
  echo "спроба $i/$retries: HTTP ${code:-000} ($url)" >&2
  if [ "$i" -lt "$retries" ]; then sleep "$delay"; fi
done
echo "НЕЗДОРОВИЙ: $url" >&2
exit 1
