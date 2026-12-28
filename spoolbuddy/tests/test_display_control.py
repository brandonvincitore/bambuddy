"""Tests for daemon.display_control — DisplayControl brightness and blanking."""

import os

import daemon.display_control as dc_mod
import pytest


@pytest.fixture
def no_backlight(monkeypatch, tmp_path):
    empty_dir = tmp_path / "backlight"
    empty_dir.mkdir()
    monkeypatch.setattr(dc_mod, "BACKLIGHT_BASE", empty_dir)


class TestDisplayControlNoBacklight:
    def test_no_backlight_detected(self, no_backlight):
        assert dc_mod.DisplayControl().has_backlight is False

    def test_no_backlight_dir_missing(self, monkeypatch, tmp_path):
        monkeypatch.setattr(dc_mod, "BACKLIGHT_BASE", tmp_path / "nonexistent")
        assert dc_mod.DisplayControl().has_backlight is False

    def test_set_brightness_noop_without_backlight(self, no_backlight):
        dc = dc_mod.DisplayControl()
        dc.set_brightness(50)
        dc.set_brightness(0)
        dc.set_brightness(100)


class TestDisplayControlWithBacklight:
    """DisplayControl behavior with a mock sysfs backlight."""

    @pytest.fixture
    def display(self, monkeypatch, tmp_path):
        bl_dir = tmp_path / "backlight" / "rpi_backlight"
        bl_dir.mkdir(parents=True)
        (bl_dir / "brightness").write_text("200")
        (bl_dir / "max_brightness").write_text("255")

        monkeypatch.setattr(dc_mod, "BACKLIGHT_BASE", tmp_path / "backlight")

        return dc_mod.DisplayControl(), bl_dir

    def test_has_backlight_true(self, display):
        dc, _ = display
        assert dc.has_backlight is True

    @pytest.mark.parametrize(("percent", "expected"), [(100, "255"), (0, "0"), (50, "128"), (150, "255"), (-10, "0")])
    def test_set_brightness(self, display, percent, expected):
        dc, bl_dir = display
        dc.set_brightness(percent)
        assert (bl_dir / "brightness").read_text() == expected

    def test_max_brightness_fallback_on_missing_file(self, monkeypatch, tmp_path):
        """If max_brightness file doesn't exist, defaults to 255."""
        bl_dir = tmp_path / "backlight" / "rpi_backlight"
        bl_dir.mkdir(parents=True)
        (bl_dir / "brightness").write_text("100")
        # No max_brightness file

        monkeypatch.setattr(dc_mod, "BACKLIGHT_BASE", tmp_path / "backlight")

        dc = dc_mod.DisplayControl()
        assert dc._max_brightness == 255


class TestDisplayControlFifoMessages:
    """The wake FIFO carries two messages: `wake` and `reload-timeout N`.

    These tests pin both — they're the only way the daemon can talk to
    the idle watchdog (spoolbuddy-idle.sh) running in the Wayland session.
    Regression target: a one-shot swayidle started with a stale timeout
    value would never pick up UI changes without these signals.
    """

    @pytest.fixture
    def display_with_fifo(self, no_backlight, monkeypatch, tmp_path):
        fifo_path = tmp_path / "spoolbuddy-wake"
        os.mkfifo(str(fifo_path), 0o622)
        monkeypatch.setattr(dc_mod, "WAKE_FIFO", fifo_path)

        # Hold a non-blocking reader open so the daemon's writes don't hit ENXIO.
        reader_fd = os.open(str(fifo_path), os.O_RDONLY | os.O_NONBLOCK)
        try:
            yield dc_mod.DisplayControl(), reader_fd
        finally:
            os.close(reader_fd)

    @staticmethod
    def _drain(fd: int) -> bytes:
        """Read whatever is queued on the FIFO without blocking."""
        try:
            return os.read(fd, 4096)
        except BlockingIOError:
            return b""

    def test_wake_writes_wake_line(self, display_with_fifo):
        dc, reader_fd = display_with_fifo
        dc.wake()
        assert self._drain(reader_fd) == b"wake\n"

    def test_first_set_blank_timeout_does_not_signal(self, display_with_fifo):
        """The watchdog already fetched this value at its own startup —
        signalling here would just thrash swayidle for nothing."""
        dc, reader_fd = display_with_fifo
        dc.set_blank_timeout(300)
        assert self._drain(reader_fd) == b""
        assert dc._blank_timeout == 300

    def test_same_value_does_not_signal(self, display_with_fifo):
        dc, reader_fd = display_with_fifo
        dc.set_blank_timeout(300)
        dc.set_blank_timeout(300)
        assert self._drain(reader_fd) == b""

    @pytest.mark.parametrize(("timeout", "expected"), [(60, 60), (0, 0), (-5, 0)])
    def test_subsequent_change_signals_reload(self, display_with_fifo, timeout, expected):
        dc, reader_fd = display_with_fifo
        dc.set_blank_timeout(300)
        dc.set_blank_timeout(timeout)
        assert self._drain(reader_fd) == f"reload-timeout {expected}\n".encode()

    def test_timeout_change_is_retried_when_fifo_returns(self, display_with_fifo, monkeypatch, tmp_path):
        dc, reader_fd = display_with_fifo
        dc.set_blank_timeout(300)

        with monkeypatch.context() as patch:
            patch.setattr(dc_mod, "WAKE_FIFO", tmp_path / "unavailable-fifo")
            dc.set_blank_timeout(60)

        dc.set_blank_timeout(60)
        assert self._drain(reader_fd) == b"reload-timeout 60\n"

    def test_signal_no_op_when_fifo_missing(self, no_backlight, monkeypatch, tmp_path):
        """No watchdog running = no FIFO. Writes must not raise."""
        monkeypatch.setattr(dc_mod, "WAKE_FIFO", tmp_path / "no-such-fifo")

        dc = dc_mod.DisplayControl()
        dc.set_blank_timeout(300)
        dc.set_blank_timeout(60)  # would signal if FIFO existed
        dc.wake()
        # No assertion needed — surviving without raising is the contract.
