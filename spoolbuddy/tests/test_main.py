"""Tests for daemon.main — heartbeat_loop command dispatch and scale wake gating."""

import asyncio
import time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from daemon.config import Config
from daemon.main import heartbeat_loop, nfc_poll_loop, scale_poll_loop


def _make_config(**overrides):
    return Config(
        backend_url="http://localhost:5000", api_key="test-key", device_id="dev-1", hostname="test-host", **overrides
    )


def _make_api():
    api = AsyncMock()
    api.heartbeat = AsyncMock(return_value=None)
    api.update_tare = AsyncMock(return_value={"ok": True})
    api.has_buffered = MagicMock(return_value=False)
    api.unregistered = False
    return api


async def _inline_to_thread(fn, *args, **kwargs):
    return fn(*args, **kwargs)


async def _run_until_sleep(loop, sleeps):
    """Run the polling loop up to a known iteration without real hardware or delays."""
    delays = AsyncMock(side_effect=[None] * sleeps + [asyncio.CancelledError])
    with (
        patch("daemon.main.asyncio.to_thread", _inline_to_thread),
        patch("daemon.main.asyncio.sleep", delays),
        pytest.raises(asyncio.CancelledError),
    ):
        await loop


async def _run_heartbeats(config, api, shared, *answers):
    if api.heartbeat.side_effect is None:
        api.heartbeat.side_effect = answers
    with (
        patch("daemon.main._get_ip", return_value="192.0.2.1"),
        patch("daemon.main.system_stats.collect", return_value={}),
    ):
        await _run_until_sleep(heartbeat_loop(config, api, time.monotonic(), shared), len(answers))


class TestHeartbeatLoopCommands:
    @pytest.mark.asyncio
    async def test_tare_command_executes_scale_tare(self):
        config = _make_config()
        api = _make_api()
        scale = MagicMock(ok=True)
        scale.tare.return_value = 512
        shared = {"scale": scale, "display": MagicMock()}

        await _run_heartbeats(config, api, shared, {"pending_command": "tare"})

        scale.tare.assert_called_once()
        api.update_tare.assert_awaited_once_with("dev-1", 512)
        assert config.tare_offset == 512

    @pytest.mark.asyncio
    async def test_tare_command_no_scale_does_not_update_backend(self):
        api = _make_api()

        await _run_heartbeats(_make_config(), api, {"display": MagicMock()}, {"pending_command": "tare"})

        api.update_tare.assert_not_awaited()

    @pytest.mark.asyncio
    @pytest.mark.parametrize("v2_hex", [None, "CAFE"], ids=["legacy-v1", "includes-v2"])
    async def test_write_tag_command_sets_pending_write(self, v2_hex):
        shared = {"display": MagicMock()}
        payload = {"spool_id": 42, "ndef_data_hex": "DEADBEEF"}
        if v2_hex:
            payload["ndef_v2_hex"] = v2_hex

        await _run_heartbeats(
            _make_config(), _make_api(), shared, {"pending_command": "write_tag", "pending_write_payload": payload}
        )

        assert shared["pending_write"] == {
            "spool_id": 42,
            "ndef_data": bytes.fromhex("DEADBEEF"),
            "ndef_v2": bytes.fromhex(v2_hex) if v2_hex else None,
        }

    async def _armed_then(self, later):
        """A heartbeat arms a write before another heartbeat replies (#3503)."""
        shared = {"display": MagicMock()}
        await _run_heartbeats(
            _make_config(),
            _make_api(),
            shared,
            {"pending_command": "write_tag", "pending_write_payload": {"spool_id": 42, "ndef_data_hex": "DEADBEEF"}},
            later,
        )
        return shared

    @pytest.mark.asyncio
    async def test_a_write_the_backend_no_longer_has_is_dropped(self):
        shared = await self._armed_then({"pending_command": None, "ssh_public_key": None})
        assert "pending_write" not in shared

    @pytest.mark.asyncio
    async def test_a_write_replaced_by_another_command_is_dropped(self):
        shared = await self._armed_then({"pending_command": "tare", "ssh_public_key": None})
        assert "pending_write" not in shared

    @pytest.mark.asyncio
    async def test_a_heartbeat_that_failed_keeps_the_write(self):
        shared = await self._armed_then(None)
        assert shared["pending_write"]["spool_id"] == 42

    @pytest.mark.asyncio
    async def test_display_settings_applied_from_heartbeat(self):
        display = MagicMock()

        await _run_heartbeats(
            _make_config(), _make_api(), {"display": display}, {"display_brightness": 75, "display_blank_timeout": 300}
        )

        display.set_brightness.assert_called_with(75)
        display.set_blank_timeout.assert_called_with(300)

    @pytest.mark.asyncio
    async def test_calibration_sync_from_heartbeat(self):
        config = _make_config(tare_offset=0, calibration_factor=1.0)
        scale = MagicMock(ok=True)

        await _run_heartbeats(
            config,
            _make_api(),
            {"scale": scale, "display": MagicMock()},
            {"tare_offset": 200, "calibration_factor": 1.05},
        )

        assert config.tare_offset == 200
        assert config.calibration_factor == 1.05
        scale.update_calibration.assert_called_with(200, 1.05)


class TestScalePollLoopWakeGating:
    @staticmethod
    def _make_scale(readings):
        """Build a scale mock whose .read() yields the given readings then None forever."""
        scale = MagicMock()
        scale.ok = True
        seq = list(readings)

        def _read():
            if seq:
                return seq.pop(0)
            return None

        scale.read = _read
        return scale

    @staticmethod
    async def _run_loop(scale, display, *, iterations: int, api=None):
        config = _make_config(scale_read_interval=0.0, scale_report_interval=0.0)
        if api is None:
            api = AsyncMock()
            api.scale_reading = AsyncMock(return_value=None)
        shared = {"scale": scale, "display": display}

        await _run_until_sleep(scale_poll_loop(config, api, shared), iterations - 1)

    @pytest.mark.asyncio
    async def test_unstable_noise_above_threshold_does_not_wake(self):
        """A noisy load cell bouncing ±60g must NOT fire wake repeatedly."""
        readings = [
            (100.0, False, 1000),
            (160.0, False, 1100),  # +60g, unstable
            (95.0, False, 990),  # -65g, unstable
            (155.0, False, 1080),  # +60g, unstable
            (90.0, False, 970),  # -65g, unstable
        ]
        scale = self._make_scale(readings)
        display = MagicMock()

        await self._run_loop(scale, display, iterations=20)

        display.wake.assert_not_called()

    @pytest.mark.asyncio
    async def test_stable_large_change_wakes(self):
        """A real spool placement (settled reading >50g from baseline) wakes."""
        readings = [
            (0.0, True, 100),  # baseline stable
            (250.0, True, 5000),  # spool placed, settled
        ]
        scale = self._make_scale(readings)
        display = MagicMock()

        await self._run_loop(scale, display, iterations=20)

        assert display.wake.call_count == 2

    @pytest.mark.asyncio
    async def test_noise_does_not_shift_the_wake_baseline(self):
        """Noise that briefly exceeds threshold must not bump last_wake_grams.

        After noise stops and the scale settles at the original baseline,
        the next stable reading at a real new value (>50g away) should still
        wake — proving last_wake_grams wasn't poisoned by the noise.
        """
        readings = [
            (0.0, True, 100),  # initial settled — first wake (None → 0)
            (75.0, False, 1500),  # noise spike, unstable, ignored
            (-50.0, False, -800),  # noise dip, unstable, ignored
            (80.0, False, 1600),  # noise spike, unstable, ignored
            (120.0, True, 4000),  # >50g from the settled baseline, <50g from the last spike
        ]
        scale = self._make_scale(readings)
        display = MagicMock()

        await self._run_loop(scale, display, iterations=30)

        assert display.wake.call_count == 2


class TestScalePollLoopReportsSettling:
    """A reading that settles is reported, even when the weight barely moved (#3691).

    A spool settles in steps under the 2 g report threshold, so the last
    report of its weight was almost always unstable: the kiosk showed
    "Settling" for good and its spool card never took the weight.
    """

    @staticmethod
    async def _reports(readings, *, display=None):
        api = AsyncMock()
        api.scale_reading = AsyncMock(return_value=None)
        scale = TestScalePollLoopWakeGating._make_scale(readings)
        await TestScalePollLoopWakeGating._run_loop(scale, display or MagicMock(), iterations=40, api=api)
        return [(c.kwargs["weight_grams"], c.kwargs["stable"]) for c in api.scale_reading.call_args_list]

    @pytest.mark.asyncio
    async def test_a_weight_that_settles_without_moving_2g_is_reported_stable(self):
        reports = await self._reports(
            [
                (250.0, True, 5000),
                (387.5, False, 7750),
                (500.0, False, 10000),
                (500.5, False, 10010),  # settling, under the threshold
                (500.5, True, 10010),  # settled at the same weight
            ]
        )
        assert reports == [(250.0, True), (387.5, False), (500.0, False), (500.5, True)]

    @pytest.mark.asyncio
    async def test_a_stable_weight_held_over_many_intervals_is_reported_once(self):
        reports = await self._reports([(500.0, False, 10000)] + [(500.0, True, 10000)] * 10)
        assert reports == [(500.0, False), (500.0, True)]

    @pytest.mark.asyncio
    async def test_a_reading_that_stops_being_stable_is_reported(self):
        reports = await self._reports([(500.0, True, 10000), (500.0, True, 10000), (501.0, False, 10020)])
        assert reports == [(500.0, True), (501.0, False)]

    @pytest.mark.asyncio
    async def test_a_spool_that_settles_under_the_threshold_wakes_the_display(self):
        """The wake check runs on the settled report too: placing a spool
        whose last 2 g step was still unstable never woke the kiosk."""
        display = MagicMock()
        await self._reports(
            [
                (0.0, True, 100),
                (480.0, False, 9600),
                (499.0, False, 9980),
                (500.0, True, 10000),  # settled, 1 g from the last report
            ],
            display=display,
        )
        assert display.wake.call_count == 2  # the baseline, then the spool


class TestReRegistration:
    """An admin removed the device while the daemon kept running: the next
    heartbeat is refused, and the daemon registers again (#sb-1)."""

    @pytest.mark.asyncio
    async def test_a_refused_heartbeat_registers_the_device_again(self):
        config = _make_config()
        api = _make_api()
        api.unregistered = False
        api.register_device = AsyncMock(return_value={"tare_offset": 5, "calibration_factor": 2.0})

        async def mock_heartbeat(*args, **kwargs):
            api.unregistered = True
            return None

        display = MagicMock(has_backlight=False)
        api.heartbeat.side_effect = mock_heartbeat
        await _run_heartbeats(config, api, {"display": display}, None)

        api.register_device.assert_awaited_once()
        assert api.register_device.await_args.kwargs["device_id"] == "dev-1"
        assert config.tare_offset == 5


class TestNfcPollLoopTagScanned:
    """nfc_poll_loop forwards everything a tag_detected event carries to the backend (#2685)."""

    @pytest.mark.asyncio
    async def test_raw_blocks_reach_tag_scanned(self):
        raw_blocks = {"1": "41" * 16, "9": "36B6C12DB3DA4A39A50C275F510BD399"}
        events = [
            (
                "tag_detected",
                {
                    "tag_uid": "865947E2",
                    "sak": 0x08,
                    "tag_type": "mifare_classic",
                    "tray_uuid": "36B6C12DB3DA4A39A50C275F510BD399",
                    "raw_blocks": raw_blocks,
                },
            )
        ]
        nfc = MagicMock()
        nfc.ok = True
        nfc.poll = lambda: events.pop(0) if events else ("none", None)
        api = AsyncMock()
        config = _make_config(nfc_poll_interval=0.0)
        shared = {"nfc": nfc, "display": MagicMock(), "pending_write": None}

        await _run_until_sleep(nfc_poll_loop(config, api, shared), 0)

        api.tag_scanned.assert_awaited_once_with(
            device_id="dev-1",
            tag_uid="865947E2",
            tray_uuid="36B6C12DB3DA4A39A50C275F510BD399",
            sak=0x08,
            tag_type="mifare_classic",
            raw_blocks=raw_blocks,
        )


class TestNfcPollLoopWrite:
    @pytest.mark.asyncio
    async def test_the_v2_encoding_reaches_the_write(self):
        # #3500: the reader picks v1 or v2 by the tag's size, so it needs both.
        from daemon.nfc_reader import NFCState

        nfc = MagicMock()
        nfc.ok = True
        nfc.poll = lambda: ("none", None)
        nfc.state = NFCState.TAG_PRESENT
        nfc.current_sak = 0x00
        nfc.current_uid = "04A1B2C3"
        nfc.write_ntag = MagicMock(return_value=(True, "Write successful (OpenTag3D v2)"))
        api = AsyncMock()
        api.has_buffered = MagicMock(return_value=False)
        config = _make_config(nfc_poll_interval=0.0)
        shared = {
            "nfc": nfc,
            "display": MagicMock(),
            "pending_write": {"spool_id": 7, "ndef_data": b"v1", "ndef_v2": b"v2"},
        }

        await _run_until_sleep(nfc_poll_loop(config, api, shared), 0)

        nfc.write_ntag.assert_called_once_with(b"v1", b"v2")


class TestNoSecondWrite:
    """#3076: the backend keeps the write command until it has the result, so a
    result stuck in the buffer brought the same write back with the next
    heartbeat, and it ran again on whatever tag was on the reader."""

    async def _write_once(self, buffered: bool, sak: int = 0) -> dict:
        from daemon.nfc_reader import NFCState

        nfc = MagicMock()
        nfc.ok = True
        nfc.poll = lambda: ("none", None)
        nfc.state = NFCState.TAG_PRESENT
        nfc.current_sak = sak
        nfc.current_uid = "04A1B2C3"
        nfc.write_ntag = MagicMock(return_value=(True, "Write successful (OpenTag3D v1)"))
        api = AsyncMock()
        api.has_buffered = MagicMock(return_value=buffered)
        shared = {
            "nfc": nfc,
            "display": MagicMock(),
            "pending_write": {"spool_id": 7, "ndef_data": b"v1", "ndef_v2": None},
        }

        await _run_until_sleep(nfc_poll_loop(_make_config(nfc_poll_interval=0.0), api, shared), 0)
        return shared

    @pytest.mark.asyncio
    @pytest.mark.parametrize("sak", [0x00, 0x08], ids=["ntag", "incompatible-tag"])
    async def test_an_unsent_result_is_remembered(self, sak):
        shared = await self._write_once(buffered=True, sak=sak)
        assert shared["write_result_unsent"] == 7

    @pytest.mark.asyncio
    async def test_a_delivered_result_leaves_nothing_behind(self):
        shared = await self._write_once(buffered=False)
        assert "write_result_unsent" not in shared

    async def _heartbeat(self, shared: dict, spool_id: int, still_buffered: bool) -> None:
        api = _make_api()
        api.has_buffered = MagicMock(return_value=still_buffered)
        await _run_heartbeats(
            _make_config(),
            api,
            shared,
            {
                "pending_command": "write_tag",
                "pending_write_payload": {"spool_id": spool_id, "ndef_data_hex": "DEADBEEF"},
            },
        )

    @pytest.mark.asyncio
    async def test_the_same_write_is_not_armed_while_its_result_is_unsent(self):
        shared = {"nfc": None, "scale": None, "display": MagicMock(), "write_result_unsent": 7}

        await self._heartbeat(shared, spool_id=7, still_buffered=True)

        assert "pending_write" not in shared
        assert shared["write_result_unsent"] == 7

    @pytest.mark.asyncio
    async def test_a_result_sent_during_the_heartbeat_still_skips_its_stale_command(self):
        # The heartbeat was answered before the buffer went out, so its
        # command is the old one; the next heartbeat no longer carries it.
        shared = {"nfc": None, "scale": None, "display": MagicMock(), "write_result_unsent": 7}

        await self._heartbeat(shared, spool_id=7, still_buffered=False)

        assert "pending_write" not in shared
        assert "write_result_unsent" not in shared

    @pytest.mark.asyncio
    async def test_a_write_for_another_spool_is_armed(self):
        shared = {"nfc": None, "scale": None, "display": MagicMock(), "write_result_unsent": 7}

        await self._heartbeat(shared, spool_id=8, still_buffered=True)

        assert shared["pending_write"]["spool_id"] == 8
