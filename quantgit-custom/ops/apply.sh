#!/bin/bash
# QuantGit apply script. Runs on the VM as root:  sudo bash apply.sh BUNDLE.tgz [--check]
# Backs up app.ini, the custom dir and the Caddyfile, installs the bundle, restarts
# gitea, reloads caddy, verifies, and rolls back on failure. Once the backup exists,
# any failing command (ERR trap) also rolls back.
set -Eeuo pipefail

BUNDLE=${1:?usage: apply.sh BUNDLE.tgz [--check]}
MODE=${2:-apply}
INI=/etc/gitea/app.ini
INI_DIR=/etc/gitea
CUSTOM=/var/lib/gitea/custom
CADDYFILE=/etc/caddy/Caddyfile
TS=$(date -u +%Y%m%dT%H%M%SZ)
BK=/var/backups/quantgit/$TS
STAGE=$(mktemp -d /tmp/qg-stage.XXXXXX)
trap 'rm -rf "$STAGE"' EXIT

tar -xzf "$BUNDLE" -C "$STAGE"
find "$STAGE/ops" "$STAGE/conf" -type f -exec sed -i 's/\r$//' {} +

# Secrets never travel in the bundle. [mailer] PASSWD comes from a root-only file on
# the VM, read on every apply (rotate: rewrite the file, then deploy).
SMTP_PASS_FILE=/etc/quantgit/smtp-pass
SECRET_ARGS=()
# Gitea reads ENABLED with go-ini MustBool, so TRUE/True/1/yes/on also enable mail.
if awk '/^[[:space:]]*\[mailer\]/{f=1;next} /^[[:space:]]*\[/{f=0} f { l=tolower($0); if (l ~ /^[[:space:]]*enabled[[:space:]]*=[[:space:]]*(true|t|1|yes|y|on)[[:space:]]*$/) found=1 } END{exit !found}' \
    "$STAGE/conf/app.ini.fragment"; then
  [ -f "$SMTP_PASS_FILE" ] || { echo "mailer enabled but $SMTP_PASS_FILE is missing; refusing"; exit 1; }
  [ "$(stat -c '%u %a' "$SMTP_PASS_FILE")" = "0 600" ] \
    || { echo "$SMTP_PASS_FILE must be root-owned mode 600; refusing"; exit 1; }
  SECRET_ARGS=(--secret "mailer:PASSWD:$SMTP_PASS_FILE")
fi

python3 "$STAGE/ops/ini_merge.py" "$INI" "$STAGE/conf/app.ini.fragment" "$STAGE/app.ini.new" "${SECRET_ARGS[@]}"
# The user/auth/ templates under custom/ are full copies of Gitea $GITEA_EXPECTED files.
# A different binary would get stale templates, so refuse to run. Upgrading: see
# "Upgrading the QuantGit binary" in README.md.
# Checked against the binary systemd starts, and captured first: piping into grep -q
# under pipefail can fail on SIGPIPE.
GITEA_BIN=/usr/local/bin/gitea
GITEA_EXPECTED=28.4.0
gitea_ver=$("$GITEA_BIN" --version 2>/dev/null || true)
if [[ "$gitea_ver" != "gitea version $GITEA_EXPECTED "* ]]; then
  echo "overrides target Gitea $GITEA_EXPECTED; installed: ${gitea_ver:-unknown}"
  exit 1
fi
if [ -f "$STAGE/conf/Caddyfile" ]; then
  caddy validate --config "$STAGE/conf/Caddyfile" --adapter caddyfile >/dev/null 2>&1 \
    || { echo "Caddyfile does not validate"; exit 1; }
  diff -q "$CADDYFILE" "$STAGE/conf/Caddyfile" >/dev/null && echo "caddy: no changes" || echo "caddy: Caddyfile changes"
fi
if [ "$MODE" = "--check" ]; then
  echo "check mode: no changes applied"
  exit 0
fi

rollback() {
  trap - ERR INT TERM HUP
  trap '' PIPE  # keep going if the ssh session that started us is gone
  set +e
  echo "ROLLBACK: restoring $BK"
  cp -a "$BK/app.ini" "$INI"
  chmod "$(cat "$BK/ini_dir.mode")" "$INI_DIR"
  rm -rf "$CUSTOM.new"
  if [ -d "$CUSTOM.old" ]; then
    rm -rf "$CUSTOM"
    mv "$CUSTOM.old" "$CUSTOM"
  fi
  if [ -f "$BK/Caddyfile" ] && ! cmp -s "$BK/Caddyfile" "$CADDYFILE"; then
    cp -a "$BK/Caddyfile" "$CADDYFILE"
    systemctl reload caddy
  fi
  systemctl restart gitea
  exit 1
}

# 1. Backup. A run interrupted between the two mv calls in step 2 leaves custom.old
#    as the only live copy, so put it back first. Other stale swap dirs are removed,
#    so a rollback can never restore them.
if [ ! -d "$CUSTOM" ] && [ -d "$CUSTOM.old" ]; then mv "$CUSTOM.old" "$CUSTOM"; fi
rm -rf "$CUSTOM.new" "$CUSTOM.old"
install -d -m 700 /var/backups/quantgit "$BK"
cp -a "$INI" "$BK/app.ini"
stat -c '%a' "$INI_DIR" > "$BK/ini_dir.mode"
tar -czf "$BK/custom.tgz" -C /var/lib/gitea custom
cp -a "$CADDYFILE" "$BK/Caddyfile"
echo "backup: $BK"
trap 'echo "failed at line $LINENO: $BASH_COMMAND"; rollback' ERR
# A dropped ssh session (HUP) or Ctrl-C does not fire ERR; roll back for those too.
trap 'echo "interrupted"; rollback' INT TERM HUP

# 2. Custom dir: build new tree, then swap
cp -a "$STAGE/custom" "$CUSTOM.new"
chown -R git:git "$CUSTOM.new"
find "$CUSTOM.new" -type d -exec chmod 750 {} +
find "$CUSTOM.new" -type f -exec chmod 640 {} +
mv "$CUSTOM" "$CUSTOM.old"
mv "$CUSTOM.new" "$CUSTOM"

# 3. app.ini: read-only for gitea once installed (root:git 640, dir 750), as the
#    Gitea install docs recommend. All generated secrets already exist in app.ini.
install -o root -g git -m 640 "$STAGE/app.ini.new" "$INI"
chown root:git "$INI_DIR"
chmod 750 "$INI_DIR"

# 4. Ops scripts and timers
install -o root -g root -m 755 "$STAGE/ops/quantgit-health.sh" /usr/local/sbin/quantgit-health.sh
install -o root -g root -m 755 "$STAGE/ops/quantgit-backup.sh" /usr/local/sbin/quantgit-backup.sh
install -o root -g root -m 755 "$STAGE/ops/quantid-auth-source.sh" /usr/local/sbin/quantid-auth-source.sh
install -o root -g root -m 755 "$STAGE/ops/upgrade-quantgit-oidc.sh" /usr/local/sbin/upgrade-quantgit-oidc.sh
install -d -o git -g git -m 700 /var/backups/quantgit-dumps
for u in quantgit-health.service quantgit-health.timer quantgit-backup.service quantgit-backup.timer; do
  install -o root -g root -m 644 "$STAGE/ops/systemd/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --now quantgit-health.timer quantgit-backup.timer >/dev/null 2>&1

# 5. Caddy (git host only)
if [ -f "$STAGE/conf/Caddyfile" ] && ! cmp -s "$STAGE/conf/Caddyfile" "$CADDYFILE"; then
  install -o root -g root -m 644 "$STAGE/conf/Caddyfile" "$CADDYFILE"
  systemctl reload caddy
fi

# 6. Restart and verify
systemctl restart gitea
ok=0
for _ in $(seq 1 30); do
  sleep 2
  if [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:3000/api/healthz || true)" = "200" ]; then ok=1; break; fi
done
[ "$ok" = 1 ] || { echo "healthz did not return 200"; rollback; }
page=$(curl -s -m 10 http://127.0.0.1:3000/user/login || true)
code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/user/login || true)
css=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/assets/css/quantgit.css || true)
echo "login=$code css=$css"
[ "$code" = "200" ] || rollback
[ "$css" = "200" ] || rollback
grep -q 'qg-auth' <<<"$page" || { echo "custom sign-in template not active"; rollback; }
grep -q 'signin-passkey' <<<"$page" || { echo "passkey link missing"; rollback; }
# Branding: QuantGit theme active, no upstream Gitea footer, help links or marketing copy.
home=$(curl -s -m 10 http://127.0.0.1:3000/ || true)
theme=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3000/assets/css/theme-quantgit-auto.css || true)
echo "theme_css=$theme"
[ "$theme" = "200" ] || rollback
for p in "$page" "$home"; do
  grep -q 'data-theme="quantgit-' <<<"$p" || { echo "QuantGit theme not active"; rollback; }
  if grep -qiE 'Powered by Gitea|docs\.gitea\.com|about\.gitea\.com|gitea\.dev' <<<"$p"; then
    echo "upstream Gitea branding still visible"; rollback
  fi
done
# Through caddy on loopback (origin cert is a Cloudflare origin cert, so -k).
edge=$(curl -sk -o /dev/null -m 10 -w '%{http_code}' --resolve git.quantrinity.in:443:127.0.0.1 \
  https://git.quantrinity.in/api/healthz || true)
echo "caddy=$edge"
[ "$edge" = "200" ] || rollback

trap - ERR INT TERM HUP
rm -rf "$CUSTOM.old"
# Keep the 10 newest pre-change backups.
ls -1dt /var/backups/quantgit/*/ 2>/dev/null | tail -n +11 | xargs -r rm -rf
echo "apply ok ($TS)"
