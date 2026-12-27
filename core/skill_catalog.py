"""Compatibility import for core.capabilities.skill_catalog."""
import sys
from core.capabilities import skill_catalog as _implementation

sys.modules[__name__] = _implementation
