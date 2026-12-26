"""Exercise the host watcher without starting Docker or touching a printer."""

import hashlib
import io
import os
import subprocess
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

from scripts import watch_library_inbox as watcher


def plate(content=b"G28", member="Metadata/plate_1.gcode"):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr(member, content)
    return stream.getvalue()


class WatcherTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.inbox = self.root / "Inbox"
        self.inbox.mkdir()
        self.file = self.inbox / "Test.gcode.3mf"
        self.sent = []

        def record(command, *, cwd, stdin, timeout, check):
            self.assertEqual(command[:7], ["docker", "compose", "exec", "-T", "bambuddy", "python", "-c"])
            self.assertEqual(cwd, self.root.resolve())
            self.assertTrue(check)
            self.assertGreater(timeout, 0)
            self.assertEqual(len(command), 11)
            compile(command[7], "<in-container importer>", "exec")
            with os.fdopen(os.dup(stdin.fileno()), "rb") as inherited:
                data = inherited.read()
            self.assertEqual(command[10], hashlib.sha256(data).hexdigest())
            self.sent.append((command[8], command[9], data))

        mock = patch.object(watcher.subprocess, "run", side_effect=record)
        self.docker = mock.start()
        self.addCleanup(mock.stop)
        pause = patch.object(watcher.time, "sleep")
        self.sleep = pause.start()
        self.addCleanup(pause.stop)

    def invoke(self, owner=42, *, once=True, state=None):
        args = [
            "--compose-dir",
            str(self.root),
            "--inbox",
            str(self.inbox),
            "--state-dir",
            str(state or self.root / "state"),
            "--owner-id",
            str(owner),
        ]
        return watcher.main([*args, "--once"] if once else args)

    def test_replacing_the_inbox_reopens_it_on_service_restart(self):
        def replace(_seconds):
            self.inbox.rename(self.root / "old-inbox")
            self.inbox.mkdir()
            self.file.write_bytes(plate(b"new"))

        self.file.write_bytes(plate(b"old"))
        self.sleep.side_effect = replace
        with self.assertRaisesRegex(OSError, "inbox was replaced"):
            self.invoke()
        self.assertFalse(self.sent)
        self.sleep.side_effect = None
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(self.sent, [("42", self.file.name, plate(b"new"))])

    def test_native_copy_uses_stdin_and_literal_argv_and_preserves_sources(self):
        files = {
            self.file: plate(),
            self.inbox / "-A $(echo 'β').3MF": plate(b"<model/>", "3D/3dmodel.model"),
        }
        for path, data in files.items():
            path.write_bytes(data)
        self.assertEqual(self.invoke(), 0)
        self.sleep.assert_called_once_with(5)
        self.assertCountEqual(self.sent, [("42", path.name, data) for path, data in files.items()])
        self.assertEqual({p: p.read_bytes() for p in self.inbox.iterdir()}, files)

    def test_receipts_survive_restart_and_replacement_but_allow_new_contents_names_and_owners(self):
        first = plate()
        second = plate(b"M105")
        self.file.write_bytes(first)
        self.assertEqual(self.invoke(), 0)
        self.file.unlink()
        self.file.write_bytes(first)
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(len(self.sent), 1)
        self.file.write_bytes(second)
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(self.invoke(owner=43), 0)
        self.file.rename(self.inbox / "Reprint.3mf")
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(
            self.sent,
            [
                ("42", self.file.name, first),
                ("42", self.file.name, second),
                ("43", self.file.name, second),
                ("42", "Reprint.3mf", second),
            ],
        )

    def test_ignore_links_hidden_files_directories_fifos_partial_extensions_and_raw_gcode(self):
        outside = self.root / "outside.3mf"
        outside.write_bytes(plate())
        self.file.symlink_to(outside)
        for name in [".hidden.3mf", "plate.gcode.3mf.part", "raw.gcode"]:
            (self.inbox / name).write_bytes(plate())
        folder = self.inbox / "Project.3mf"
        folder.mkdir()
        (folder / "nested.3mf").write_bytes(plate())
        os.mkfifo(self.inbox / "fifo.3mf")
        self.assertEqual(self.invoke(), 0)
        self.docker.assert_not_called()

    def test_corrupt_or_incomplete_archives_and_bad_names_dont_stop_other_imports(self):
        data = plate()
        self.file.write_bytes(data)
        for name, archive in [
            ("bad.3mf", b"fake"),
            ("partial.3mf", data[:-16]),
            ("unrelated.3mf", plate(member="notes.txt")),
            ("corrupt.3mf", data.replace(b"G28", b"G29")),
            ("bad:name.3mf", data),
        ]:
            (self.inbox / name).write_bytes(archive)
        with self.assertLogs(level="WARNING") as logs:
            self.assertEqual(self.invoke(), 1)
        self.assertEqual(len(logs.output), 5)
        self.assertEqual(self.sent, [("42", self.file.name, data)])

    def test_changes_during_settle_wait_for_a_second_stable_scan(self):
        data = plate()
        self.file.write_bytes(data[:10])
        self.sleep.side_effect = lambda _: self.file.write_bytes(data)
        self.assertEqual(self.invoke(), 0)
        self.docker.assert_not_called()
        self.sleep.side_effect = None
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(self.sent, [("42", self.file.name, data)])

    def test_failed_transfer_is_retried_then_unchanged_file_skipped(self):
        self.file.write_bytes(plate())
        self.docker.side_effect = [subprocess.CalledProcessError(1, "docker"), None]
        self.sleep.side_effect = [None, None, None, None, KeyboardInterrupt]
        with (
            patch.object(watcher.time, "monotonic", side_effect=[0, 5, 65, 70]),
            self.assertLogs(level="ERROR"),
            self.assertRaises(KeyboardInterrupt),
        ):
            self.invoke(once=False)
        self.assertEqual(self.docker.call_count, 2)
        self.sleep.side_effect = None
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(self.docker.call_count, 2)

    def test_reject_unsafe_configuration(self):
        for config in [{"owner": 0}, {"owner": -1}, {"state": self.inbox / "state"}]:
            with self.subTest(config=config), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.invoke(**config)
        self.docker.assert_not_called()
