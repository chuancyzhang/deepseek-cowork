"""Compatibility import for core.runtime.tasks."""
import sys
from core.runtime import tasks as _implementation

sys.modules[__name__] = _implementation
