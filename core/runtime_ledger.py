"""Compatibility import for core.storage.ledger."""
import sys
from core.storage import ledger as _implementation

sys.modules[__name__] = _implementation
