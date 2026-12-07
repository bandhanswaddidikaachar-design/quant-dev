#!/usr/bin/env python3
"""Merge an ini fragment into Gitea's app.ini, preserving order, comments and key case.

Usage: ini_merge.py BASE FRAGMENT OUT

configparser is not used because it lowercases keys and drops comments.
Keys before the first [section] belong to the root section "".
"""
import re
import sys

SECTION = re.compile(r"^\s*\[([^\]]+)\]\s*$")
KEYVAL = re.compile(r"^\s*([A-Za-z0-9_.\-]+)\s*=")


def parse_fragment(path):
    out = {}
    order = []
    sec = ""
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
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
            if "=" not in line:
                raise SystemExit(f"bad fragment line: {line!r}")
            k, v = line.split("=", 1)
            out.setdefault(sec, {})
            if sec not in order:
                order.append(sec)
            out[sec][k.strip()] = v.strip()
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
                    old_v = lines[i].split("=", 1)[1].strip()
                    lines[i] = newline
                    changed.append(f"[{sec}] {k}: {'(set)' if 'SECRET' in k or 'TOKEN' in k or 'PASSWD' in k else old_v} -> {v}")
            elif sec in secs:
                last = secs[sec][1]
                insert_at = (last + 1) if last is not None else secs[sec][0]
                lines.insert(insert_at, newline)
                changed.append(f"[{sec}] {k}: (new) -> {v}")
            else:
                if lines and not lines[-1].endswith("\n"):
                    lines[-1] += "\n"
                if lines and lines[-1].strip():
                    lines.append("\n")
                lines.append(f"[{sec}]\n")
                lines.append(newline)
                changed.append(f"[{sec}] {k}: (new section) -> {v}")
    return lines, changed


def main():
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    base, frag_path, out = sys.argv[1:]
    with open(base, encoding="utf-8") as fh:
        base_lines = fh.readlines()
    frag, order = parse_fragment(frag_path)
    lines, changed = merge(base_lines, frag, order)
    with open(out, "w", encoding="utf-8") as fh:
        fh.writelines(lines)
    for c in changed:
        print("ini:", c)
    if not changed:
        print("ini: no changes")


if __name__ == "__main__":
    main()
