#!/bin/bash
# Scratch restore drill on the VM: load the newest dump into a throwaway Gitea work dir and
# query it with the real binary. Paths in the copied app.ini are rewritten so nothing touches
# /var/lib/gitea. Deletes the scratch dir on exit.
set -euo pipefail
umask 077
avail=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
echo "MemAvailable ${avail} MB"
[ "$avail" -ge 300 ] || { echo "SKIP: under 300 MB free"; exit 3; }
SRC=$(ls -1t /var/backups/quantgit-dumps/quantgit-*.zip | head -n1)
S=$(mktemp -d /var/tmp/qg-restore.XXXXXX)
trap 'rm -rf "$S"' EXIT
chown git:git "$S"; chmod 700 "$S"
sudo -u git python3 - "$SRC" "$S/dump" <<'PY'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
z.extractall(sys.argv[2], [n for n in z.namelist() if not n.startswith("data/queues/")])
PY
W="$S/work"
sudo -u git mkdir -p "$W/data" "$W/log"
[ -d "$S/dump/data" ] && sudo -u git cp -a "$S/dump/data/." "$W/data/"
[ -d "$S/dump/repos" ] && sudo -u git cp -a "$S/dump/repos" "$W/data/gitea-repositories"
[ -d "$S/dump/custom" ] && sudo -u git cp -a "$S/dump/custom" "$W/custom"
# The dump's data/ may carry a copy of gitea.db; restore from the SQL into an empty db.
rm -f "$W/data/gitea.db" "$W/data/gitea.db-wal" "$W/data/gitea.db-shm"
if ! sudo -u git sqlite3 -bail "$W/data/gitea.db" < "$S/dump/gitea-db.sql" 2> "$S/sqlite.err"; then
  echo "FAIL: sqlite load"; head -n 5 "$S/sqlite.err"; exit 1
fi
echo "sqlite load: ok"
sed "s#/var/lib/gitea#$W#g" "$S/dump/app.ini" > "$S/app.ini"
chown git:git "$S/app.ini"; chmod 600 "$S/app.ini"
if grep -q '/var/lib/gitea' "$S/app.ini"; then echo "FAIL: live path left in scratch ini"; exit 1; fi
echo "scratch db tables: $(sqlite3 "$W/data/gitea.db" "select count(*) from sqlite_master where type='table'")"
db_users=$(sqlite3 "$W/data/gitea.db" 'select count(*) from "user" where type=0')
db_repos=$(sqlite3 "$W/data/gitea.db" 'select count(*) from repository')
echo "scratch db: users=$db_users repos=$db_repos"
# Run the CLI as a transient service with the live Gitea paths read-only, so a path the sed
# above missed fails loudly instead of writing to production. Errors are shown, not dropped.
if ! out=$(systemd-run --pipe --wait --collect -q -p User=git -p Group=git -p MemoryMax=300M \
    -p ReadOnlyPaths=/var/lib/gitea -p ReadOnlyPaths=/etc/gitea \
    /usr/local/bin/gitea admin user list --config "$S/app.ini" --work-path "$W" \
    </dev/null 2> "$S/gitea.err"); then
  echo "FAIL: gitea admin user list"; head -n 5 "$S/gitea.err"; exit 1
fi
cli_users=$(printf '%s\n' "$out" | tail -n +2 | grep -c . || true)
echo "gitea admin user list (scratch): $cli_users users"
fsck_ok=0; fsck_bad=0
if [ -d "$W/data/gitea-repositories" ]; then
  while IFS= read -r r; do
    if sudo -u git git -C "$r" fsck --no-progress >/dev/null 2>&1; then fsck_ok=$((fsck_ok+1)); else fsck_bad=$((fsck_bad+1)); echo "fsck FAIL: ${r#$W/}"; fi
  done < <(find "$W/data/gitea-repositories" -mindepth 2 -maxdepth 2 -type d -name '*.git')
fi
echo "git fsck: ok=$fsck_ok bad=$fsck_bad"
[ "$cli_users" = "$db_users" ] && [ "$fsck_bad" = 0 ] && echo "RESTORE DRILL PASS" || { echo "RESTORE DRILL FAIL"; exit 1; }
