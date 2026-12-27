"""Compatibility import for core.host.conversations."""
import sys
from core.host import conversations as _implementation

sys.modules[__name__] = _implementation
