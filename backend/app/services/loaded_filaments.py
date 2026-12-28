"""The filaments loaded on the active printers of one model.

Read by the ``/printers/available-filaments`` route and by the slicer's
filament map, so the map does not have to call a route handler and resolve
its dependencies by hand.
"""

from collections.abc import Callable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.models.printer import Printer
from backend.app.services.printer_manager import printer_manager
from backend.app.services.slot_nozzle import reports_two_nozzles


async def loaded_filaments(
    db: AsyncSession,
    model: str,
    *,
    allows: Callable[[int], bool],
    location: str | None = None,
) -> list[dict]:
    """Deduplicated filaments loaded across the active printers of ``model``.

    ``allows`` limits the printers to the ones the caller may use, usually
    ``PrinterScope.allows``. It is required so that no caller reads every
    printer of the model by leaving it out.
    """
    from backend.app.utils.printer_models import normalize_printer_model, normalize_printer_model_id

    # Normalize model name
    normalized_model = normalize_printer_model(model) or normalize_printer_model_id(model) or model

    query = (
        select(Printer).where(func.lower(Printer.model) == normalized_model.lower()).where(Printer.is_active == True)  # noqa: E712
    )
    if location:
        query = query.where(Printer.location == location)

    result = await db.execute(query)
    printers_list = [p for p in result.scalars().all() if allows(p.id)]

    # Collect filaments from all matching printers
    # Dedup key includes extruder_id and tray_sub_brands so "PLA Basic" and "PLA Matte" appear separately
    seen: set[tuple[str, str, str, int | None]] = set()  # (type_upper, color_normalized, sub_brands_upper, extruder_id)
    filaments = []

    def append_tray(tray: dict, tray_type: str, extruder_id: int | None) -> None:
        # Preserve full RRGGBBAA for transparent filament (#1545), but deduplicate
        # by RGB so identical colours with different alpha values still merge.
        stripped = (tray.get("tray_color", "") or "808080").replace("#", "")
        rgb = stripped[:6].lower() or "808080"
        tray_sub_brands = tray.get("tray_sub_brands", "") or ""
        key = (tray_type.upper(), rgb, tray_sub_brands.upper(), extruder_id)
        if key not in seen:
            seen.add(key)
            filaments.append(
                {
                    "type": tray_type,
                    "color": f"#{stripped}",
                    "tray_info_idx": tray.get("tray_info_idx", ""),
                    "tray_sub_brands": tray_sub_brands,
                    "extruder_id": extruder_id,
                }
            )

    for printer in printers_list:
        status = printer_manager.get_status(printer.id)
        if not status:
            continue

        # Get ams_extruder_map for dual-nozzle printers
        ams_extruder_map = status.raw_data.get("ams_extruder_map", {})
        # Same signal the scheduler matches with (#2771): without an AMS the map
        # is empty on a dual-nozzle printer too.
        is_dual_nozzle = reports_two_nozzles(status)

        # AMS trays
        for ams_unit in status.raw_data.get("ams", []):
            ams_id = str(ams_unit.get("id", 0))
            extruder_id = ams_extruder_map.get(ams_id)
            for tray in ams_unit.get("tray", []):
                tray_type = tray.get("tray_type")
                if tray_type:
                    append_tray(tray, tray_type, extruder_id)

        for tray in status.raw_data.get("vt_tray") or []:
            tray_type = tray.get("tray_type")
            if tray_type:
                tray_id = int(tray.get("id", 254))
                append_tray(tray, tray_type, (255 - tray_id) if is_dual_nozzle else None)

    return filaments
