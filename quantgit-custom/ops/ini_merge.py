#!/usr/bin/env python3
"""Merge an ini fragment into Gitea's app.ini, preserving order, comments and key case.

Usage: ini_merge.py BASE FRAGMENT OUT [--secret SECTION:KEY:FILE ...]

configparser is not used because it lowercases keys and drops comments.
Keys before the first [section] belong to the root section "".

--secret sets SECTION.KEY to the contents of FILE (one line, trailing newline
stripped), wrapped in backticks so go-ini keeps '#' and ';' as part of the value.
Secrets never go in the fragment. Output lists key names only, never values.
"""
import os
import re
import sys

SECTION = re.compile(r"^\s*\[([^\]]+)\]\s*$")
KEYVAL = re.compile(r"^\s*([A-Za-z0-9_.\-]+)\s*=")
# Whole-string names. go-ini also splits on ':', so a key such as "PASSWD: x" would be
# read by Gitea as PASSWD and must never get past the secret-key check below.
NAME = re.compile(r"[A-Za-z0-9_.\-]+")
# Keys that hold credentials (PASSWD, SECRET_KEY, INTERNAL_TOKEN, JWT_SECRET,
# MINIO_SECRET_ACCESS_KEY, AZURE_BLOB_ACCOUNT_KEY, ...). Policy keys such as
# MIN_PASSWORD_LENGTH, PASSWORD_CHECK_PWN or ACCESS_TOKEN_EXPIRATION_TIME do not match.
SECRET_KEY = re.compile(
    r"(^|_)(PASSWD|PASSWORD|SECRET|TOKEN|SECRET_KEY|SECRET_ACCESS_KEY|ACCOUNT_KEY|HMAC_KEY|PRIVATE_KEY)$",
    re.I,
)
# go-ini expands %(NAME)s in values (Key.transformValue), even inside backticks.
GOINI_VAR = re.compile(r"%\([^)]+\)s")


def read_secret(spec):
    try:
        sec, key, path = spec.split(":", 2)
    except ValueError:
        raise SystemExit("bad --secret spec (want SECTION:KEY:FILE)")
    if not NAME.fullmatch(sec) or not NAME.fullmatch(key):
        raise SystemExit("bad --secret section or key")
    try:
        with open(path, encoding="utf-8") as fh:
            val = fh.read()
    except OSError as e:
        raise SystemExit(f"cannot read secret file for [{sec}] {key}: {e.strerror}")
    except ValueError:
        # UnicodeDecodeError text would include a byte of the value.
        raise SystemExit(f"secret file for [{sec}] {key} is not valid UTF-8")
    # Windows PowerShell pipes add CRLF; strip one trailing line ending of either kind.
    if val.endswith("\r\n"):
        val = val[:-2]
    elif val.endswith("\n"):
        val = val[:-1]
    if not val:
        raise SystemExit(f"secret file for [{sec}] {key} is empty")
    if any(c in val for c in "`\r\n\0"):
        raise SystemExit(f"secret for [{sec}] {key} contains a backtick, newline or NUL; refusing")
    if GOINI_VAR.search(val):
        raise SystemExit(f"secret for [{sec}] {key} contains a %(...)s sequence that go-ini would expand; refusing")
    return sec, key, f"`{val}`"


def parse_fragment(path):
    out = {}
    order = []
    sec = ""
    with open(path, encoding="utf-8") as fh:
        for n, raw in enumerate(fh, 1):
            line = raw.rstrip("\n")
            s = line.strip()
            if not s or s.startswith(("#", ";")):
                continue
            m = SECTION.match(line)
            if m:
                sec = m.group(1).strip()
                if sec not in out:
                    out[sec] = {}
                    order.append(sec)
                continue
            # Report line numbers only: a malformed line could hold a value.
            if "=" not in line:
                raise SystemExit(f"bad fragment line {n}: no '='")
            k, v = line.split("=", 1)
            k = k.strip()
            if not NAME.fullmatch(k):
                raise SystemExit(f"bad fragment line {n}: key name must match {NAME.pattern}")
            out.setdefault(sec, {})
            if sec not in order:
                order.append(sec)
            out[sec][k] = v.strip()
    return out, order


def merge(base_lines, frag, order):
    lines = list(base_lines)
    # index of section headers and keys
    def scan():
        secs = {"": [0, None]}  # name -> [start_index_after_header, last_key_index]
        cur = ""
        keys = {}
        for i, raw in enumerate(lines):
            m = SECTION.match(raw)
            if m:
                cur = m.group(1).strip()
                secs[cur] = [i + 1, i]
                continue
            km = KEYVAL.match(raw)
            if km:
                keys[(cur, km.group(1))] = i
                secs[cur][1] = i
        return secs, keys

    changed = []
    for sec in order:
        for k, v in frag[sec].items():
            secs, keys = scan()
            newline = f"{k} = {v}\n"
            if (sec, k) in keys:
                i = keys[(sec, k)]
                if lines[i] != newline:
                    lines[i] = newline
                    changed.append(f"[{sec}] {k}: changed (***)")
            elif sec in secs:
                last = secs[sec][1]
                insert_at = (last + 1) if last is not None else secs[sec][0]
                lines.insert(insert_at, newline)
                changed.append(f"[{sec}] {k}: added (***)")
            else:
                if lines and not lines[-1].endswith("\n"):
                    lines[-1] += "\n"
                if lines and lines[-1].strip():
                    lines.append("\n")
                lines.append(f"[{sec}]\n")
                lines.append(newline)
                changed.append(f"[{sec}] {k}: added in new section (***)")
    return lines, changed


def main():
    args = sys.argv[1:]
    secrets = []
    while "--secret" in args:
        i = args.index("--secret")
        if i + 1 >= len(args):
            raise SystemExit("--secret needs SECTION:KEY:FILE")
        secrets.append(args[i + 1])
        del args[i:i + 2]
    if len(args) != 3:
        raise SystemExit(__doc__)
    base, frag_path, out = args
    with open(base, encoding="utf-8") as fh:
        base_lines = fh.readlines()
    frag, order = parse_fragment(frag_path)
    for sec in order:
        for k in frag[sec]:
            if SECRET_KEY.search(k):
                raise SystemExit(f"fragment sets [{sec}] {k}; secrets must come from --secret files")
    for spec in secrets:
        sec, key, val = read_secret(spec)
        if sec not in frag:
            frag[sec] = {}
            order.append(sec)
        frag[sec][key] = val
    lines, changed = merge(base_lines, frag, order)
    os.umask(0o077)
    with open(out, "w", encoding="utf-8") as fh:
        fh.writelines(lines)
    for c in changed:
        print("ini:", c)
    if not changed:
        print("ini: no changes")


if __name__ == "__main__":
    main()
