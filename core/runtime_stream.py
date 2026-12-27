"""Compatibility import for core.runtime.stream."""
import sys
from core.runtime import stream as _implementation

sys.modules[__name__] = _implementation
