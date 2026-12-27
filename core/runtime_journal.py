"""Compatibility import for core.storage.journal."""
import sys
from core.storage import journal as _implementation

sys.modules[__name__] = _implementation
