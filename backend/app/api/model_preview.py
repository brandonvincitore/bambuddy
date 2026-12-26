"""Serve only the selected plate of an already authorized local file."""

import asyncio
import logging
from pathlib import Path
from typing import Literal

from fastapi import HTTPException
from fastapi.responses import JSONResponse, Response

from backend.app.core.config import settings
from backend.app.services.model_preview import get_model_preview, get_plate_image, peek_preview_plates

PreviewView = Literal["info", "model", "angle", "top"]
_PRIVATE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
logger = logging.getLogger(__name__)


async def preview_response(path: Path, plate: int | None, view: PreviewView, source: Path | None = None) -> Response:
    """Discover printable plates without unpacking a mesh or starting a conversion."""
    if not await asyncio.to_thread(path.is_file):
        if source is None or not await asyncio.to_thread(source.is_file):
            raise HTTPException(404, "File not found")
        path, source = source, None

    plates = await asyncio.to_thread(peek_preview_plates, path)
    # A project exported as a single print can keep thumbnails of other plates.
    # Those plates aren't selectable on a sliced job.
    printable = {index: entries for index, entries in plates.items() if "gcode" in entries}
    available = printable or plates
    if view == "info":
        return JSONResponse(
            {
                "plates": [
                    {"index": index, "gcode": "gcode" in views, "angle": "angle" in views, "top": "top" in views}
                    for index, views in sorted(available.items())
                ]
            },
            headers=_PRIVATE,
        )

    if plate is None and len(available) == 1:
        plate = next(iter(available))
    if plate not in available:
        return Response(status_code=204, headers=_PRIVATE)

    if view != "model":
        image = await get_plate_image(path, plate, view)
        if image:
            return Response(image, media_type="image/png", headers=_PRIVATE)
    else:
        cache = settings.base_dir / ".cache" / "model-previews"
        try:
            model = await get_model_preview(path, plate, cache)
            # Only consider a source explicitly attached to this archive.
            # Never search other users' libraries or guess by display name.
            if model is None and source and source != path and await asyncio.to_thread(source.is_file):
                model = await get_model_preview(source, plate, cache)
        except (OSError, RuntimeError, TimeoutError):
            logger.warning("Could not prepare 3D preview for plate %s", plate, exc_info=True)
            return Response(status_code=503, headers=_PRIVATE)
        if model:
            return Response(model, media_type="model/gltf-binary", headers={**_PRIVATE, "Content-Encoding": "gzip"})

    return Response(status_code=204, headers=_PRIVATE)
