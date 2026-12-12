#!/usr/bin/env python3
"""Attaché name guard: no source, account, vendor or provider name may reach a public file.

The banned list is private. It is read in plain form from pipeline/private/names.json once the lock is opened
(CI, or a box copy named by ATTACHE_NAMES_FILE); otherwise only salted hashes (pipeline/lock/banned.sha256) are
available and the scan works on word n-grams.

usage:
  name_guard.py --public            every readable tracked file (and every path) in the repo; exit 1 on any hit
  name_guard.py --pages FILE...     the given files; exit 1 on any hit
  name_guard.py --hashes            rewrite pipeline/lock/banned.sha256 from the plain list
Prints file names and match counts only, never the matched names."""
import hashlib, json, os, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HASHES = ROOT / "pipeline" / "lock" / "banned.sha256"
BOX_COPY = Path("/workspace/desk-research-internal/attache-private/names.json")
LOCK_PREFIX = '{"attache":1,'


def _plain():
    for p in (os.environ.get("ATTACHE_NAMES_FILE"), ROOT / "pipeline" / "private" / "names.json", BOX_COPY):
        try:
            if not p:
                continue
            t = Path(p).read_text(encoding="utf-8")
            if t.startswith(LOCK_PREFIX):
                continue
            return json.loads(t)
        except Exception:
            continue
    return None


CFG = None if os.environ.get("ATTACHE_GUARD_MODE") == "hashed" else _plain()
NAMES = sorted({n.lower() for n in (CFG or {}).get("names", []) if n}, key=len, reverse=True)
VENDORS = sorted({n for n in (CFG or {}).get("vendor_patterns", []) if n}, key=len, reverse=True)
_SALT = "attache-name-guard:"


def _norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def pattern():
    """Regex alternation of every banned name and vendor pattern ('(?!x)x' when only hashes are available)."""
    parts = []
    if NAMES:
        parts.append(r"(?<![A-Za-z0-9])(?:" + "|".join(re.escape(n) for n in NAMES) + r")(?![A-Za-z])")
    parts += VENDORS
    return "|".join(parts) if parts else "(?!x)x"


def extra(key):
    """A named private pattern from names.json ('(?!x)x' when only hashes are available)."""
    return (CFG or {}).get(key) or "(?!x)x"


def vendor_alt():
    return "|".join(VENDORS) if VENDORS else "(?!x)x"


RX = re.compile(pattern(), re.I)


def _hashes():
    try:
        return set(HASHES.read_text().split())
    except Exception:
        return set()


HSET = None if CFG else _hashes()


def _h(s):
    return hashlib.sha256((_SALT + s).encode()).hexdigest()


def hits(text):
    """Number of banned-name matches in text."""
    if CFG:
        return len(RX.findall(text))
    toks = [t for t in re.split(r"[^A-Za-z0-9]+", text) if t]
    n = 0
    for i in range(len(toks)):
        acc = ""
        for j in range(i, min(i + 3, len(toks))):
            acc += toks[j].lower()
            if len(acc) >= 4 and _h(acc) in HSET:
                n += 1
    return n


def hit(text):
    return hits(text) > 0


def strip(text, repl=""):
    return RX.sub(repl, text) if CFG else text


def _readable_files():
    out = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    for rel in sorted(set(filter(None, out.decode().split("\0")))):
        p = ROOT / rel
        if p.is_file() and rel != "pipeline/lock/banned.sha256":
            yield rel, p


def scan_public():
    bad = []
    for rel, p in _readable_files():
        if hit(rel):
            bad.append((rel + " (path)", 1))
        b = p.read_bytes()
        if b[:64].startswith(LOCK_PREFIX.encode()) or b[:64].startswith(b"<!doctype html><!--attache-lock-->"):
            if b.startswith(b"<!doctype html><!--attache-lock-->"):
                shell = re.sub(rb'<script id="al-p" type="application/json">[^<]*<\/script>', b"", b)
                n = hits(shell.decode("utf-8", "replace"))
                if n:
                    bad.append((rel + " (lock shell)", n))
            continue
        try:
            t = b.decode("utf-8")
        except UnicodeDecodeError:
            bad.append((rel + " (readable binary)", 1))
            continue
        n = hits(t)
        if n:
            bad.append((rel, n))
    return bad


def main(argv):
    if not argv or argv[0] not in ("--public", "--pages", "--hashes"):
        print(__doc__)
        return 2
    if argv[0] == "--hashes":
        if not CFG:
            print("name_guard: plain list not available")
            return 2
        hs = sorted({_h(_norm(n)) for n in CFG.get("names", []) if len(_norm(n)) >= 4} | {_h(_norm(n)) for n in CFG.get("hash_extra", [])})
        HASHES.write_text("\n".join(hs) + "\n")
        print(f"name_guard: wrote {len(hs)} hashes")
        return 0
    mode = "plain" if CFG else "hashed"
    if argv[0] == "--public":
        bad = scan_public()
    else:
        bad = []
        for f in argv[1:]:
            p = Path(f)
            if p.is_file():
                n = hits(p.read_text(encoding="utf-8", errors="replace"))
                if n:
                    bad.append((f, n))
    if bad:
        print(f"name_guard ({mode}): {len(bad)} file(s) carry a banned name:", file=sys.stderr)
        for f, n in bad[:60]:
            print(f"  {f}: {n}", file=sys.stderr)
        return 1
    print(f"name_guard ({mode}): ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
