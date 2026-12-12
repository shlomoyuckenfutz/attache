"""Quote-library shim: 'import qlib as yf' loads the package named in the private feed config.

The real package is imported once, under a lock, and its public attributes are copied onto this module. The
module object itself is never swapped in sys.modules, so threads that import it concurrently (the HEAT
collector) always see the finished module."""
import importlib, sys, threading
import sitecustomize as _boot  # noqa: F401  (same boot dir)

_LOCK = threading.Lock()
_real = None


def _load():
    global _real
    with _LOCK:
        if _real is None:
            _name = (_boot.CFG or {}).get("lib")
            if not _name:
                raise ImportError("qlib: feed config not available (open the lock first)")
            real = importlib.import_module(_name)
            g = globals()
            for k in dir(real):
                if not k.startswith("__"):
                    g[k] = getattr(real, k)
            _real = real
    return _real


def __getattr__(name):
    return getattr(_load(), name)


_load()
