import pytest
from httpx import AsyncClient


class TestMaintenanceTypesAPI:
    @pytest.mark.integration
    async def test_list_maintenance_types(self, async_client: AsyncClient):
        response = await async_client.get("/api/v1/maintenance/types")
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)
        assert "Lubricate Linear Rails" in {item["name"] for item in data if item["is_system"]}

    @pytest.mark.integration
    async def test_create_custom_maintenance_type(self, async_client: AsyncClient):
        data = {
            "name": "Custom Test Task",
            "description": "Test description",
            "default_interval_hours": 200.0,
            "interval_type": "hours",
            "icon": "Wrench",
        }
        response = await async_client.post("/api/v1/maintenance/types", json=data)
        assert response.status_code == 200
        result = response.json()
        assert result["name"] == "Custom Test Task"
        assert result["is_system"] is False

    @pytest.mark.integration
    async def test_create_custom_type_persists_wiki_url(self, async_client: AsyncClient):
        """#1596: pre-fix, the POST handler hard-coded every constructor field
        by name and silently dropped `wiki_url`. The schema accepted the value,
        the response echoed `null`, and the row landed without it. Pin the
        contract so the constructor doesn't drift again."""
        data = {
            "name": "Wiki URL Persistence Test",
            "default_interval_hours": 50.0,
            "interval_type": "hours",
            "wiki_url": "https://wiki.example.com/lubrication",
        }
        response = await async_client.post("/api/v1/maintenance/types", json=data)
        assert response.status_code == 200
        assert response.json()["wiki_url"] == "https://wiki.example.com/lubrication"

        # Verify it persists through a separate GET round-trip — the POST
        # response could have echoed the request body without committing.
        list_response = await async_client.get("/api/v1/maintenance/types")
        assert list_response.status_code == 200
        matching = [t for t in list_response.json() if t["name"] == data["name"]]
        assert len(matching) == 1
        assert matching[0]["wiki_url"] == "https://wiki.example.com/lubrication"

    @pytest.mark.integration
    async def test_update_maintenance_type(self, async_client: AsyncClient):
        create_data = {
            "name": "Update Test",
            "description": "Original",
            "default_interval_hours": 100.0,
        }
        create_response = await async_client.post("/api/v1/maintenance/types", json=create_data)
        assert create_response.status_code == 200
        type_id = create_response.json()["id"]

        update_data = {"description": "Updated description"}
        response = await async_client.patch(f"/api/v1/maintenance/types/{type_id}", json=update_data)
        assert response.status_code == 200
        assert response.json()["description"] == "Updated description"

    @pytest.mark.integration
    async def test_delete_custom_maintenance_type(self, async_client: AsyncClient):
        create_data = {
            "name": "Delete Test",
            "description": "To be deleted",
            "default_interval_hours": 50.0,
        }
        create_response = await async_client.post("/api/v1/maintenance/types", json=create_data)
        type_id = create_response.json()["id"]

        response = await async_client.delete(f"/api/v1/maintenance/types/{type_id}")
        assert response.status_code == 200


class TestPrinterMaintenanceAPI:
    @pytest.mark.integration
    async def test_get_printer_maintenance_not_found(self, async_client: AsyncClient):
        response = await async_client.get("/api/v1/maintenance/printers/9999")
        assert response.status_code == 404

    @pytest.mark.integration
    async def test_get_printer_maintenance(self, async_client: AsyncClient, printer_factory, db_session):
        printer = await printer_factory(name="Maintenance Test Printer")
        response = await async_client.get(f"/api/v1/maintenance/printers/{printer.id}")
        assert response.status_code == 200
        data = response.json()
        assert data["printer_id"] == printer.id
        assert data["printer_name"] == "Maintenance Test Printer"
        assert "maintenance_items" in data
        assert "total_print_hours" in data

    @pytest.mark.integration
    async def test_get_all_maintenance_overview(self, async_client: AsyncClient, printer_factory, db_session):
        await printer_factory(name="Overview Printer 1")
        await printer_factory(name="Overview Printer 2")
        response = await async_client.get("/api/v1/maintenance/overview")
        assert response.status_code == 200
        data = response.json()
        assert isinstance(data, list)

    @pytest.mark.integration
    async def test_get_maintenance_summary(self, async_client: AsyncClient):
        response = await async_client.get("/api/v1/maintenance/summary")
        assert response.status_code == 200
        data = response.json()
        assert "total_due" in data
        assert "total_warning" in data
        assert "printers_with_issues" in data


class TestMaintenanceItemsAPI:
    @pytest.fixture
    async def maintenance_item(self, async_client: AsyncClient, printer_factory):
        printer = await printer_factory(name="Item Test Printer")
        # Get the printer's maintenance overview to create items
        response = await async_client.get(f"/api/v1/maintenance/printers/{printer.id}")
        assert response.status_code == 200
        data = response.json()
        return data["maintenance_items"][0]

    @pytest.mark.integration
    async def test_update_maintenance_item(self, async_client: AsyncClient, maintenance_item):
        item_id = maintenance_item["id"]
        response = await async_client.patch(
            f"/api/v1/maintenance/items/{item_id}", json={"custom_interval_hours": 150.0}
        )
        assert response.status_code == 200

    @pytest.mark.integration
    async def test_disable_maintenance_item(self, async_client: AsyncClient, maintenance_item):
        item_id = maintenance_item["id"]
        response = await async_client.patch(f"/api/v1/maintenance/items/{item_id}", json={"enabled": False})
        assert response.status_code == 200
        assert response.json()["enabled"] is False

    @pytest.mark.integration
    async def test_perform_reports_the_item_s_own_interval_type(self, async_client: AsyncClient, printer_factory):
        """dbcol-09: an item set to days on an hours-based type was answered in
        hours by "performed", while the list honoured the item's setting."""
        printer = await printer_factory(name="Interval Type Printer")
        overview = (await async_client.get(f"/api/v1/maintenance/printers/{printer.id}")).json()
        item = next(i for i in overview["maintenance_items"] if i["interval_type"] == "hours")
        patched = await async_client.patch(
            f"/api/v1/maintenance/items/{item['id']}",
            json={"custom_interval_type": "days", "custom_interval_hours": 30},
        )
        assert patched.status_code == 200

        data = (await async_client.post(f"/api/v1/maintenance/items/{item['id']}/perform", json={})).json()

        assert data["interval_type"] == "days"
        assert data["days_until_due"] == 30

    @pytest.mark.integration
    async def test_perform_maintenance(self, async_client: AsyncClient, maintenance_item):
        item_id = maintenance_item["id"]
        response = await async_client.post(
            f"/api/v1/maintenance/items/{item_id}/perform", json={"notes": "Test maintenance performed"}
        )
        assert response.status_code == 200
        data = response.json()
        assert data["last_performed_at"] is not None

    @pytest.mark.integration
    async def test_get_maintenance_history(self, async_client: AsyncClient, maintenance_item):
        item_id = maintenance_item["id"]
        await async_client.post(f"/api/v1/maintenance/items/{item_id}/perform", json={"notes": "History test"})

        response = await async_client.get(f"/api/v1/maintenance/items/{item_id}/history")
        assert response.status_code == 200
        history = response.json()
        assert isinstance(history, list)

    @pytest.mark.integration
    async def test_update_maintenance_item_not_found(self, async_client: AsyncClient):
        response = await async_client.patch("/api/v1/maintenance/items/9999", json={"enabled": False})
        assert response.status_code == 404


class TestPrinterHoursAPI:
    @pytest.mark.integration
    async def test_set_printer_hours(self, async_client: AsyncClient, printer_factory, db_session):
        printer = await printer_factory(name="Hours Test Printer")
        response = await async_client.patch(
            f"/api/v1/maintenance/printers/{printer.id}/hours", params={"total_hours": 500.0}
        )
        assert response.status_code == 200
        data = response.json()
        assert data["total_hours"] == 500.0

    @pytest.mark.integration
    async def test_set_printer_hours_not_found(self, async_client: AsyncClient):
        response = await async_client.patch("/api/v1/maintenance/printers/9999/hours", params={"total_hours": 100.0})
        assert response.status_code == 404
