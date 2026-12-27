"""Compatibility import for core.engines.cowork.agent_manager."""
import sys
from core.engines.cowork import agent_manager as _implementation

sys.modules[__name__] = _implementation
