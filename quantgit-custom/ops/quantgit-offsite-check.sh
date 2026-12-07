#!/bin/bash
# Hourly off-VM backup check. Fails (unit shows as failed, message in the journal) when
# latest.txt cannot be read, the newest upload is older than 48 h, or the PARs expire
# within 30 days. Reads latest.txt through a read-only PAR; the URL is passed via -K.
set -uo pipefail
ENV=/etc/quantgit/offsite.env
[ -r "$ENV" ] || exit 0
# shellcheck source=/dev/null
. "$ENV"
now=$(date +%s)
rc=0
if [ -n "${PAR_EXPIRES_EPOCH:-}" ] && [ $((PAR_EXPIRES_EPOCH - now)) -lt 2592000 ]; then
  echo "WARN offsite: PARs expire in $(((PAR_EXPIRES_EPOCH - now) / 86400)) days; renew them"
  rc=1
fi
body=$(curl -sS --fail -m 30 -K <(printf 'url = "%s"\n' "$STATUS_READ_PAR")) \
  || { echo "WARN offsite: cannot read latest.txt (PAR expired or network down)"; exit 1; }
ts=$(printf '%s\n' "$body" | sed -n 's/^uploaded_epoch=\([0-9][0-9]*\)$/\1/p')
[ -n "$ts" ] || { echo "WARN offsite: latest.txt has no uploaded_epoch"; exit 1; }
age=$((now - ts))
if [ "$age" -gt 172800 ]; then
  echo "WARN offsite: newest off-VM backup is $((age / 3600)) h old"
  exit 1
fi
echo "offsite ok: newest upload $((age / 3600)) h ago"
exit "$rc"
