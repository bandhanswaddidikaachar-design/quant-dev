#!/bin/bash
# QuantGit health check. Restarts gitea after 3 consecutive failed checks of /api/healthz.
set -u
STATE=/run/quantgit-health
mkdir -p "$STATE"
F="$STATE/fails"
code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/api/healthz || echo 000)
if [ "$code" = "200" ]; then
  echo 0 > "$F"
  exit 0
fi
n=$(( $(cat "$F" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$F"
echo "healthz returned $code (consecutive failures: $n)"
if [ "$n" -ge 3 ]; then
  echo "restarting gitea"
  systemctl restart gitea
  echo 0 > "$F"
fi
