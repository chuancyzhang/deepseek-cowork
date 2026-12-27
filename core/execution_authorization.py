"""Compatibility import for core.capabilities.execution_authorization."""
import sys
from core.capabilities import execution_authorization as _implementation

sys.modules[__name__] = _implementation
