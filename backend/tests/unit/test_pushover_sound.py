"""Tests for the optional Pushover notification sound (#1637).

An empty or missing ``sound`` must leave the param out so the device plays
its own default sound; any other value, a built-in sound or the name of a
custom sound uploaded to the user's Pushover account, is sent as Pushover's
``sound`` param.
"""

import pytest

from backend.tests.unit.test_pushover_priority import BASE_CONFIG, service_with_capture as service_with_capture


async def test_builtin_sound_is_sent(service_with_capture):
    service, client = service_with_capture
    ok, _ = await service._send_pushover({**BASE_CONFIG, "sound": "cashregister"}, "T", "M")
    assert ok
    assert client.last_data["sound"] == "cashregister"


async def test_custom_sound_name_is_sent_unchanged(service_with_capture):
    """A custom sound is not in Pushover's built-in list and must not be filtered out."""
    service, client = service_with_capture
    ok, _ = await service._send_pushover({**BASE_CONFIG, "sound": "printer_done_chime"}, "T", "M")
    assert ok
    assert client.last_data["sound"] == "printer_done_chime"


async def test_sound_is_stripped(service_with_capture):
    service, client = service_with_capture
    ok, _ = await service._send_pushover({**BASE_CONFIG, "sound": "  siren "}, "T", "M")
    assert ok
    assert client.last_data["sound"] == "siren"


@pytest.mark.parametrize("sound", [None, "", "   "])
async def test_device_default_omits_sound(service_with_capture, sound):
    service, client = service_with_capture
    config = dict(BASE_CONFIG)
    if sound is not None:
        config["sound"] = sound
    ok, _ = await service._send_pushover(config, "T", "M")
    assert ok
    assert "sound" not in client.last_data


async def test_non_string_sound_is_sent_as_text(service_with_capture):
    """Config is free-form JSON; a number stored through the API must not raise."""
    service, client = service_with_capture
    ok, _ = await service._send_pushover({**BASE_CONFIG, "sound": 5}, "T", "M")
    assert ok
    assert client.last_data["sound"] == "5"
