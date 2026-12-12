"""Quote-library shim: 'import qlib as yf' loads the package named in the private feed config."""
import importlib, sys
import sitecustomize as _boot  # noqa: F401  (same boot dir)
_name = (_boot.CFG or {}).get("lib")
if not _name:
    raise ImportError("qlib: feed config not available (open the lock first)")
sys.modules[__name__] = importlib.import_module(_name)
