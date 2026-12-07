"""QuantGit access-token + HTTPS git smoke test for qg-smoketest. Never prints secrets.

Basic auth is refused for users with WebAuthn enrolled, so the token is created and
deleted through a web session (password + TOTP), like GitHub's settings page.
Flow: web sign-in -> generate scoped token in /user/settings/applications -> create repo
      -> git push over HTTPS (token in http.extraHeader, never in a URL) -> fresh clone
      -> verify commit -> delete repo -> delete token -> token rejected.
"""
import base64
import hashlib
import hmac
import html
import http.cookiejar
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://git.quantrinity.in"
SECRETS = r"C:\antigravity\quant-os\.secrets\quantgit-smoketest.txt"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 QuantGit-smoketest"


def load():
    d = {}
    with open(SECRETS, encoding="ascii") as fh:
        for line in fh.read().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                d[k.strip()] = v.strip()
    return d


def totp(secret_b32):
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    mac = hmac.new(key, struct.pack(">Q", int(time.time() // 30)), hashlib.sha1).digest()
    off = mac[-1] & 0x0F
    return f"{(struct.unpack('>I', mac[off:off + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def wait_next_window():
    time.sleep(30 - (time.time() % 30) + 1)


class Web:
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

    @staticmethod
    def csrf(page):
        m = re.search(r'name="_csrf"\s+value="([^"]+)"', page) or re.search(r"csrfToken:\s*'([^']+)'", page)
        return m.group(1) if m else None

    def post(self, path, page, fields):
        tok = self.csrf(page)
        return self.req("POST", path, {"_csrf": tok, **fields} if tok else fields)


def api(method, path, token):
    r = urllib.request.Request(BASE + "/api/v1" + path, method=method)
    r.add_header("User-Agent", UA)
    r.add_header("Accept", "application/json")
    r.add_header("Authorization", f"token {token}")
    if method == "POST":
        r.data = b"{}"
        r.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, None


def api_json(method, path, token, body):
    r = urllib.request.Request(BASE + "/api/v1" + path, data=json.dumps(body).encode(), method=method)
    r.add_header("User-Agent", UA)
    r.add_header("Accept", "application/json")
    r.add_header("Content-Type", "application/json")
    r.add_header("Authorization", f"token {token}")
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        try:
            return e.code, {"message": json.loads(e.read() or b"{}").get("message")}
        except Exception:
            return e.code, None


failed = False


def step(name, ok, detail=""):
    global failed
    print(f"{'PASS' if ok else 'FAIL'} {name}{(': ' + str(detail)) if detail != '' else ''}")
    if not ok:
        failed = True
    return ok


def git(args, cwd, token=None):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
    pre = ["git", "-c", "credential.helper=", "-c", "core.autocrlf=false"]
    if token:
        # Pass the header through git's env-based config (git >= 2.31), so the token
        # never appears in argv (visible to other local users via the process list).
        env.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.extraHeader",
                   GIT_CONFIG_VALUE_0=f"Authorization: token {token}")
    p = subprocess.run(pre + args, cwd=cwd, env=env, capture_output=True, text=True, timeout=120)
    out = p.stdout + p.stderr
    return p.returncode, (out.replace(token, "***") if token else out)


def sign_in(s):
    w = Web()
    st, path, page = w.req("GET", "/user/login")
    st, path, page = w.post("/user/login", page, {"user_name": s["username"], "password": s["password"]})
    if path != "/user/two_factor":
        st, path, page = w.req("GET", "/user/two_factor")  # passkey users land on /user/webauthn first
    wait_next_window()
    st, path, page = w.post("/user/two_factor", page, {"passcode": totp(s["totp_secret"])})
    return w, path


def main():
    s = load()
    user = s["username"]
    stamp = time.strftime("%Y%m%d%H%M%S", time.gmtime())
    tok_name = f"qg-smoke-{stamp}"
    repo = f"qg-smoke-{stamp}"

    w, path = sign_in(s)
    if not step("web sign-in (password + TOTP)", path not in ("/user/two_factor", "/user/login", "/user/webauthn"), path):
        return

    st, path, page = w.req("GET", "/user/settings/applications")
    st, path, page = w.post("/user/settings/applications", page, {
        "name": tok_name, "scope-public-only": "",
        "scope-repository": "write:repository", "scope-user": "write:user",
    })
    if "new-access-token-value" not in page:
        st, path, page = w.req("GET", "/user/settings/applications")
    m = re.search(r'id="new-access-token-value">\s*([0-9a-f]{40})\s*<', page)
    if not step("generate scoped token in web settings", bool(m), f"status={st}"):
        return
    token = m.group(1)
    tmp = tempfile.mkdtemp(prefix="qg-smoke-")
    try:
        st, me = api("GET", "/user", token)
        step("token authenticates /api/v1/user", st == 200 and me.get("login") == user, f"status={st}")

        st, body = api_json("POST", "/user/repos", token, {"name": repo, "private": True, "auto_init": False})
        msg = (body or {}).get("message") if st != 201 else ""
        if not step("create private repo via API", st == 201, f"status={st}{' message=' + str(msg) if msg else ''}"):
            return
        remote = f"{BASE}/{user}/{repo}.git"

        src = os.path.join(tmp, "src")
        os.makedirs(src)
        git(["init", "-q", "-b", "main"], src)
        with open(os.path.join(src, "README.md"), "w", encoding="utf-8", newline="\n") as fh:
            fh.write(f"# {repo}\n\nQuantGit HTTPS push smoke test.\n")
        git(["add", "README.md"], src)
        git(["-c", "user.name=qg-smoketest", "-c", "user.email=qg-smoketest@quantrinity.in",
             "commit", "-q", "-m", "smoke: initial commit"], src)
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=src, capture_output=True, text=True).stdout.strip()
        rc, out = git(["push", "-q", remote, "main"], src, token)
        step("git push over HTTPS (token header)", rc == 0, out.strip()[:200] if rc else "")

        dst = os.path.join(tmp, "dst")
        rc, out = git(["clone", "-q", remote, dst], tmp, token)
        step("git clone over HTTPS (token header)", rc == 0, out.strip()[:200] if rc else "")
        if rc == 0:
            cloned = subprocess.run(["git", "rev-parse", "HEAD"], cwd=dst, capture_output=True, text=True).stdout.strip()
            step("cloned HEAD matches pushed commit", cloned == head, f"{cloned[:10]} vs {head[:10]}")

        st, body = api("GET", f"/repos/{user}/{repo}/commits?limit=1", token)
        step("API sees pushed commit", st == 200 and isinstance(body, list) and body and body[0].get("sha") == head, f"status={st}")

        rc, _ = git(["ls-remote", remote], tmp)
        step("anonymous ls-remote refused", rc != 0)
    finally:
        st, _ = api("DELETE", f"/repos/{user}/{repo}", token)
        step("delete test repo", st in (204, 404), f"status={st}")
        st, path, page = w.req("GET", "/user/settings/applications")
        idx = page.find(tok_name)
        m = re.search(r'/user/settings/applications/delete\?id=(\d+)', page[idx:]) if idx >= 0 else None
        if step("token listed in web settings", bool(m)):
            st, path, page2 = w.post(f"/user/settings/applications/delete?id={m.group(1)}", page, {})
            step("delete token via web settings", st == 200, f"status={st}")
        st, _ = api("GET", "/user", token)
        step("deleted token no longer works", st == 401, f"status={st}")
        shutil.rmtree(tmp, ignore_errors=True)
    print("SOME FAILED" if failed else "ALL PASS")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
