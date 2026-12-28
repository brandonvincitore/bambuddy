"""Tests for _is_busy_only() in the print scheduler."""

import pytest

from backend.app.services.print_scheduler import PrintScheduler


@pytest.mark.parametrize(
    ("reason", "busy_only"),
    [
        pytest.param("Busy: Printer1", True, id="single-busy"),
        pytest.param("Busy: Printer1, Printer2", True, id="multiple-busy"),
        pytest.param("Busy: Printer1 | Offline: Printer2", False, id="busy-and-offline"),
        pytest.param("Busy: Printer1 | Waiting for filament: Printer2 (needs PLA)", False, id="busy-and-filament"),
        pytest.param("Offline: Printer1", False, id="offline-only"),
        pytest.param("Waiting for filament: Printer1 (needs PLA)", False, id="filament-only"),
        pytest.param("No matching material/color. Waiting on PLA (Blue)", False, id="no-matching-color"),
        pytest.param("No available P1S printers configured", False, id="no-available-printers"),
    ],
)
def test_is_busy_only(reason, busy_only):
    assert PrintScheduler._is_busy_only(reason) is busy_only
