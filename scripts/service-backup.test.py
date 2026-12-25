import importlib.util
import io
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


    def test_cleanup_failure_still_backs_up_local_sources(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(backup, "mount"), \
                patch.object(backup, "restic"), patch.object(backup, "STATE", Path(tmp)), \
                patch.object(backup, "clean_pulls", side_effect=PermissionError), patch.object(backup, "log"):
            (Path(tmp) / "sample").touch()
            tags = {str(i): {"path": tmp} for i in range(4)}
            self.assertEqual(backup.run(dict(sources=tags)), 1)
            self.assertTrue(all((Path(tmp) / tag).exists() for tag in tags))

    def test_remote_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            db = base / "copy.db"
            with backup.closing(backup.sqlite3.connect(db)) as conn:
                conn.execute("CREATE TABLE sample(id)")
            at = int(time.time()) - 30 * 3600
            spec = dict(ssh="example@example", identity=str(db), export="copy", sqlite="*.db")

            def receive(name="copy.db", data=db.read_bytes(), age=0, missing=False, wrong=False):
                root = Path(tempfile.mkdtemp(dir=tmp))
                stream = io.BytesIO()
                sha = backup.hashlib.sha256(data).hexdigest()
                index = {"at": at - age, "files": {name: "bad" if wrong else sha}}
                with backup.tarfile.open(fileobj=stream, mode="w") as archive:
                    for key, body in [("index.json", backup.json.dumps(index).encode()), (name, data)]:
                        if missing and key == name:
                            continue
                        header = backup.tarfile.TarInfo(key)
                        header.size = len(body)
                        archive.addfile(header, io.BytesIO(body))
                stream.seek(0)
                with patch.object(backup.sp, "Popen") as popen:
                    proc = popen.return_value.__enter__.return_value
                    proc.stdout = stream
                    proc.wait.return_value = 0
                    return backup.pull(spec, root)

            self.assertEqual(receive(), at)
            for bad in [dict(name="../out"), dict(age=7 * 3600), dict(missing=True), dict(wrong=True)]:
                with self.assertRaises(ValueError):
                    receive(**bad)
            with self.assertRaises(backup.sqlite3.DatabaseError):
                receive(data=b"invalid")
            self.assertFalse((base / "out").exists())

    def test_restart_and_source_timestamp(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(backup, "mount"), \
                patch.object(backup, "restic"), patch.object(backup, "STATE", Path(tmp)):
            state = Path(tmp)
            stale = Path(tempfile.mkdtemp(prefix="pull-", dir=tmp))
            (stale / ".service-backup").touch()
            (stale / "plaintext").touch()
            keep = state / "pull-other123"
            keep.mkdir()
            (state / "pull-abcdefgh").symlink_to(keep)
            cfg = dict(sources={"remote": {"ssh": "example"}})
            at = int(time.time()) - 30 * 3600
            with patch.object(backup, "pull", return_value=at):
                self.assertEqual(backup.run(cfg), 0)
                self.assertEqual(backup.run(cfg), 0)
            self.assertEqual((state / "remote").stat().st_mtime, at)
            self.assertFalse(stale.exists())
            self.assertTrue(keep.exists())
            self.assertTrue((state / "pull-abcdefgh").is_symlink())
            with patch("sys.argv", ["backup", "--status"]), patch.object(time, "time", return_value=at + 49 * 3600):
                self.assertEqual(backup.run(cfg), 1)

    def test_offline_remote_runs_last_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(backup, "mount"), \
                patch.object(backup, "restic") as restic, patch.object(backup, "STATE", Path(tmp)), \
                patch.object(backup, "pull", side_effect=TimeoutError) as pull, patch.object(backup, "log"):
            (Path(tmp) / "sample").touch()
            cfg = dict(sources={"remote": {"ssh": "example"}, "local": {"path": tmp}})
            self.assertEqual(backup.run(cfg), 1)
            self.assertTrue((Path(tmp) / "local").exists())
            self.assertFalse(pull.call_args.args[1].exists())
            self.assertFalse((Path(tmp) / "remote").exists())
            self.assertEqual(restic.call_args_list[1].args[2], "local")


if __name__ == "__main__":
    unittest.main()
