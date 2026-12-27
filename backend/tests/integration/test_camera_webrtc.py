"""Camera signaling, shared source lifetime, and fail-closed access checks."""

import asyncio
import uuid
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import HTTPException

from backend.app.api.routes import camera
from backend.app.core.auth import StreamOpener
from backend.app.services import camera_fanout, camera_webrtc as rtc

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]
FRAME = b"--frame\r\nContent-Type: image/jpeg\r\n\r\njpeg"
SDP = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\na=rtpmap:96 H264/90000\r\n"


async def test_probe_frame_is_retained_only_for_the_h2d_relay(monkeypatch):
    default = ["-fflags", "nobuffer"]
    monkeypatch.setenv("BAMBUDDY_WEBRTC", "1")
    assert rtc.probe_flags(1, "H2D") == []
    assert rtc.probe_flags(1, "o1d") == []
    assert rtc.probe_flags(None, "H2D") == default
    for model in ("P2S", "X1C", None):
        assert rtc.probe_flags(1, model) == default
    monkeypatch.delenv("BAMBUDDY_WEBRTC")
    assert rtc.probe_flags(1, "H2D") == default


@pytest.fixture
async def source(async_client, printer_factory, monkeypatch):
    printer = await printer_factory(model="H2D")
    opened = []

    async def frames(**kwargs):
        opened.append(kwargs["printer_id"])
        yield FRAME
        await asyncio.Event().wait()

    monkeypatch.setattr(camera, "generate_rtsp_mjpeg_stream", frames)
    monkeypatch.setenv("BAMBUDDY_WEBRTC", "1")
    yield printer, opened
    for peer in list(rtc._PEERS.values()):
        peer.closed.set()
        await asyncio.wait_for(peer.finished.wait(), 3)
    await camera.forget_printer(printer.id)


@pytest.fixture
def relay(monkeypatch):
    calls = []

    def respond(request: httpx.Request):
        calls.append(request.url.path)
        assert request.url.host == "127.0.0.1"
        if request.url.path.endswith("/whep"):
            assert request.content == SDP.encode()
            assert request.headers["content-type"] == "application/sdp"
            return httpx.Response(201, headers={"id": str(uuid.uuid4())}, text="answer")
        return httpx.Response(200, json={"online": True})

    real_client = httpx.AsyncClient

    def client(**kwargs):
        return real_client(transport=httpx.MockTransport(respond), **kwargs)

    monkeypatch.setattr(rtc.httpx, "AsyncClient", client)
    return calls


async def test_relay_is_opt_in_and_internal_only(async_client, source, printer_factory, monkeypatch):
    printer, opened = source
    assert "copy" in rtc.relay_output(printer.id)
    assert "onfail=ignore" in rtc.relay_output(printer.id)[-1]
    assert not rtc.relay_output(None)
    for extra in ({"model": "A1"}, {"external_camera_enabled": True}):
        other = await printer_factory(**extra)
        result = await async_client.post(f"/api/v1/printers/{other.id}/camera/webrtc", json={"sdp": SDP})
        assert result.status_code == 409
        assert (await async_client.post(f"/api/v1/printers/{other.id}/camera/video")).status_code == 409
    monkeypatch.delenv("BAMBUDDY_WEBRTC")
    assert not rtc.relay_output(printer.id)
    result = await async_client.post(f"/api/v1/printers/{printer.id}/camera/webrtc", json={"sdp": SDP})
    assert result.status_code == 404
    assert (await async_client.post(f"/api/v1/printers/{printer.id}/camera/video")).status_code == 404
    assert not opened


async def test_two_qualities_and_mjpeg_share_one_source(async_client, source, relay):
    printer, opened = source
    endpoint = f"/api/v1/printers/{printer.id}/camera/webrtc"
    sessions = []
    for profile in ("high", "saver"):
        response = await async_client.post(endpoint, params={"profile": profile}, json={"sdp": SDP})
        assert response.status_code == 200
        answer = response.json()
        assert answer["sdp"] == "answer"
        assert answer["profile"] == profile
        assert relay[-1] == f"/bb-{printer.id}-{profile}/whep"
        sessions.append(answer["id"])
    broadcaster, queue = await camera._subscribe_internal(printer, 8)
    assert await asyncio.wait_for(queue.get(), 1) == FRAME
    assert broadcaster.subscriber_count == 3
    assert opened == [printer.id]

    peer_id = uuid.UUID(sessions[0])
    with pytest.raises(HTTPException):
        await rtc.stop(printer.id, peer_id, StreamOpener(auth_on=True, username="other"))
    response = await async_client.delete(f"/api/v1/printers/999/camera/webrtc/{peer_id}")
    assert response.status_code == 404
    for session_id in sessions:
        assert (await async_client.delete(f"{endpoint}/{session_id}")).status_code == 204
        assert relay[-1] == f"/v3/webrtc/sessions/kick/{session_id}"
    assert broadcaster.subscriber_count == 1
    await broadcaster.unsubscribe(queue)


async def test_malformed_and_outbound_offers_rejected_before_opening_camera(async_client, source, relay):
    printer, opened = source
    endpoint = f"/api/v1/printers/{printer.id}/camera/webrtc"
    for sdp in ("", SDP + "a=candidate:1 1 udp 1 192.0.2.1 3000 typ host", SDP + "a=sendrecv", SDP * 2):
        assert (await async_client.post(endpoint, json={"sdp": sdp})).status_code == 422
    assert (await async_client.post(endpoint, json={"sdp": SDP}, params={"profile": "../bad"})).status_code == 422
    video = f"/api/v1/printers/{printer.id}/camera/video"
    assert (await async_client.post(video, params={"profile": "../bad"})).status_code == 422
    assert not opened and not relay


async def test_auth_requires_scoped_camera_token_and_revocation_disconnects_peer(
    async_client, source, relay, monkeypatch, remux
):
    printer, opened = source
    endpoint = f"/api/v1/printers/{printer.id}/camera/webrtc"
    credentials = {"username": "camadmin", "password": "AdminPass1!"}
    await async_client.post(
        "/api/v1/auth/setup",
        json={
            "auth_enabled": True,
            "admin_username": credentials["username"],
            "admin_password": credentials["password"],
        },
    )
    login = await async_client.post("/api/v1/auth/login", json=credentials)
    headers = {"Authorization": "Bearer " + login.json()["access_token"]}
    result = await async_client.post(endpoint, json={"sdp": SDP}, headers=headers)
    assert result.status_code == 401 and not opened
    video = f"/api/v1/printers/{printer.id}/camera/video"
    assert (await async_client.post(video, headers=headers)).status_code == 401 and not opened
    token = (await async_client.post("/api/v1/printers/camera/stream-token", headers=headers)).json()["token"]
    assert (await async_client.post(video, params={"token": token})).status_code == 401 and not opened
    remux.return_value.stdout.feed_data(b"authenticated video")
    remux.return_value.stdout.feed_eof()
    result = await async_client.post(video, headers=headers, params={"token": token})
    assert result.status_code == 200 and result.content == b"authenticated video"
    monkeypatch.setattr(rtc, "_RECHECK_SECONDS", 0.05)
    monkeypatch.setattr(rtc, "stream_opener_still_allowed", AsyncMock(return_value=False))
    result = await async_client.post(endpoint, json={"sdp": SDP}, headers=headers, params={"token": token})
    assert result.status_code == 200
    peer_id = uuid.UUID(result.json()["id"])
    await asyncio.wait_for(rtc._PEERS[peer_id].finished.wait(), 4)
    assert relay[-1] == f"/v3/webrtc/sessions/kick/{peer_id}"
    assert not camera_fanout.get_subscriber_count(f"printer-{printer.id}")


async def test_negotiation_failure_releases_the_viewer(async_client, source, monkeypatch):
    printer, _ = source
    monkeypatch.setattr(rtc.Peer, "negotiate", AsyncMock(side_effect=httpx.ConnectError("relay offline")))
    result = await async_client.post(f"/api/v1/printers/{printer.id}/camera/webrtc", json={"sdp": SDP})
    assert result.status_code == 503
    assert not rtc._PEERS and not camera_fanout.get_subscriber_count(f"printer-{printer.id}")


async def test_relay_requires_a_validated_frame_and_honors_deletion(async_client, source, relay, monkeypatch):
    printer, _ = source
    endpoint = f"/api/v1/printers/{printer.id}/camera/webrtc"

    async def failed(**kwargs):
        yield b"--frame\r\nContent-Type: text/plain\r\n\r\nError"

    with monkeypatch.context() as patch:
        patch.setattr(camera, "generate_rtsp_mjpeg_stream", failed)
        response = await async_client.post(endpoint, json={"sdp": SDP})
        assert response.status_code == 503
        assert not relay
    await camera.forget_printer(printer.id)
    response = await async_client.post(endpoint, json={"sdp": SDP})
    session = response.json()["id"]
    await camera.forget_printer(printer.id)
    assert not rtc._PEERS
    assert relay[-1] == f"/v3/webrtc/sessions/kick/{session}"


async def test_authorization_failure_ends_video_even_if_relay_poll_hangs(async_client, source, relay, monkeypatch):
    printer, _ = source
    monkeypatch.setattr(rtc, "_RECHECK_SECONDS", 0.03)
    check = AsyncMock(side_effect=RuntimeError("temporary database error"))
    monkeypatch.setattr(rtc, "stream_opener_still_allowed", check)
    monkeypatch.setattr(rtc.Peer, "_relay", lambda self: asyncio.Event().wait())
    response = await async_client.post(f"/api/v1/printers/{printer.id}/camera/webrtc", json={"sdp": SDP})
    peer_id = uuid.UUID(response.json()["id"])
    await asyncio.wait_for(rtc._PEERS[peer_id].finished.wait(), 3)
    assert check.await_count == 2
    assert relay[-1] == f"/v3/webrtc/sessions/kick/{peer_id}"


@pytest.fixture
async def remux(monkeypatch):
    """A local RTSP reader whose stdout and EOF are controlled by each test."""
    process = Mock(pid=12345678, stdout=asyncio.StreamReader(), stderr=asyncio.StreamReader(), returncode=None)
    process.stderr.feed_data(b"Input #0, rtsp, from loopback\n")
    process.wait = AsyncMock(return_value=0)

    def terminate():
        process.returncode = 0
        if process.stdout is not None:
            process.stdout.feed_eof()
        process.stderr.feed_eof()

    process.terminate.side_effect = process.kill.side_effect = terminate
    spawn = AsyncMock(return_value=process)
    lights = []

    @asynccontextmanager
    async def light(printer, *, wait):
        assert not wait
        lights.append(printer.id)
        try:
            yield
        finally:
            lights.remove(printer.id)

    monkeypatch.setattr(camera, "camera_light", light)
    monkeypatch.setattr(camera, "get_ffmpeg_path", lambda: "ffmpeg")
    monkeypatch.setattr(camera, "rtsp_socket_timeout_flag", lambda: "timeout")
    monkeypatch.setattr(camera.asyncio, "create_subprocess_exec", spawn)
    yield spawn
    assert not lights
    assert process.pid not in camera._stderr_tails
    if spawn.await_count and not spawn.side_effect:
        assert process.returncode is not None


@pytest.mark.parametrize("profile", ["high", "balanced", "saver"])
async def test_video_copies_local_track_and_shares_printer_with_mjpeg(async_client, source, relay, remux, profile):
    printer, opened = source
    broadcaster, queue = await camera._subscribe_internal(printer, 8)
    remux.return_value.stdout.feed_data(b"fragmented mp4")
    remux.return_value.stdout.feed_eof()
    response = await async_client.post(f"/api/v1/printers/{printer.id}/camera/video", params={"profile": profile})
    assert response.status_code == 200 and response.content == b"fragmented mp4"
    assert response.headers["content-type"] == "video/mp4"
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["x-accel-buffering"] == "no"
    assert opened == [printer.id] and broadcaster.subscriber_count == 1
    assert await queue.get() == FRAME
    await broadcaster.unsubscribe(queue)
    assert relay == [f"/v3/paths/get/bb-{printer.id}-high"]
    args = remux.await_args.args
    assert args[args.index("-i") + 1] == f"rtsp://127.0.0.1:18554/bb-{printer.id}-{profile}"
    assert args[args.index("-c:v") + 1] == "copy" and "-copyinkf" not in args
    assert args[args.index("-frag_duration") + 1] == "200000"
    assert args[-3:] == ("-f", "mp4", "pipe:1")


@pytest.mark.parametrize(
    "failure", ["missing_ffmpeg", "invalid_source", "offline", "spawn", "missing_stdout", "redirect", "empty"]
)
async def test_video_start_failure_does_not_send_media_or_leave_a_subscription(
    async_client, source, relay, remux, monkeypatch, failure
):
    printer, opened = source

    async def failed(**kwargs):
        yield b"--frame\r\nContent-Type: text/plain\r\n\r\nError"

    if failure == "missing_ffmpeg":
        monkeypatch.setattr(camera, "get_ffmpeg_path", lambda: None)
    elif failure == "invalid_source":
        monkeypatch.setattr(camera, "generate_rtsp_mjpeg_stream", failed)
    elif failure == "offline":
        monkeypatch.setattr(rtc, "wait_for_source", AsyncMock(side_effect=httpx.ConnectError("offline")))
    elif failure == "spawn":
        remux.side_effect = OSError("process unavailable")
    elif failure == "redirect":
        remux.return_value.stderr.feed_data(b"Redirecting to rtsp://example.invalid/other\n")
        remux.return_value.stdout.feed_data(b"rejected")
    if failure == "missing_stdout":
        remux.return_value.stdout = None
    else:
        remux.return_value.stdout.feed_eof()
    response = await async_client.post(f"/api/v1/printers/{printer.id}/camera/video")
    assert response.status_code == 503
    assert not camera_fanout.get_subscriber_count(f"printer-{printer.id}")
    if failure == "missing_ffmpeg":
        assert not opened
    else:
        assert not response.content
    if failure in ("missing_ffmpeg", "invalid_source", "offline"):
        assert not relay
        remux.assert_not_awaited()
    if failure == "redirect":
        remux.return_value.kill.assert_called_once()
    if failure == "missing_stdout":
        remux.return_value.terminate.assert_called_once()


async def test_video_disconnect_while_waiting_for_a_valid_frame(source, relay, remux, monkeypatch):
    printer, _ = source
    starting = asyncio.Event()

    async def cold_camera(**kwargs):
        starting.set()
        await asyncio.Event().wait()
        yield FRAME

    async def disconnect():
        await starting.wait()
        return {"type": "http.disconnect"}

    monkeypatch.setattr(camera, "generate_rtsp_mjpeg_stream", cold_camera)
    response = await camera.open_video(printer.id, opener=StreamOpener(auth_on=False))
    send = AsyncMock()
    await asyncio.wait_for(response({"type": "http"}, disconnect, send), 1)
    send.assert_not_awaited()
    remux.assert_not_awaited()
    assert not relay and not camera_fanout.get_subscriber_count(f"printer-{printer.id}")


async def test_video_stops_on_revocation(source, relay, remux, monkeypatch):
    printer, _ = source
    monkeypatch.setattr(camera, "STREAM_RECHECK_SECONDS", 0)
    allowed = AsyncMock(side_effect=[True, False])
    monkeypatch.setattr(camera, "stream_opener_still_allowed", allowed)
    opener = StreamOpener(auth_on=True, username="viewer")
    response = await camera.open_video(printer.id, opener=opener)
    remux.return_value.stdout.feed_data(b"first")
    assert await anext(response.body_iterator) == b"first"
    remux.return_value.stdout.feed_data(b"forbidden")
    assert await anext(response.body_iterator, None) is None
    assert allowed.await_count == 2
    allowed.assert_awaited_with(opener, printer.id)
    assert not camera_fanout.get_subscriber_count(f"printer-{printer.id}")


async def test_video_stops_on_printer_deletion_while_relay_is_stalled(source, relay, remux):
    printer, _ = source
    response = await camera.open_video(printer.id, opener=StreamOpener(auth_on=False))
    remux.return_value.stdout.feed_data(b"first")
    assert await anext(response.body_iterator) == b"first"
    pending = asyncio.create_task(anext(response.body_iterator, None))
    await camera.forget_printer(printer.id)
    assert await asyncio.wait_for(pending, 1) is None
    remux.return_value.terminate.assert_called_once()


@pytest.mark.parametrize("disconnect", ["send_failure", "cancel"])
async def test_video_disconnect_while_sending_releases_the_reader(source, relay, remux, disconnect):
    printer, _ = source
    response = await camera.open_video(printer.id, opener=StreamOpener(auth_on=False))
    remux.return_value.stdout.feed_data(b"first")
    sent = asyncio.Event()

    async def receive():
        await sent.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.body":
            assert message["body"] == b"first"
            sent.set()
            if disconnect == "send_failure":
                raise BrokenPipeError
            await asyncio.Event().wait()

    if disconnect == "send_failure":
        with pytest.raises(BrokenPipeError):
            await response.stream_response(send)
    else:
        await asyncio.wait_for(response({"type": "http"}, receive, send), 1)
    assert not camera_fanout.get_subscriber_count(f"printer-{printer.id}")
    remux.return_value.terminate.assert_called_once()


@pytest.mark.parametrize(
    ("model", "fps", "printer_id", "enabled", "single_thread"),
    [
        ("H2D", 8, 42, True, True),
        (" o1d ", 8, 42, True, True),
        ("H2D", 5, 42, True, False),
        ("P2S", 8, 42, True, False),
        ("H2D", 8, None, True, False),
        ("H2D", 8, 42, False, False),
    ],
)
async def test_single_thread_applies_only_to_the_relay_jpeg_encoder(
    remux, monkeypatch, model, fps, printer_id, enabled, single_thread
):
    monkeypatch.setenv("BAMBUDDY_WEBRTC", "1" if enabled else "0")
    monkeypatch.setattr(camera, "create_tls_proxy", AsyncMock(return_value=(48998, Mock())))
    monkeypatch.setattr(camera, "close_tls_proxy", AsyncMock())
    remux.return_value.stdout.feed_data(b"\xff\xd8frame\xff\xd9")
    stream = camera.generate_rtsp_mjpeg_stream("192.0.2.1", "test", model, fps=fps, printer_id=printer_id)
    try:
        assert b"image/jpeg" in await asyncio.wait_for(anext(stream), 2)
    finally:
        await stream.aclose()

    args = remux.await_args.args
    output = args.index("-")
    thread_args = ("-threads:v", "1") if single_thread else ()
    assert "-threads:v" not in args[: args.index("-i")]
    assert args[args.index("-i") + 2 : output] == ("-f", "mjpeg", "-q:v", "5", "-r", str(fps), *thread_args, "-an")
    assert args[output + 1 :] == tuple(rtc.relay_output(printer_id))
