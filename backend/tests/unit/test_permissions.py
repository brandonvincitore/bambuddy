"""Tests for the permission system definitions and consistency."""

from backend.app.core.permissions import (
    ALL_PERMISSIONS,
    DEFAULT_GROUPS,
    PERMISSION_CATEGORIES,
    Permission,
)


class TestPermissionEnum:
    def test_clear_plate_permission_exists(self):
        assert Permission.PRINTERS_CLEAR_PLATE == "printers:clear_plate"

    def test_clear_plate_in_all_permissions(self):
        assert "printers:clear_plate" in ALL_PERMISSIONS

    def test_clear_plate_in_printers_category(self):
        printers_perms = PERMISSION_CATEGORIES["Printers"]
        assert Permission.PRINTERS_CLEAR_PLATE in printers_perms

    def test_clear_plate_separate_from_control(self):
        assert Permission.PRINTERS_CLEAR_PLATE != Permission.PRINTERS_CONTROL


class TestDefaultGroups:
    def test_operators_have_control_and_clear_plate(self):
        operators = DEFAULT_GROUPS["Operators"]
        assert "printers:control" in operators["permissions"]
        assert "printers:clear_plate" in operators["permissions"]

    def test_administrators_have_all_permissions(self):
        admins = DEFAULT_GROUPS["Administrators"]
        assert "printers:clear_plate" in admins["permissions"]

    def test_viewers_do_not_have_clear_plate(self):
        viewers = DEFAULT_GROUPS["Viewers"]
        assert "printers:clear_plate" not in viewers["permissions"]


class TestPermissionCategoriesCompleteness:
    """Test that all enum permissions appear in exactly one category."""

    def test_all_permissions_categorized(self):
        categorized = set()
        for perms in PERMISSION_CATEGORIES.values():
            categorized.update(perms)
        for perm in Permission:
            assert perm in categorized, f"{perm} not in any category"

    def test_no_duplicate_categorization(self):
        seen = {}
        for cat_name, perms in PERMISSION_CATEGORIES.items():
            for perm in perms:
                assert perm not in seen, f"{perm} in both '{seen[perm]}' and '{cat_name}'"
                seen[perm] = cat_name


class TestInventoryViewAssignmentsPermission:
    def test_view_assignments_permission_exists(self):
        assert Permission.INVENTORY_VIEW_ASSIGNMENTS == "inventory:view_assignments"

    def test_view_assignments_in_all_permissions(self):
        assert "inventory:view_assignments" in ALL_PERMISSIONS

    def test_view_assignments_in_inventory_category(self):
        inventory_perms = PERMISSION_CATEGORIES["Inventory"]
        assert Permission.INVENTORY_VIEW_ASSIGNMENTS in inventory_perms

    def test_view_assignments_separate_from_read(self):
        assert Permission.INVENTORY_VIEW_ASSIGNMENTS != Permission.INVENTORY_READ

    def test_operators_have_view_assignments(self):
        operators = DEFAULT_GROUPS["Operators"]
        assert "inventory:view_assignments" in operators["permissions"]

    def test_viewers_have_view_assignments(self):
        viewers = DEFAULT_GROUPS["Viewers"]
        assert "inventory:view_assignments" in viewers["permissions"]

    def test_administrators_have_view_assignments(self):
        admins = DEFAULT_GROUPS["Administrators"]
        assert "inventory:view_assignments" in admins["permissions"]
