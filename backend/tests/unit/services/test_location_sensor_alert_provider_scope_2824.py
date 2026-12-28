"""Location sensor alerts must not ride on the printer sensor toggle (#2824).

on_location_ha_sensor_alert is its own column, not a reuse of on_ha_sensor_alert.
That one can be narrowed to a single printer via NotificationProvider.printer_id,
and a location alert has no printer to narrow by — sharing the column meant a
provider scoped to one printer's sensors silently also received every drybox
alert, with no way to have one without the other.
"""

import pytest

from backend.app.models.notification import NotificationProvider
from backend.app.services.notification_service import NotificationService


@pytest.fixture
def add_printer_sensor_provider(db_session, printer_1):
    async def add(**flags):
        printer_only = NotificationProvider(
            name="Printer sensors",
            provider_type="discord",
            config="{}",
            enabled=True,
            printer_id=printer_1.id,
            on_ha_sensor_alert=True,
            **flags,
        )
        db_session.add(printer_only)
        await db_session.commit()

    return add


async def test_printer_scoped_provider_does_not_get_location_alerts_by_default(db_session, add_printer_sensor_provider):
    """The regression itself: a provider that only wants one printer's sensor
    alerts must not also receive storage-location alerts just because it has
    on_ha_sensor_alert on."""
    await add_printer_sensor_provider()

    service = NotificationService()
    providers = await service._get_providers_for_event(db_session, "on_location_ha_sensor_alert", fleet_wide=True)

    assert providers == []


async def test_provider_opted_into_location_alerts_receives_them(db_session, printer_1):
    global_provider = NotificationProvider(
        name="Global",
        provider_type="discord",
        config="{}",
        enabled=True,
        printer_id=None,
        on_location_ha_sensor_alert=True,
    )
    printer_scoped_but_opted_in = NotificationProvider(
        name="Printer opted into location alerts too",
        provider_type="discord",
        config="{}",
        enabled=True,
        printer_id=printer_1.id,
        on_location_ha_sensor_alert=True,
    )
    db_session.add_all([global_provider, printer_scoped_but_opted_in])
    await db_session.commit()

    service = NotificationService()
    providers = await service._get_providers_for_event(db_session, "on_location_ha_sensor_alert", fleet_wide=True)

    assert {p.name for p in providers} == {"Global", "Printer opted into location alerts too"}


async def test_printer_sensor_alerts_are_unaffected_by_the_new_column(
    db_session, printer_1, add_printer_sensor_provider
):
    """Printer-scoped sensor alerts still work on their own toggle, independent
    of whether the provider has ever touched on_location_ha_sensor_alert."""
    await add_printer_sensor_provider(on_location_ha_sensor_alert=False)

    service = NotificationService()
    providers = await service._get_providers_for_event(db_session, "on_ha_sensor_alert", printer_1.id)

    assert [p.name for p in providers] == ["Printer sensors"]
