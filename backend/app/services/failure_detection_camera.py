"""Shared camera capture for AI failure detection providers."""

import logging

from backend.app.core.database import async_session
from backend.app.models.printer import Printer

logger = logging.getLogger(__name__)


async def capture_detection_frame(printer_id: int, *, session_factory=async_session, timeout: int = 20) -> bytes | None:
    """Capture a JPEG, sharing live camera buffers to avoid competing readers."""
    # Late import to avoid cycles at module load time
    from backend.app.api.routes.camera import live_frame_for_capture
    from backend.app.services.camera import capture_camera_frame_bytes
    from backend.app.services.external_camera import capture_frame as capture_external_frame

    async with session_factory() as db:
        printer = await db.get(Printer, printer_id)
    if printer is None:
        raise ValueError(f"Printer {printer_id} not found")

    # Both camera types may be single-reader. Even an empty live buffer
    # means we must skip the poll instead of competing with the viewer.
    defer, buffered = live_frame_for_capture(printer_id)
    if defer:
        if buffered:
            return buffered
        logger.info("AI failure detection: viewer attached for printer %s but buffer empty; skipping poll", printer_id)
        return None

    if printer.external_camera_enabled and printer.external_camera_url:
        return await capture_external_frame(
            printer.external_camera_url,
            printer.external_camera_type or "",
            timeout=timeout,
            snapshot_url=printer.external_camera_snapshot_url,
        )

    return await capture_camera_frame_bytes(
        ip_address=printer.ip_address,
        access_code=printer.access_code,
        model=printer.model,
        timeout=timeout,
    )
