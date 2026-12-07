"""List or delete qg-smoketest virtual passkeys over HTTP. Never prints secrets.

Usage: qg_passkey_cleanup.py list | delete
Only deletes credentials whose nickname starts with 'qg-virtual-passkey-' (smoke leftovers;
their private keys lived in throwaway CDP virtual authenticators and are unusable).
Credentials: env QG_SMOKE_* in CI, else the local .secrets file (see qg_totp_test.load).
Exit code is non-zero when sign-in fails, a row cannot be mapped, or a smoke passkey
remains after delete.
"""
import html
import os
import re
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import qg_totp_test as t  # noqa: E402

PREFIX = "qg-virtual-passkey-"
# Shared with qg_common.js: Gitea rejects a reused TOTP code, so every sign-in in a run
# waits for a 30 s window that no earlier script used.
STATE = os.environ.get("QG_TOTP_STATE") or os.path.join(os.environ.get("RUNNER_TEMP") or tempfile.gettempdir(), "qg_totp_last_window")


def fresh_totp(secret):
    try:
        with open(STATE, encoding="ascii") as fh:
            last = int(fh.read().strip() or -1)
    except (OSError, ValueError):
        last = -1
    now = int(time.time() // 30)
    while now <= last or 30 - (time.time() % 30) < 3:
        time.sleep(30 - (time.time() % 30) + 0.5)
        now = int(time.time() // 30)
    with open(STATE, "w", encoding="ascii") as fh:
        fh.write(str(now))
    code = t.totp(secret, now * 30)
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::add-mask::{code}")
    return code


def login():
    s = t.load()
    c = t.Client()
    st, path, page = c.req("GET", "/user/login")
    st, path, page = c.post("/user/login", page, {"user_name": s["username"], "password": s["password"]})
    if path == "/user/webauthn":
        st, path, page = c.req("GET", "/user/two_factor")
    if path == "/user/two_factor":
        if "totp_secret" not in s:
            sys.exit("FAIL 2FA prompt shown but no TOTP secret configured")
        st, path, page = c.post("/user/two_factor", page, {"passcode": fresh_totp(s["totp_secret"])})
    if path in ("/user/two_factor", "/user/login", "/user/webauthn"):
        sys.exit(f"FAIL sign-in landed={path}")
    return c


def keys(c):
    st, path, page = c.req("GET", "/user/settings/security")
    if st != 200 or path != "/user/settings/security":
        sys.exit(f"FAIL security page status={st} path={path}")
    # Gitea 1.2x: <div class="item-title">NICK</div> ... data-url="/user/settings/security/webauthn/delete?id=N"
    rows = []
    for m in re.finditer(r'<div class="item-title">\s*([^<]+?)\s*</div>(.*?)data-url="(/user/settings/security/webauthn/delete\?id=(\d+))"', page, re.S):
        if "item-title" in m.group(2):
            continue  # title and button belong to different rows; skip rather than guess
        rows.append((m.group(4), html.unescape(m.group(1)), m.group(3)))
    total = page.count("webauthn/delete?id=")
    return page, rows, total


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "list"
    if mode not in ("list", "delete"):
        sys.exit("usage: qg_passkey_cleanup.py list | delete")
    c = login()
    page, rows, total = keys(c)
    smoke = [r for r in rows if r[1].startswith(PREFIX)]
    print(f"INFO passkeys total={total} mapped={len(rows)} smoke={[(r[0], r[1]) for r in smoke]} other={[r[1] for r in rows if r not in smoke]}")
    if mode != "delete":
        return
    if len(rows) != total:
        sys.exit("FAIL could not map every passkey row; refusing to delete")
    ok = 0
    for kid, nick, url in smoke:
        st, p, _ = c.post(url, page, {})
        ok += 1 if st == 200 else 0
        time.sleep(0.3)
    page, rows2, total2 = keys(c)
    left = [r[1] for r in rows2 if r[1].startswith(PREFIX)]
    print(f"INFO deleted_ok={ok} remaining total={total2} titles={[r[1] for r in rows2]}")
    if left:
        sys.exit(f"FAIL smoke passkeys remain: {left}")
    print("PASS no smoke passkeys remain")


if __name__ == "__main__":
    main()
