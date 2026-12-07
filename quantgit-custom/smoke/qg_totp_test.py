"""QuantGit TOTP smoke test for the qg-smoketest user.

Reads credentials from the .secrets file and never prints them.
Flow: sign in -> enroll TOTP -> sign out -> sign in -> 2FA prompt -> TOTP -> signed in.
Stores the TOTP secret and scratch code back into the .secrets file.
"""
import base64
import hashlib
import hmac
import html
import http.cookiejar
import os
import re
import struct
import sys
import time
import urllib.parse
import urllib.request

BASE = "https://git.quantrinity.in"
SECRETS = r"C:\antigravity\quant-os\.secrets\quantgit-smoketest.txt"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 QuantGit-smoketest"


def load():
    # CI: credentials come from repo secrets via env and are masked in the log.
    if os.environ.get("QG_SMOKE_USERNAME"):
        d = {"username": os.environ["QG_SMOKE_USERNAME"].strip(),
             "password": os.environ.get("QG_SMOKE_PASSWORD", "").strip()}
        if os.environ.get("QG_SMOKE_TOTP_SECRET", "").strip():
            d["totp_secret"] = os.environ["QG_SMOKE_TOTP_SECRET"].strip()
        if os.environ.get("GITHUB_ACTIONS") == "true":
            for v in d.values():
                if v:
                    print(f"::add-mask::{v}")
        return d
    d = {}
    with open(SECRETS, encoding="ascii") as fh:
        for line in fh.read().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                d[k.strip()] = v.strip()
    return d


def save(d):
    with open(SECRETS, "w", encoding="ascii", newline="\n") as fh:
        fh.write("\n".join(f"{k}={v}" for k, v in d.items()))


def totp(secret_b32, t=None):
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    counter = int((t or time.time()) // 30)
    mac = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    off = mac[-1] & 0x0F
    code = (struct.unpack(">I", mac[off:off + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def req(self, method, path, form=None):
        data = urllib.parse.urlencode(form).encode() if form is not None else None
        r = urllib.request.Request(BASE + path, data=data, method=method)
        r.add_header("User-Agent", UA)
        if data is not None:
            r.add_header("Content-Type", "application/x-www-form-urlencoded")
            r.add_header("Origin", BASE)
            r.add_header("Referer", BASE + path)
        try:
            resp = self.op.open(r, timeout=30)
            return resp.status, urllib.parse.urlparse(resp.geturl()).path, resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, path, e.read().decode("utf-8", "replace")

    def csrf(self, page):
        m = re.search(r'name="_csrf"\s+value="([^"]+)"', page) or re.search(r"csrfToken:\s*'([^']+)'", page)
        return m.group(1) if m else None

    def post(self, path, page, fields):
        tok = self.csrf(page)
        if tok:
            fields = {"_csrf": tok, **fields}
        return self.req("POST", path, fields)


def flash_error(page):
    m = re.search(r'class="ui negative message[^"]*"[^>]*>\s*(?:<p>)?([^<]+)', page)
    return html.unescape(m.group(1).strip()) if m else None


def signed_in_as(page):
    m = re.search(r'<meta name="_context_uid" content="(\d+)"', page)
    if m:
        return m.group(1)
    return "user" if 'href="/user/settings"' in page else None


def wait_next_window():
    left = 30 - (time.time() % 30)
    time.sleep(left + 1)


def step(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'} {name}{(': ' + detail) if detail else ''}")
    if not ok:
        sys.exit(1)


def main():
    s = load()
    c = Client()

    st, path, page = c.req("GET", "/user/login")
    step("GET /user/login", st == 200, f"status={st}")
    st, path, page = c.post("/user/login", page, {"user_name": s["username"], "password": s["password"]})
    step("password sign-in", st == 200 and path != "/user/login", f"landed={path} err={flash_error(page)}")

    if "totp_secret" not in s:
        st, path, page = c.req("GET", "/user/settings/security/two_factor/enroll")
        step("open TOTP enroll", st == 200, f"status={st} path={path}")
        m = re.search(r'<img src="data:image/png;base64,[^"]+" alt="([A-Z2-7]+)"', page)
        step("TOTP secret shown", bool(m))
        secret = m.group(1)
        st, path, page = c.post("/user/settings/security/two_factor/enroll", page, {"passcode": totp(secret)})
        scratch = re.search(r"\b([0-9a-zA-Z]{10,16})\b(?=[^<]*</strong>|[^<]*</code>)", page)
        step("TOTP enroll accepted", st == 200 and "/enroll" not in path, f"landed={path} err={flash_error(page)}")
        s["totp_secret"] = secret
        if scratch:
            s["scratch_code"] = scratch.group(1)
        save(s)
        print("INFO TOTP secret saved to .secrets (not printed); scratch code saved:", bool(scratch))
        wait_next_window()  # a TOTP code cannot be reused

    # Fresh session: sign in again and pass the 2FA prompt.
    c2 = Client()
    st, path, page = c2.req("GET", "/user/login")
    st, path, page = c2.post("/user/login", page, {"user_name": s["username"], "password": s["password"]})
    if path == "/user/webauthn":  # passkey users land on the passkey prompt first; TOTP stays available
        st, path, page = c2.req("GET", "/user/two_factor")
    step("2FA prompt after password", path == "/user/two_factor", f"landed={path}")
    st, path, page = c2.post("/user/two_factor", page, {"passcode": "000000" if totp(s["totp_secret"]) != "000000" else "111111"})
    step("wrong TOTP rejected", path == "/user/two_factor", f"landed={path} err={flash_error(page)}")
    st, path, page = c2.post("/user/two_factor", page, {"passcode": totp(s["totp_secret"])})
    step("correct TOTP accepted", st == 200 and path not in ("/user/two_factor", "/user/login"), f"landed={path} err={flash_error(page)}")
    st, path, page = c2.req("GET", "/user/settings")
    step("settings reachable when signed in", st == 200 and path == "/user/settings", f"status={st} path={path}")
    st, path, page = c2.req("GET", "/user/settings/security")
    step("security page lists 2FA enrolled", st == 200 and ("two_factor/disable" in page or "twofa_disable" in page or "Disable" in page), f"status={st}")

    # Anonymous access is blocked (REQUIRE_SIGNIN_VIEW).
    c3 = Client()
    st, path, page = c3.req("GET", "/explore/repos")
    step("anonymous explore redirects to sign-in", path == "/user/login", f"landed={path}")
    print("ALL PASS")


if __name__ == "__main__":
    main()
