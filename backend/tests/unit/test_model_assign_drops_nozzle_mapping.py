"""An "Any <model>" job does not carry a nozzle mapping onto the printer it gets.

Every move from one printer to another resets the printer-specific settings
(drop_printer_resolved), but the model-based assignment dropped only the AMS
mapping. A nozzle mapping on a model job (set through the API, a variant or an
order's plate spec) was then sent as-is and skipped the rack resolve for the
printer actually picked.
"""

import pytest

from backend.app.models.library import LibraryFile
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.printer import Printer
from backend.app.services.print_scheduler import PrintScheduler
from backend.tests.unit.test_scheduler_pinned_waiting_reason_3074 import (
    _add_item,
    _item,
    _run,
    ctx,  # noqa: F401 - fixture
)


@pytest.mark.parametrize(
    ("model", "mapping", "expected_mapping"),
    [
        pytest.param("H2C", "[16, 17]", None, id="rack-positions-are-dropped"),
        pytest.param("H2D", "[0, 1]", "[0, 1]", id="extruder-indices-survive"),
    ],
)
async def test_nozzle_mapping_after_model_assignment(ctx, model, mapping, expected_mapping):
    async with ctx.session_maker() as db:
        printer = await db.get(Printer, 1)
        printer.model = model
        await db.commit()
    item_id = await _add_item(ctx, printer_id=None, target_model=model)
    async with ctx.session_maker() as db:
        item = await db.get(PrintQueueItem, item_id)
        item.nozzle_mapping = mapping
        library_file = await db.get(LibraryFile, item.library_file_id)
        library_file.file_metadata = {"sliced_for_model": model}  # else the cross-model gate holds it
        await db.commit()

    launched = await _run(ctx, PrintScheduler(), idle=True)

    launched.assert_called_once()
    item = await _item(ctx, item_id)
    assert item.printer_id == 1
    assert item.nozzle_mapping == expected_mapping
