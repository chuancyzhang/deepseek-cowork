"""Compatibility import for core.storage.messages."""
import sys
from core.storage import messages as _implementation

sys.modules[__name__] = _implementation
