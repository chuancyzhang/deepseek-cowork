"""Compatibility import for core.host.service."""
import sys
from core.host import service as _implementation

if __name__ == "__main__":
    raise SystemExit(_implementation.main())

sys.modules[__name__] = _implementation
