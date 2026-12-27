"""Compatibility import for core.host.settings."""
import sys
from core.host import settings as _implementation

sys.modules[__name__] = _implementation
