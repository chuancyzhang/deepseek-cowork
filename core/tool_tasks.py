"""Compatibility import for core.capabilities.tool_tasks."""
import sys
from core.capabilities import tool_tasks as _implementation

sys.modules[__name__] = _implementation
