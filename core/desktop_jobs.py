"""Compatibility import for core.host.jobs."""
import sys
from core.host import jobs as _implementation

sys.modules[__name__] = _implementation
