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
import base64, hashlib, json, os, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HASHES = ROOT / "pipeline" / "lock" / "banned.sha256"
BOX_COPY = Path("/workspace/desk-research-internal/attache-private/names.json")
LOCK_PREFIX = '{"attache":'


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

# Extra built-in rules active in both plain and hashed modes (stored encoded so the guard carries no literal names).
_EXTRA_B64 = "W1siKD88IVtBLVphLXowLTldKSg/OnJldXRlcnN8Y25iY3x3c2p8YXBuZXdzKD86XFwuY29tKT98bWFya2V0d2F0Y2h8dGVjaGNydW5jaHxidXNpbmVzc1tcXHMuXy1dKmluc2lkZXIpKD8hW0EtWmEtejAtOV0pIiwgdHJ1ZV0sIFsiKD88IVtBLVphLXowLTldKSg/OmJpdFxcLmx5fHRpbnl1cmxcXC5jb218dFxcLmNvfG93XFwubHl8Z29vXFwuZ2x8dHJpYlxcLmFsfGxua2RcXC5pbnxyZXV0XFwucnN8Y25iXFwuY3h8b25cXC53c2pcXC5jb20pKD8hW0EtWmEtejAtOV0pIiwgdHJ1ZV0sIFsiKD88IVtBLVphLXowLTldKSg/Omh5cGVybGlxdWlkfGJza3lcXC5hcHB8YnNreVxcLnNvY2lhbHxibHVlc2t5fGRlZmlsbGFtYXx0d2l0dGVyXFwuY29tfHhcXC5jb218ZWRnYXJ0b29scykoPyFbQS1aYS16MC05XSkiLCB0cnVlXSwgWyIoPzwhW0EtWmEtejAtOV0pQVAoPyFbQS1aYS16MC05XSkiLCBmYWxzZV1d"
EXTRA_RX = tuple(
    re.compile(pat, re.I if ci else 0)
    for pat, ci in json.loads(base64.b64decode(_EXTRA_B64).decode("utf-8"))
)

# Built-in wording rules, active in plain, hashed and no-list modes alike (encoded so this file carries no literal wording).
# Blocks the retired zone wording named in the report (any case, optional space, underscore or hyphen, plural too).
_WORDING_B64 = "W1siKD88IVtBLVphLXowLTldKW1vbmV5W1xcc19cXC1dKmJveCg/OmVzKT8oPyFbQS1aYS16XSkiLCB0cnVlXSwgWyIoPzwhW0EtWmEtejAtOV0pbW9uZXlbXFxzX1xcLV0qem9uZXM/KD8hW0EtWmEtel0pIiwgdHJ1ZV1d"
EXTRA_RX = EXTRA_RX + tuple(
    re.compile(pat, re.I if ci else 0)
    for pat, ci in json.loads(base64.b64decode(_WORDING_B64).decode("utf-8"))
)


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
    n = sum(len(rx.findall(text)) for rx in EXTRA_RX)
    if CFG:
        return n + len(RX.findall(text))
    toks = [t for t in re.split(r"[^A-Za-z0-9]+", text) if t]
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
    out = RX.sub(repl, text) if CFG else text
    for rx in EXTRA_RX:
        out = rx.sub(repl, out)
    return out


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
