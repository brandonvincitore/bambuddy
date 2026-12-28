"""Unit tests for preferred_slicer setting in AppSettings schema."""

import pytest

from backend.app.schemas.settings import AppSettings, AppSettingsUpdate


@pytest.mark.unit
class TestPreferredSlicerSchema:
    def test_default_value_is_bambu_studio(self):
        settings = AppSettings()
        assert settings.preferred_slicer == "bambu_studio"

    def test_set_to_orcaslicer(self):
        settings = AppSettings(preferred_slicer="orcaslicer")
        assert settings.preferred_slicer == "orcaslicer"

    def test_set_to_bambu_studio_explicit(self):
        settings = AppSettings(preferred_slicer="bambu_studio")
        assert settings.preferred_slicer == "bambu_studio"

    def test_update_schema_default_is_none(self):
        update = AppSettingsUpdate()
        assert update.preferred_slicer is None

    def test_update_schema_accepts_value(self):
        update = AppSettingsUpdate(preferred_slicer="orcaslicer")
        assert update.preferred_slicer == "orcaslicer"

    def test_serialization_roundtrip(self):
        settings = AppSettings(preferred_slicer="orcaslicer")
        data = settings.model_dump()
        restored = AppSettings(**data)
        assert restored.preferred_slicer == "orcaslicer"

    def test_partial_update_preserves_other_fields(self):
        update = AppSettingsUpdate(preferred_slicer="orcaslicer")
        data = update.model_dump(exclude_none=True)
        assert data == {"preferred_slicer": "orcaslicer"}
