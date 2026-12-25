import importlib.util
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("backup", Path(__file__).with_name("service-backup.py"))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class BackupTest(unittest.TestCase):
    def test_incomplete_daily_does_not_block_next_source(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(backup, "mount"), \
                patch.object(backup, "restic") as restic, patch.object(backup, "STATE", Path(tmp)):
            root = Path(tmp)
            with self.assertRaises(ValueError):
                backup.source(dict(path=tmp))
            daily = root / "day"
            daily.mkdir()
            (daily / "files").mkdir()
            (daily / "rev").write_text("v1\nusage\n")
            (daily / "dump").write_bytes(b"PGDMP")
            item = dict(path=tmp, daily="day", revision="rev", dump="dump", data="files", usage="extra")
            cfg = dict(sources={"first": item, "second": {"path": tmp}})
            with patch.object(backup, "log") as log:
                self.assertEqual(backup.run(cfg), 1)
                log.assert_called_once()
            self.assertFalse((root / "first").exists())
            self.assertTrue((root / "second").exists())
            restic.assert_any_call("check", "--read-data")
            (daily / "extra").touch()
            with self.assertRaises(ValueError):
                backup.source(item)
            (daily / "extra").write_bytes(b"ok")
            restic.reset_mock()
            def fail_prune(command, *args):
                if command == "prune":
                    raise OSError()
                self.assertNotIn("--prune", args)
            restic.side_effect = fail_prune
            with patch.object(backup, "log") as log:
                self.assertEqual(backup.run(cfg), 1)
                self.assertEqual(log.call_args.args[:2], ("repository", "prune"))
            self.assertEqual([c.args[0] for c in restic.call_args_list],
                             ["unlock", "backup", "forget", "backup", "forget", "prune"])
            with patch("sys.argv", ["backup", "--status"]):
                self.assertEqual(backup.run(cfg), 0)
                old = time.time() - 49 * 3600
                os.utime(root / "first", (old, old))
                self.assertEqual(backup.run(cfg), 1)


if __name__ == "__main__":
    unittest.main()
