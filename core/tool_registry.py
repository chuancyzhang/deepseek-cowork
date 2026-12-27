"""Compatibility import for core.capabilities.tool_registry."""
import sys
from core.capabilities import tool_registry as _implementation

sys.modules[__name__] = _implementation
