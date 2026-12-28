"""Tests for daemon.config — Config.load() and _get_mac_id()."""

from pathlib import Path

import daemon.config as config_mod
import pytest
from daemon.config import Config, _get_mac_id


class TestConfigLoad:
    """Config.load() reads env vars and validates required fields."""

    def test_load_with_all_env_vars(self, monkeypatch):
        monkeypatch.setenv("SPOOLBUDDY_BACKEND_URL", "http://10.0.0.1:5000")
        monkeypatch.setenv("SPOOLBUDDY_API_KEY", "test-key-123")
        monkeypatch.setenv("SPOOLBUDDY_DEVICE_ID", "my-device")
        monkeypatch.setenv("SPOOLBUDDY_HOSTNAME", "my-host")

        cfg = Config.load()

        assert cfg.backend_url == "http://10.0.0.1:5000"
        assert cfg.api_key == "test-key-123"
        assert cfg.device_id == "my-device"
        assert cfg.hostname == "my-host"

    def test_load_missing_backend_url_raises(self, monkeypatch):
        monkeypatch.delenv("SPOOLBUDDY_BACKEND_URL", raising=False)
        monkeypatch.setenv("SPOOLBUDDY_API_KEY", "key")

        with pytest.raises(RuntimeError, match="SPOOLBUDDY_BACKEND_URL is required"):
            Config.load()

    def test_load_missing_api_key_raises(self, monkeypatch):
        monkeypatch.setenv("SPOOLBUDDY_BACKEND_URL", "http://localhost:5000")
        monkeypatch.delenv("SPOOLBUDDY_API_KEY", raising=False)

        with pytest.raises(RuntimeError, match="SPOOLBUDDY_API_KEY is required"):
            Config.load()

    def test_load_both_missing_raises_backend_url_first(self, monkeypatch):
        monkeypatch.delenv("SPOOLBUDDY_BACKEND_URL", raising=False)
        monkeypatch.delenv("SPOOLBUDDY_API_KEY", raising=False)

        with pytest.raises(RuntimeError, match="SPOOLBUDDY_BACKEND_URL"):
            Config.load()

    def test_load_defaults_device_id_from_mac(self, monkeypatch):
        monkeypatch.setenv("SPOOLBUDDY_BACKEND_URL", "http://localhost:5000")
        monkeypatch.setenv("SPOOLBUDDY_API_KEY", "key")
        monkeypatch.delenv("SPOOLBUDDY_DEVICE_ID", raising=False)
        monkeypatch.delenv("SPOOLBUDDY_HOSTNAME", raising=False)

        monkeypatch.setattr(config_mod, "_get_mac_id", lambda: "sb-aabbccddeeff")

        cfg = Config.load()

        assert cfg.device_id == "sb-aabbccddeeff"

    def test_load_defaults_hostname_from_socket(self, monkeypatch):
        monkeypatch.setenv("SPOOLBUDDY_BACKEND_URL", "http://localhost:5000")
        monkeypatch.setenv("SPOOLBUDDY_API_KEY", "key")
        monkeypatch.setenv("SPOOLBUDDY_DEVICE_ID", "dev-1")
        monkeypatch.delenv("SPOOLBUDDY_HOSTNAME", raising=False)

        cfg = Config.load()

        # Should fall back to socket.gethostname()
        import socket

        assert cfg.hostname == socket.gethostname()

    def test_load_default_intervals(self, monkeypatch):
        monkeypatch.setenv("SPOOLBUDDY_BACKEND_URL", "http://localhost:5000")
        monkeypatch.setenv("SPOOLBUDDY_API_KEY", "key")
        monkeypatch.setenv("SPOOLBUDDY_DEVICE_ID", "dev-1")

        cfg = Config.load()

        assert cfg.nfc_poll_interval == 0.3
        assert cfg.scale_read_interval == 0.1
        assert cfg.scale_report_interval == 1.0
        assert cfg.heartbeat_interval == 10.0
        assert cfg.tare_offset == 0
        assert cfg.calibration_factor == 1.0


@pytest.fixture
def net_dir(monkeypatch, tmp_path):
    net = tmp_path / "net"
    monkeypatch.setattr(config_mod, "Path", lambda path: net if path == "/sys/class/net" else Path(path))
    return net


class TestGetMacId:
    @pytest.mark.parametrize("unreadable", [False, True], ids=["sorted", "first-address-read-fails"])
    def test_reads_first_usable_interface(self, net_dir, unreadable):
        for iface, mac in [("wlan0", "ab:cd:ee:00:00:02"), ("eth0", "de:ad:be:ef:00:01")]:
            address = net_dir / iface / "address"
            address.parent.mkdir(parents=True)
            if unreadable and iface == "eth0":
                address.mkdir()
            else:
                address.write_text(mac + "\n")

        assert _get_mac_id() == ("sb-abcdee000002" if unreadable else "sb-deadbeef0001")

    @pytest.mark.parametrize(
        ("iface", "mac"),
        [("lo", "12:34:56:78:90:12"), ("eth0", "00:00:00:00:00:00"), (None, None)],
        ids=["loopback", "zero-mac", "missing-directory"],
    )
    def test_falls_back_to_uuid(self, net_dir, iface, mac):
        if iface:
            directory = net_dir / iface
            directory.mkdir(parents=True)
            (directory / "address").write_text(mac + "\n")

        result = _get_mac_id()
        assert result.startswith("sb-")
        assert len(result) == 15
        int(result[3:], 16)
