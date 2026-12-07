#!/bin/bash
# QuantGit off-VM backup. Runs as root from quantgit-offsite.service after the daily dump.
# Encrypts the newest gitea dump (AES-256-CBC, key passed by file), adds an HMAC over
# "<object name>\n" + ciphertext (encrypt-then-MAC; the name binding stops an old object
# being replayed under a new name), uploads both through a write-only PAR, then rewrites
# latest.txt in the status bucket. PAR URLs never appear in argv (curl reads them via -K).
set -euo pipefail
umask 077
CONF=/etc/quantgit
DUMPS=${QG_DUMPS:-/var/backups/quantgit-dumps}   # overrides are for the install self-test only
STATE=${QG_STATE:-/var/lib/quantgit-offsite}
# shellcheck source=/dev/null
. "$CONF/offsite.env"   # WRITE_PAR, STATUS_WRITE_PAR, STATUS_READ_PAR, PAR_EXPIRES_EPOCH
: "${WRITE_PAR:?}" "${STATUS_WRITE_PAR:?}"

SRC=$(ls -1t "$DUMPS"/quantgit-*.zip 2>/dev/null | head -n 1 || true)
[ -n "$SRC" ] || { echo "no dump in $DUMPS"; exit 1; }
NAME="$(basename "$SRC").enc"
# A stale dump means the daily dump failed. Check this before the "already uploaded" skip:
# otherwise a run whose newest dump was already uploaded exits 0 forever and this unit never
# shows the missed dumps (only the 48 h latest.txt check would).
age=$(( $(date +%s) - $(stat -c %Y "$SRC") ))
[ "$age" -lt 108000 ] || { echo "newest dump is $((age / 3600)) h old; not uploading"; exit 1; }
mkdir -p "$STATE"
if [ "$(cat "$STATE/last" 2>/dev/null || true)" = "$NAME" ]; then
  echo "already uploaded: $NAME"
  exit 0
fi

TMP=$(mktemp -d /var/tmp/qg-offsite.XXXXXX)
trap 'rm -rf "$TMP"' EXIT
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$CONF/offsite.key" \
  -in "$SRC" -out "$TMP/$NAME"
python3 - "$CONF/offsite.mac.key" "$NAME" "$TMP/$NAME" > "$TMP/$NAME.hmac" <<'PY'
import hashlib, hmac, sys
key = bytes.fromhex(open(sys.argv[1]).read().strip())
h = hmac.new(key, (sys.argv[2] + "\n").encode(), hashlib.sha256)
with open(sys.argv[3], "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
print(h.hexdigest())
PY

put() {  # put FILE URL
  curl -sS --fail --retry 3 --retry-delay 10 -m 600 -o /dev/null -T "$1" -K <(printf 'url = "%s"\n' "$2")
}
put "$TMP/$NAME" "$WRITE_PAR$NAME"
put "$TMP/$NAME.hmac" "$WRITE_PAR$NAME.hmac"
bytes=$(stat -c %s "$TMP/$NAME")
now=$(date +%s)
printf 'object=%s\nbytes=%s\nuploaded_epoch=%s\nuploaded_utc=%s\n' \
  "$NAME" "$bytes" "$now" "$(date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ)" > "$TMP/latest.txt"
put "$TMP/latest.txt" "$STATUS_WRITE_PAR"
echo "$NAME" > "$STATE/last"
echo "offsite ok: $NAME ($bytes bytes)"
