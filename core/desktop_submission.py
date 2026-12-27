"""Compatibility import for core.host.submission."""
import sys
from core.host import submission as _implementation

sys.modules[__name__] = _implementation
