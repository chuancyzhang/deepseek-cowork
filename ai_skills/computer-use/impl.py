from core.computer_use_backend import execute


def computer_windows(_context, workspace_dir=None, **arguments):
    return execute("computer_windows", _context, arguments)


def computer_observe(_context, workspace_dir=None, **arguments):
    return execute("computer_observe", _context, arguments)


def computer_action(_context, workspace_dir=None, **arguments):
    return execute("computer_action", _context, arguments)
