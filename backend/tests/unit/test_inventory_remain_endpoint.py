"""Tests for GET /printers/{id}/inventory-remain (#1766).

The endpoint exposes the same `_build_inventory_remain_overrides` map the
dispatcher uses so PrintModal's client-side "Prefer Lowest Remaining Filament"
sort agrees with what gets dispatched — closes the gap where Spoolman-mode
users couldn't see inventory grams from the frontend.

It also carries `slot_materials`: every inventory binding with the backend's
material identity and extruder side, which is what lets the modal's pre-flight
filament check pool spools under AMS Filament Backup the way the dispatcher
does instead of resolving spools itself.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.app.api.routes.printers import get_inventory_remain
from backend.app.services.filament_deficit import SlotMaterial, SlotSpoolIdentity


@pytest.fixture
def db():
    return MagicMock()


async def _call_endpoint(db, printer_id=1):
    return await get_inventory_remain(printer_id=printer_id, _=None, db=db)


async def _call_connected_endpoint(db, *, loaded, overrides, materials):
    state = SimpleNamespace(raw_data={})
    with (
        patch(
            "backend.app.services.printer_manager.printer_manager.get_status",
            return_value=state,
        ),
        patch(
            "backend.app.services.print_scheduler.PrintScheduler._build_loaded_filaments",
            return_value=loaded,
        ),
        patch(
            "backend.app.services.print_scheduler.PrintScheduler._build_inventory_remain_overrides",
            new=AsyncMock(return_value=overrides),
        ),
        patch(
            "backend.app.services.filament_deficit.build_slot_materials",
            new=AsyncMock(return_value=materials),
        ),
    ):
        return await _call_endpoint(db)


class TestGetInventoryRemain:
    async def test_returns_empty_when_printer_has_no_status(self, db):
        # Printer disconnected / unknown — endpoint must not error, return {}.
        with patch(
            "backend.app.services.printer_manager.printer_manager.get_status",
            return_value=None,
        ):
            result = await _call_endpoint(db)
        assert result == {"inventory_remain_g": {}, "slot_materials": []}

    async def test_serialises_globaltrayid_keys_as_strings(self, db):
        # JSON requires string keys; client converts back to Number on receive.
        # Asserts the key-shape contract the frontend depends on.
        result = await _call_connected_endpoint(
            db,
            loaded=[
                {"ams_id": 0, "tray_id": 0, "global_tray_id": 0, "is_external": False},
                {"ams_id": 0, "tray_id": 3, "global_tray_id": 3, "is_external": False},
            ],
            overrides={0: 950.0, 3: 50.0},
            materials=[],
        )

        assert result["inventory_remain_g"] == {"0": 950.0, "3": 50.0}

    async def test_returns_empty_dict_when_no_bound_slots(self, db):
        # Loaded filaments exist but none are bound to an inventory spool.
        # Backend returns {}; route serialises it unchanged.
        result = await _call_connected_endpoint(
            db,
            loaded=[
                {"ams_id": 0, "tray_id": 0, "global_tray_id": 0, "is_external": False},
            ],
            overrides={},
            materials=[],
        )

        assert result["inventory_remain_g"] == {}

    async def test_slot_materials_carry_identity_and_extruder(self, db):
        # The modal groups on (material_key, extruder) to decide what AMS
        # Filament Backup can pool, so both fields have to survive the wire.
        # Unlike inventory_remain_g this covers every binding, not just the
        # slots currently loaded — the dispatcher pools all of them.
        result = await _call_connected_endpoint(
            db,
            loaded=[],
            overrides={},
            materials=[
                SlotMaterial(
                    ams_id=0,
                    tray_id=2,
                    global_tray_id=2,
                    material_key="preset:PFUS6488|color:616777",
                    remaining_grams=1000.0,
                    extruder=0,
                ),
            ],
        )

        assert result["slot_materials"] == [
            {
                "ams_id": 0,
                "tray_id": 2,
                "global_tray_id": 2,
                "material_key": "preset:PFUS6488|color:616777",
                "remaining_g": 1000.0,
                "extruder": 0,
                # Present even when there is nothing to say, so the client can
                # branch on the field rather than on its absence.
                "spool": None,
                # Unpriced: the dialog's estimate uses the default rate.
                "cost_per_kg": None,
            }
        ]

    async def test_slot_materials_carry_the_bound_spool_s_display_identity(self, db):
        """What the printer cannot say about a slot has to reach the client here.

        A tray record has no brand field and reports no sub-brand for anything
        that isn't a Bambu spool, so the print dialog named the reporter's
        Devil Design PLA Basic Orange after whichever catalogue colour shares
        its hex — "PLA (Sunflower Yellow)" — while the printer card, which
        reads the assignment, had it right.
        """
        result = await _call_connected_endpoint(
            db,
            loaded=[],
            overrides={},
            materials=[
                SlotMaterial(
                    ams_id=2,
                    tray_id=0,
                    global_tray_id=8,
                    material_key="unmatched:85",
                    remaining_grams=640.0,
                    extruder=1,
                    spool=SlotSpoolIdentity(
                        brand="Devil Design",
                        material="PLA",
                        subtype="Basic",
                        color_name="Orange",
                        rgba="FEC600FF",
                    ),
                ),
            ],
        )

        assert result["slot_materials"][0]["spool"] == {
            "brand": "Devil Design",
            "material": "PLA",
            "subtype": "Basic",
            "color_name": "Orange",
            "rgba": "FEC600FF",
            # The rest of the colour, for the slot picker's swatch (#3159).
            # None here: this spool is a single flat colour.
            "extra_colors": None,
            "effect_type": None,
        }
