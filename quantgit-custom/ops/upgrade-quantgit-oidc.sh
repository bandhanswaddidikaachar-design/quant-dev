#!/bin/bash
# QuantGit Wave 47: migrate Gitea login_source id=1 from QuantMail to QuantID (OIDC).
#
# Updates the existing OAuth2/OpenIDConnect auth source in place, preserving Provider,
# ClientID, OpenIDConnectAutoDiscoveryURL and every other unrelated cfg key:
#   name                = QuantID
#   cfg.IconURL         = https://git.quantrinity.in/assets/img/quantid.svg
#   cfg.Scopes          = ["openid","email","profile","offline_access"]
#   cfg.FullNameClaimName = name
#   cfg.GroupClaimName  = groups
#   cfg.AdminGroup      = quant-admins
#   cfg.ClientSecret    = $QUANTID_QUANTGIT_SECRET (always read from env, never printed)
#
# Usage (run on the QuantGit VM as root, after the Wave 47 templates are deployed):
#   sudo QUANTID_QUANTGIT_SECRET='<new client secret>' bash upgrade-quantgit-oidc.sh
#   sudo DRY_RUN=1 QUANTID_QUANTGIT_SECRET='<new client secret>' bash upgrade-quantgit-oidc.sh
# Optional overrides:
#   GITEA_DB=/var/lib/gitea/data/gitea.db   (default: detected from /etc/gitea/app.ini)
#
# Idempotent: validates the schema/type, backs up the SQLite DB with
# `sqlite3 "$DB" ".backup '...'"` to /var/backups/quantgit/wave47/<UTC timestamp>/gitea.db,
# verifies PRAGMA integrity_check, then updates cfg in a single transaction. If every
# desired value (including the secret) already matches, it skips the DB write.
# DRY_RUN=1 only validates and prints planned changes: no backup and no DB write.
#
# Secrets: the new secret is read from the environment, passed to python3 via the same
# environment, and never echoed or placed in argv. Only key names are printed.
#
# Rollback (replace <timestamp> with the backup path printed by this script):
#   sudo install -o git -g git -m 644 /var/backups/quantgit/wave47/<timestamp>/gitea.db \
#     /var/lib/gitea/data/gitea.db
#   sudo systemctl restart gitea
#
# After a successful apply, restart gitea so goth reloads the provider:
#   sudo systemctl restart gitea

set -euo pipefail
umask 077

DRY_RUN=${DRY_RUN:-0}
SECRET=${QUANTID_QUANTGIT_SECRET:-}
if [ -z "$SECRET" ]; then
  echo "ERROR: QUANTID_QUANTGIT_SECRET is required (QuantID client secret for QuantGit)" >&2
  exit 1
fi
if [ "${#SECRET}" -lt 32 ]; then
  echo "ERROR: QUANTID_QUANTGIT_SECRET must be at least 32 characters" >&2
  exit 1
fi
export QUANTID_QUANTGIT_SECRET="$SECRET"
unset SECRET

# Detect the SQLite DB: GITEA_DB override, known default, then [database] PATH in app.ini.
GITEA_DB=${GITEA_DB:-}
if [ -z "$GITEA_DB" ] && [ -f /var/lib/gitea/data/gitea.db ]; then
  GITEA_DB=/var/lib/gitea/data/gitea.db
fi
if [ -z "$GITEA_DB" ] && [ -r /etc/gitea/app.ini ]; then
  GITEA_DB=$(python3 - <<'PY'
import configparser
p = configparser.ConfigParser(interpolation=None)
try:
    p.read('/etc/gitea/app.ini')
    print(p.get('database', 'PATH', fallback='').strip().strip('"'))
except Exception:
    print('')
PY
)
fi
if [ -z "$GITEA_DB" ] || [ ! -f "$GITEA_DB" ]; then
  echo "ERROR: Gitea SQLite database not found; set GITEA_DB=/path/to/gitea.db" >&2
  exit 1
fi

command -v python3 >/dev/null 2>&1 || { echo "ERROR: python3 is required" >&2; exit 1; }
if [ "$DRY_RUN" != "1" ]; then
  command -v sqlite3 >/dev/null 2>&1 || { echo "ERROR: sqlite3 CLI is required for the backup" >&2; exit 1; }
  if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: run as root for a real migration (or set DRY_RUN=1)" >&2
    exit 1
  fi
fi

py_run() {
  python3 - "$GITEA_DB" "$1" <<'PY'
import json
import os
import sqlite3
import sys
import time

db_path = sys.argv[1]
mode = sys.argv[2]  # validate | dryrun | apply
read_only = mode in ('validate', 'dryrun')

secret = os.environ.get('QUANTID_QUANTGIT_SECRET', '')
if len(secret) < 32:
    print('ERROR: QUANTID_QUANTGIT_SECRET is missing or shorter than 32 characters', file=sys.stderr)
    sys.exit(1)


def fail(msg):
    print('ERROR: ' + msg, file=sys.stderr)
    sys.exit(1)


if read_only:
    con = sqlite3.connect('file:' + db_path + '?mode=ro', uri=True, timeout=30)
else:
    con = sqlite3.connect(db_path, timeout=30)
con.execute('PRAGMA busy_timeout = 30000')
cur = con.cursor()

try:
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='login_source'")
    if not cur.fetchone():
        fail('login_source table missing in ' + db_path)
    columns = {row[1] for row in cur.execute('PRAGMA table_info(login_source)')}
    required = {'id', 'type', 'name', 'cfg'}
    if not required.issubset(columns):
        fail('login_source schema mismatch; missing columns: ' + ', '.join(sorted(required - columns)))

    if not read_only:
        cur.execute('BEGIN IMMEDIATE')

    cur.execute('SELECT type, name, cfg FROM login_source WHERE id = 1')
    row = cur.fetchone()
    if not row:
        fail('login_source id=1 not found')

    type_val, old_name, cfg_raw = row
    if type_val != 6:
        fail('login_source id=1 has type %r, expected 6 (OAuth2/OpenIDConnect); refusing to modify' % (type_val,))
    try:
        cfg = json.loads(cfg_raw) if cfg_raw else {}
    except Exception as exc:
        fail('login_source id=1 cfg is not valid JSON: %s' % exc)
    if not isinstance(cfg, dict):
        fail('login_source id=1 cfg is not a JSON object')
    if cfg.get('Provider') != 'openidConnect':
        fail('login_source id=1 Provider is %r, expected openidConnect; refusing to modify' % (cfg.get('Provider'),))
    if not cfg.get('ClientID'):
        fail('login_source id=1 has no ClientID; refusing to modify')

    if mode == 'validate':
        print('validation ok: login_source id=1 name=%s type=%s provider=%s client_id=%s' % (
            old_name, type_val, cfg.get('Provider'), cfg.get('ClientID')))
        con.close()
        sys.exit(0)

    desired = {
        'IconURL': 'https://git.quantrinity.in/assets/img/quantid.svg',
        'Scopes': ['openid', 'email', 'profile', 'offline_access'],
        'FullNameClaimName': 'name',
        'GroupClaimName': 'groups',
        'AdminGroup': 'quant-admins',
        'ClientSecret': secret,
    }

    new_cfg = dict(cfg)
    changed = []
    if old_name != 'QuantID':
        changed.append('name')
    for key, value in desired.items():
        if new_cfg.get(key) != value:
            changed.append('cfg.' + key)
            new_cfg[key] = value

    if not changed:
        if mode == 'apply':
            con.rollback()
        print('login_source id=1 already up-to-date (name=QuantID); no DB write')
        con.close()
        sys.exit(0)

    if mode == 'dryrun':
        print('dry-run planned changes for login_source id=1: ' + ', '.join(changed))
        con.rollback()
        con.close()
        sys.exit(0)

    cur.execute(
        'UPDATE login_source SET name = ?, cfg = ?, updated_unix = ? WHERE id = 1',
        ('QuantID', json.dumps(new_cfg, ensure_ascii=False), int(time.time())),
    )
    if cur.rowcount != 1:
        fail('expected to update 1 login_source row, updated %r' % (cur.rowcount,))
    con.commit()
    print('login_source id=1 updated: name=QuantID changed=' + ', '.join(changed))
except SystemExit:
    raise
except Exception as exc:
    con.rollback()
    fail(str(exc))
finally:
    try:
        con.close()
    except Exception:
        pass
PY
}

echo "database: $GITEA_DB"
py_run validate

if [ "$DRY_RUN" = "1" ]; then
  py_run dryrun
  echo "dry-run: no backup created, no DB write performed"
  exit 0
fi

TS=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP_DIR="/var/backups/quantgit/wave47/$TS"
BACKUP="$BACKUP_DIR/gitea.db"
install -d -m 700 /var/backups/quantgit /var/backups/quantgit/wave47 "$BACKUP_DIR"
sqlite3 "$GITEA_DB" ".backup '$BACKUP'"
chmod 600 "$BACKUP"
integrity=$(sqlite3 "$BACKUP" 'PRAGMA integrity_check;')
if [ "$integrity" != "ok" ]; then
  echo "ERROR: backup integrity_check failed: $integrity" >&2
  exit 1
fi
echo "backup: $BACKUP (integrity ok)"

py_run apply

echo "restart reminder: sudo systemctl restart gitea"
echo "rollback: sudo install -o git -g git -m 644 '$BACKUP' '$GITEA_DB' && sudo systemctl restart gitea"
