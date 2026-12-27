"""Regression checks for bounded, one-pass Library writes."""

import hashlib
import io
import zipfile

import pytest
from fastapi import HTTPException

from backend.app.api.routes import library


class LimitedReader(io.BytesIO):
    def read(self, size=-1):
        assert 0 < size <= library._COPY_BYTES
        return super().read(size)


@pytest.mark.parametrize("payload", [b"", b"a", b"x" * (2 * library._COPY_BYTES + 5)], ids=["empty", "short", "large"])
def test_stream_hash_and_size_match_saved_bytes(tmp_path, payload):
    path = tmp_path / "file.txt"
    size, digest, _ = library._store_stream(LimitedReader(payload), path, path.name)
    assert path.read_bytes() == payload
    assert size == len(payload)
    assert digest == hashlib.sha256(payload).hexdigest()


def test_bad_header_and_name_collision(tmp_path):
    path = tmp_path / "file.3mf"
    with pytest.raises(HTTPException) as bad:
        library._store_stream(LimitedReader(b"invalid"), path, path.name)
    assert bad.value.status_code == 400
    assert not path.exists()
    path.write_bytes(b"existing")
    with pytest.raises(HTTPException) as conflict:
        library._store_stream(LimitedReader(b"PK\x03\x04"), path, path.name)
    assert conflict.value.status_code == 409
    assert path.read_bytes() == b"existing"


def test_failed_read_removes_partial_output(tmp_path):
    class Broken(LimitedReader):
        def read(self, size=-1):
            if self.tell() > 4:
                raise OSError("interrupted")
            return super().read(size)

    path = tmp_path / "file.stl"
    with pytest.raises(OSError, match="interrupted"):
        library._store_stream(Broken(b"x" * 1024), path, path.name)
    assert not path.exists()


def test_corrupt_zip_member_does_not_leave_a_file(tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("dir/a", b"test-member")
    path = tmp_path / "member"
    with (
        zipfile.ZipFile(io.BytesIO(buf.getvalue().replace(b"test-member", b"bad!-member"))) as archive,
        pytest.raises(zipfile.BadZipFile),
    ):
        library._store_member(archive, "dir/a", path)
    assert not path.exists()
