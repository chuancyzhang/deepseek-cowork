"""Compatibility import for core.storage.chat."""
import sys
from core.storage import chat as _implementation

sys.modules[__name__] = _implementation
