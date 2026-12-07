#!/bin/bash
# Daily Gitea dump for QuantGit. Runs as user git from quantgit-backup.service.
# Dumps contain secrets (app.ini, DB), so the directory is 0700 git:git.
set -euo pipefail
DEST=/var/backups/quantgit-dumps
KEEP=7
TS=$(date -u +%Y%m%dT%H%M%SZ)
umask 077
OUT="$DEST/quantgit-$TS.zip"
# Remove a partial dump if gitea dump fails.
trap 'rc=$?; [ $rc -ne 0 ] && rm -f "$OUT"; exit $rc' EXIT
# gitea dump fails when the repository root does not exist yet (no repos created).
REPO_ROOT=$(awk -F= '/^\[repository\]/{s=1;next} /^\[/{s=0} s && $1 ~ /^[ \t]*ROOT[ \t]*$/ {gsub(/^[ \t]+|[ \t]+$/,"",$2); print $2; exit}' /etc/gitea/app.ini)
REPO_ROOT=${REPO_ROOT:-/var/lib/gitea/data/gitea-repositories}
mkdir -p "$DEST" /var/lib/gitea/tmp "$REPO_ROOT"
# Drop leftover empty files from earlier failed runs.
find "$DEST" -maxdepth 1 -name 'quantgit-*.zip' -size 0 -delete
cd /var/lib/gitea
/usr/local/bin/gitea dump \
  --config /etc/gitea/app.ini \
  --work-path /var/lib/gitea \
  --tempdir /var/lib/gitea/tmp \
  --file "$OUT" \
  --type zip
[ -s "$OUT" ] || { echo "dump produced an empty file"; exit 1; }
# Keep the newest $KEEP dumps.
ls -1t "$DEST"/quantgit-*.zip 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"
