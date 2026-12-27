"""Compatibility import for core.host.transport."""
import sys
from core.host import transport as _implementation

sys.modules[__name__] = _implementation
