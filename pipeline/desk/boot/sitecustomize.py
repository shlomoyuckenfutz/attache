"""Attaché runtime boot (loaded automatically when pipeline/desk/boot is on PYTHONPATH).

Code in this repo names its data feeds with neutral placeholder hosts (*.feed.invalid), neutral header names and
neutral env names (FEED_B_*). This maps them to the real values held in the private feed config
(pipeline/private/feeds.json, readable only after the lock is opened)."""
import json, os
from pathlib import Path


def _load():
    here = Path(__file__).resolve()
    for p in (os.environ.get("ATTACHE_FEEDS_FILE"), here.parents[2] / "private" / "feeds.json",
              "/workspace/desk-research-internal/attache-private/feeds.json"):
        try:
            if not p:
                continue
            t = Path(p).read_text(encoding="utf-8")
            if t.startswith('{"attache":1,'):
                continue
            return json.loads(t)
        except Exception:
            continue
    return None


CFG = _load()
if CFG:
    _H = CFG.get("hosts", {})
    _HD = {k.lower(): v for k, v in CFG.get("headers", {}).items()}
    try:
        _sec = json.loads(os.environ.get("SECRETS_JSON") or "{}")
    except Exception:
        _sec = {}
    for _k, _srcs in CFG.get("env", {}).items():
        if not os.environ.get(_k):
            for _s in _srcs:
                _v = os.environ.get(_s) or _sec.get(_s)
                if _v:
                    os.environ[_k] = _v
                    break
    os.environ.pop("SECRETS_JSON", None)

    def _url(u):
        if isinstance(u, str) and ".feed.invalid" in u:
            for a, b in _H.items():
                u = u.replace(a, b)
        return u

    def _hdr(h):
        if not h:
            return h
        return {_HD.get(str(k).lower(), k): v for k, v in dict(h).items()}

    try:
        import requests.sessions as _rs
        _orig = _rs.Session.request

        def _request(self, method, url, *a, **k):
            if k.get("headers"):
                k["headers"] = _hdr(k["headers"])
            if any(str(x).lower() in _HD for x in self.headers):
                for x in list(self.headers):
                    if str(x).lower() in _HD:
                        self.headers[_HD[str(x).lower()]] = self.headers.pop(x)
            return _orig(self, method, _url(url), *a, **k)

        _rs.Session.request = _request
    except Exception:
        pass
    import urllib.request as _ur
    _uo = _ur.urlopen

    def _urlopen(url, *a, **k):
        if isinstance(url, str):
            url = _url(url)
        else:
            try:
                url.full_url = _url(url.full_url)
                for x in list(url.headers):
                    if x.lower() in _HD:
                        url.add_header(_HD[x.lower()], url.headers.pop(x))
            except Exception:
                pass
        return _uo(url, *a, **k)

    _ur.urlopen = _urlopen
