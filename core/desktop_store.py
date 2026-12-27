"""Compatibility import for core.storage.desktop."""
import sys
from core.storage import desktop as _implementation

sys.modules[__name__] = _implementation
