#!/bin/bash
# QuantGit apply script. Runs on the VM as root:  sudo bash apply.sh BUNDLE.tgz [--check]
# Backs up app.ini and the custom dir, installs the bundle, restarts gitea,
# verifies the sign-in page, and rolls back on failure.
set -euo pipefail

BUNDLE=${1:?usage: apply.sh BUNDLE.tgz [--check]}
MODE=${2:-apply}
GITEA=/usr/local/bin/gitea
INI=/etc/gitea/app.ini
CUSTOM=/var/lib/gitea/custom
TS=$(date -u +%Y%m%dT%H%M%SZ)
BK=/var/backups/quantgit/$TS
STAGE=$(mktemp -d /tmp/qg-stage.XXXXXX)
trap 'rm -rf "$STAGE"' EXIT

tar -xzf "$BUNDLE" -C "$STAGE"
find "$STAGE/ops" "$STAGE/conf" -type f -exec sed -i 's/\r$//' {} +

python3 "$STAGE/ops/ini_merge.py" "$INI" "$STAGE/conf/app.ini.fragment" "$STAGE/app.ini.new"
if [ "$MODE" = "--check" ]; then
  echo "check mode: no changes applied"
  exit 0
fi

# 1. Backup
install -d -m 700 /var/backups/quantgit "$BK"
cp -a "$INI" "$BK/app.ini"
tar -czf "$BK/custom.tgz" -C /var/lib/gitea custom
echo "backup: $BK"

rollback() {
  echo "ROLLBACK: restoring $BK"
  cp -a "$BK/app.ini" "$INI"
  if [ -d "$CUSTOM.old" ]; then
    rm -rf "$CUSTOM"
    mv "$CUSTOM.old" "$CUSTOM"
  fi
  systemctl restart gitea || true
  exit 1
}

# 2. Custom dir: build new tree, then swap
rm -rf "$CUSTOM.new" "$CUSTOM.old"
cp -a "$STAGE/custom" "$CUSTOM.new"
chown -R git:git "$CUSTOM.new"
find "$CUSTOM.new" -type d -exec chmod 750 {} +
find "$CUSTOM.new" -type f -exec chmod 640 {} +
mv "$CUSTOM" "$CUSTOM.old"
mv "$CUSTOM.new" "$CUSTOM"

# 3. app.ini (keep root:git 660)
install -o root -g git -m 660 "$STAGE/app.ini.new" "$INI"

# 4. Ops scripts and timers
install -o root -g root -m 755 "$STAGE/ops/quantgit-health.sh" /usr/local/sbin/quantgit-health.sh
install -o root -g root -m 755 "$STAGE/ops/quantgit-backup.sh" /usr/local/sbin/quantgit-backup.sh
install -d -o git -g git -m 700 /var/backups/quantgit-dumps
for u in quantgit-health.service quantgit-health.timer quantgit-backup.service quantgit-backup.timer; do
  install -o root -g root -m 644 "$STAGE/ops/systemd/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --now quantgit-health.timer quantgit-backup.timer >/dev/null 2>&1

# 5. Restart and verify
systemctl restart gitea
ok=0
for _ in $(seq 1 30); do
  sleep 2
  if [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:3000/api/healthz)" = "200" ]; then ok=1; break; fi
done
[ "$ok" = 1 ] || { echo "healthz did not return 200"; rollback; }
page=$(curl -s -m 10 http://127.0.0.1:3000/user/login)
code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/user/login)
css=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/assets/css/quantgit.css)
echo "login=$code css=$css"
[ "$code" = "200" ] || rollback
[ "$css" = "200" ] || rollback
echo "$page" | grep -q 'qg-auth' || { echo "custom sign-in template not active"; rollback; }
echo "$page" | grep -q 'signin-passkey' || { echo "passkey link missing"; rollback; }

rm -rf "$CUSTOM.old"
# Keep the 10 newest pre-change backups.
ls -1dt /var/backups/quantgit/*/ 2>/dev/null | tail -n +11 | xargs -r rm -rf
echo "apply ok ($TS)"
