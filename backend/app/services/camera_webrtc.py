"""Optional receive-only workspace video via a private MediaMTX instance.

Only the shared camera process connects to a printer. Its extra output copies
the original compressed video. MediaMTX serves that directly or starts one
smaller encoder per requested profile, shared between viewers. HTTP control
and WHEP stay on loopback and the offer must not supply ICE destinations.
"""

import asyncio
import logging
import os
import re
import time
from contextlib import AsyncExitStack
from typing import Literal
from uuid import UUID

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator

from backend.app.core.auth import StreamOpener, stream_opener_still_allowed
from backend.app.services.camera_fanout import MjpegBroadcaster, iter_subscriber

logger = logging.getLogger(__name__)
_RECHECK_SECONDS = 15.0
Profile = Literal["high", "balanced", "saver"]
_API = "http://127.0.0.1:19997/v3"
_WHEP = "http://127.0.0.1:18889"
_PEERS: dict[UUID, "Peer"] = {}


def enabled() -> bool:
    return os.environ.get("BAMBUDDY_WEBRTC") == "1"


def _rtsp_path(printer_id: int, profile: Profile) -> str:
    return f"rtsp://127.0.0.1:18554/bb-{printer_id}-{profile}"


def probe_flags(printer_id: int | None, model: str | None) -> list[str]:
    # The H2D sends a keyframe on connect. With the default tiny probe,
    # "nobuffer" discards that frame and both outputs wait a full GOP.
    # Retain probe packets only on this tested relay path. Decoding still
    # uses low_delay, and the normal RTSP validation is unchanged.
    if printer_id is not None and enabled() and (model or "").strip().upper() in {"H2D", "O1D"}:
        return []
    return ["-fflags", "nobuffer"]


def jpeg_rate_args(printer_id: int | None, model: str | None, fps: int) -> list[str]:
    """Optional H2D relay trial. Keep the original timing on every other path."""
    if (
        os.environ.get("BAMBUDDY_RELAY_JPEG_TRIAL") == "1"
        and enabled()
        and printer_id is not None
        and (model or "").strip().upper() in {"H2D", "O1D"}
        and fps == 8
    ):
        # Sample before encoding. Drop at most three identical frames so
        # snapshots and the frozen-frame watchdog still see a heartbeat.
        # VFR avoids filling gaps with newly encoded copies. These options
        # end at the first output and never filter the copied H.264 track.
        return ["-vf", "fps=8,mpdecimate=max=3:hi=0:lo=0:frac=0", "-fps_mode", "vfr", "-threads:v", "1"]
    return ["-r", str(fps)]


def relay_output(printer_id: int | None) -> list[str]:
    if not enabled() or printer_id is None:
        return []
    # The null slave keeps tee alive when the optional local relay is down.
    # FFmpeg otherwise exits on the *last* failed output despite onfail=ignore,
    # losing the MJPEG fallback and every other user's view.
    return [
        "-map",
        "0:v:0",
        "-c:v",
        "copy",
        "-an",
        "-f",
        "tee",
        # Bound the relay writer independently so a stalled TCP listener
        # cannot starve the snapshot buffer or the ordinary MJPEG viewers.
        "-fifo_options",
        "drop_pkts_on_overflow=1:queue_size=32:restart_with_keyframe=1",
        f"[f=rtsp:rtsp_transport=tcp:onfail=ignore:use_fifo=1]{_rtsp_path(printer_id, 'high')}|[f=null]/dev/null",
    ]


def video_args(printer_id: int, profile: Profile, timeout_flag: str) -> list[str]:
    """Repackage the selected local H.264 track for MediaSource without encoding.

    Stream copy skips initial frames until the first keyframe by default.
    Keep that behavior, then emit short fragments between keyframes.
    """
    return [
        "-rtsp_transport",
        "tcp",
        f"-{timeout_flag}",
        "6000000",
        "-analyzeduration",
        "0",
        "-probesize",
        "32768",
        "-i",
        _rtsp_path(printer_id, profile),
        "-map",
        "0:v:0",
        "-an",
        "-c:v",
        "copy",
        "-movflags",
        "+empty_moov+default_base_moof+frag_keyframe",
        "-frag_duration",
        "200000",
        "-flush_packets",
        "1",
        "-f",
        "mp4",
        "pipe:1",
    ]


async def wait_for_source(printer_id: int, client: httpx.AsyncClient, queue: asyncio.Queue[bytes]) -> None:
    # Wait for Bambuddy's RTSP input checks (including redirect refusal),
    # not merely the appearance of a path in the relay.
    chunk = await queue.get()
    if not chunk.startswith(b"--frame\r\nContent-Type: image/jpeg\r\n"):
        raise ValueError("No validated camera frame")
    while True:
        status = await client.get(f"{_API}/paths/get/bb-{printer_id}-high")
        if status.status_code == 200 and status.json().get("online"):
            return
        if status.status_code not in (200, 404):
            status.raise_for_status()
        await asyncio.sleep(0.15)


async def watch_source(broadcaster: MjpegBroadcaster, queue: asyncio.Queue[bytes]) -> None:
    # Drain the bounded shared queue and observe upstream termination
    # even if MediaMTX has yet to notice it.
    async for _ in iter_subscriber(broadcaster, queue):
        pass


class Offer(BaseModel):
    sdp: str = Field(min_length=1, max_length=32768)

    @field_validator("sdp")
    @classmethod
    def receive_only(cls, sdp: str) -> str:
        lines = sdp.splitlines()
        if (
            not lines
            or lines[0] != "v=0"
            or sum(line.startswith("m=") for line in lines) != 1
            or not any(line.startswith("m=video ") for line in lines)
            or "a=recvonly" not in lines
            or not any(re.match(r"a=rtpmap:\d+ H264/90000", line, re.I) for line in lines)
            or any(line.strip().lower().startswith(("a=candidate", "a=send", "a=remote-candidates")) for line in lines)
        ):
            raise ValueError("Expected a receive-only H.264 video offer without candidates")
        return sdp


def _owner(opener: StreamOpener) -> tuple:
    # A refreshed token from the same user may stop a session. Its original
    # authority (including session start time) still governs revalidation.
    return (opener.auth_on, opener.username, opener.api_key_id, opener.long_lived_id)


class Peer:
    def __init__(self, printer_id: int, opener: StreamOpener, client: httpx.AsyncClient):
        self.printer_id = printer_id
        self.opener = opener
        self.checked = time.monotonic()
        self.client = client
        self.closed = asyncio.Event()
        self.finished = asyncio.Event()
        self.task: asyncio.Task | None = None

    async def negotiate(self, profile: Profile, offer: Offer, queue: asyncio.Queue[bytes]) -> str:
        async with asyncio.timeout(9):
            await wait_for_source(self.printer_id, self.client, queue)
            response = await self.client.post(
                f"{_WHEP}/bb-{self.printer_id}-{profile}/whep",
                content=offer.sdp,
                headers={"Content-Type": "application/sdp"},
                timeout=7,
            )
            response.raise_for_status()
            self.id = UUID(response.headers["ID"])
            return response.text

    async def _authorization(self) -> None:
        # The peer can send while Bambuddy is waiting on I/O. Recheck early,
        # independently of frame delivery and relay polling, leaving room for
        # one short retry and disconnect before the 30 s limit (SECURITY.md).
        while True:
            await asyncio.sleep(max(0, self.checked + _RECHECK_SECONDS - time.monotonic()))
            for attempt in range(2):
                try:
                    async with asyncio.timeout(1):
                        if not await stream_opener_still_allowed(self.opener, self.printer_id):
                            return
                except Exception:
                    if attempt:
                        return
                    await asyncio.sleep(1)
                else:
                    self.checked = time.monotonic()
                    break

    async def _relay(self) -> None:
        # A tab that disappeared without DELETE loses its ICE session.
        while not self.closed.is_set():
            try:
                await asyncio.wait_for(self.closed.wait(), timeout=2)
                return
            except TimeoutError:
                pass
            status = await self.client.get(f"{_API}/webrtc/sessions/get/{self.id}")
            if status.status_code == 404:
                return
            status.raise_for_status()

    def watch(self, resources: AsyncExitStack, broadcaster: MjpegBroadcaster, queue: asyncio.Queue[bytes]) -> None:
        async def run():
            try:
                async with resources:
                    guards = [
                        asyncio.create_task(watch_source(broadcaster, queue)),
                        asyncio.create_task(self._relay()),
                        asyncio.create_task(self._authorization()),
                    ]
                    try:
                        await asyncio.wait(guards, return_when=asyncio.FIRST_COMPLETED)
                    finally:
                        for task in guards:
                            task.cancel()
                        await self.disconnect(broadcaster)
                        results = await asyncio.gather(*guards, return_exceptions=True)
                        if any(isinstance(result, Exception) for result in results):
                            logger.warning("Camera peer monitor failed for printer %s", self.printer_id)
            finally:
                _PEERS.pop(self.id, None)
                self.finished.set()

        _PEERS[self.id] = self
        self.task = asyncio.create_task(run(), name=f"camera-peer-{self.printer_id}")

    async def disconnect(self, broadcaster: MjpegBroadcaster) -> None:
        for _ in range(2):
            try:
                response = await self.client.post(f"{_API}/webrtc/sessions/kick/{self.id}", timeout=0.5)
                if response.is_success or response.status_code == 404:
                    return
            except httpx.HTTPError:
                pass
        # If control is unavailable a revoked peer must not keep watching
        # through another subscriber's still-open upstream.
        logger.warning("Cannot confirm camera peer closure, ending upstream for printer %s", self.printer_id)
        if not broadcaster.stopped:
            await broadcaster.force_shutdown()


async def stop(printer_id: int, peer_id: UUID, opener: StreamOpener) -> None:
    peer = _PEERS.get(peer_id)
    if peer is None:
        return
    if peer.printer_id != printer_id or _owner(peer.opener) != _owner(opener):
        raise HTTPException(status_code=404, detail="Camera session not found")
    peer.closed.set()
    await peer.finished.wait()


async def forget_printer(printer_id: int) -> None:
    peers = [peer for peer in _PEERS.values() if peer.printer_id == printer_id]
    for peer in peers:
        peer.closed.set()
    if peers:
        await asyncio.gather(*(peer.finished.wait() for peer in peers))
