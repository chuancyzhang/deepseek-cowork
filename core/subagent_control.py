"""Compatibility import for core.engines.cowork.subagent_control."""
import sys
from core.engines.cowork import subagent_control as _implementation

sys.modules[__name__] = _implementation
