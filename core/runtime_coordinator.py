"""Compatibility import for core.runtime.coordinator."""
import sys
from core.runtime import coordinator as _implementation

sys.modules[__name__] = _implementation
