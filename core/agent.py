"""Compatibility import for core.engines.cowork.agent."""
import sys
from core.engines.cowork import agent as _implementation

sys.modules[__name__] = _implementation
