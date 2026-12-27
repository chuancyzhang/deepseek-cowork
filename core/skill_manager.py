"""Compatibility import for core.capabilities.skill_manager."""
import sys
from core.capabilities import skill_manager as _implementation

sys.modules[__name__] = _implementation
