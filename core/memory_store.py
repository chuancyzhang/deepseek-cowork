"""Compatibility import for core.storage.memory."""
import sys
from core.storage import memory as _implementation

sys.modules[__name__] = _implementation
