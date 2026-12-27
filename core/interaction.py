"""Compatibility import for core.capabilities.interaction."""
import sys
from core.capabilities import interaction as _implementation

sys.modules[__name__] = _implementation
