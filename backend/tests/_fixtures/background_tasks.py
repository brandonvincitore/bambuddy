"""Patching ``spawn_background_task`` without leaking the coroutine.

Callers create the coroutine before invoking the mock. A bare ``MagicMock``
retains it in ``call_args``, so it can be collected unawaited during an unrelated
test and reported there as a ``PytestUnraisableExceptionWarning``. Closing it
takes ownership without running the background work.

Returning ``DEFAULT`` from the side effect keeps the mock's usual return value.
The queue pool treats that value as a task and calls ``add_done_callback``.
"""

from unittest.mock import DEFAULT, patch

SCHEDULER_TARGET = "backend.app.services.print_scheduler.spawn_background_task"
MAIN_TARGET = "backend.app.main.spawn_background_task"


def close_and_default(coro, **kwargs):
    """Take ownership of ``coro`` the way the real helper would, then stand down."""
    coro.close()
    return DEFAULT


def discarding_spawn_patch(target: str = SCHEDULER_TARGET):
    """``patch`` for ``spawn_background_task`` that closes what it is handed.

    A drop-in for ``patch(target, MagicMock())`` — still a mock, so call
    assertions work — that does not leave an un-awaited coroutine behind.
    """
    return patch(target, side_effect=close_and_default)
