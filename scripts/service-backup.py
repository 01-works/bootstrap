"""Manual or scheduled macOS backup. Never initializes a repository."""
from contextlib import closing
import gzip
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import sqlite3
import subprocess as sp
import sys
import tempfile
import time

CONFIG = Path.home() / ".config/bootstrap/service-backup.json"
STATE = Path.home() / ".local/state/bootstrap/service-backup"
PASSWORD = "/usr/bin/security find-generic-password -s bootstrap.restic -a backup -w"


def mount(cfg):
    volume = Path(cfg["volume"])
    if volume.parent != Path("/Volumes") or volume.resolve(strict=True) != volume:
        raise ValueError()
    dev = volume.stat().st_dev
    info = plistlib.loads(sp.check_output(["/usr/sbin/diskutil", "info", "-plist", volume],
                                         stderr=sp.DEVNULL))
    repo = volume / cfg["repository"]
    if (info["MountPoint"] != str(volume) or info["VolumeUUID"] != cfg["uuid"]
            or repo.parent != volume or repo.resolve(strict=True) != repo
            or dev == volume.parent.stat().st_dev):
        raise ValueError()
    os.chdir(repo)
    if Path(".").stat().st_dev != dev:
        raise ValueError()


def regular(path):
    if path.is_symlink() or not path.is_file() or not path.stat().st_size:
        raise ValueError()
    return path


def source(spec):
    root = Path(spec["path"])
    if not root.is_absolute() or root.is_symlink() or not root.is_dir():
        raise ValueError()
    if "latest" in spec:
        item = regular(max(root.glob(spec["latest"]), key=lambda p: p.stat().st_mtime))
        if time.time() - item.stat().st_mtime > 36 * 3600:
            raise ValueError()
        return item
    if "daily" in spec:
        root /= time.strftime(spec["daily"])
        data = root / spec["data"]
        if root.is_symlink() or data.is_symlink() or not data.is_dir():
            raise ValueError()
        revision = regular(root / spec["revision"]).read_text()
        with regular(root / spec["dump"]).open("rb") as dump:
            if not revision.strip() or dump.read(5) != b"PGDMP":
                raise ValueError()
        if "usage" in revision.splitlines():
            regular(root / spec["usage"])
    if not any(root.iterdir()):
        raise ValueError()
    return root


SSH = "/usr/bin/ssh -T -oBatchMode=yes -oStrictHostKeyChecking=yes -oConnectTimeout=10 -oServerAliveInterval=15 -oServerAliveCountMax=2 -oClearAllForwardings=yes"


def digest(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError()
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def pull(spec, root):
    host, name = spec["ssh"], spec["export"]
    if not all(re.fullmatch("[a-z0-9][a-z0-9-]*", x) for x in (host, name)):
        raise ValueError()
    index = json.loads(sp.check_output([*SSH.split(), host, name, "index"],
                                       stderr=sp.DEVNULL, timeout=180))
    if not -60 <= time.time() - index["at"] <= 36 * 3600:
        raise ValueError()
    files = index["files"]
    if not files or any(not re.fullmatch("[a-zA-Z0-9._/-]+", key) or
                        Path(key).is_absolute() or ".." in Path(key).parts for key in files):
        raise ValueError()
    # Reuse yesterday's single file as the delta base even when its date changed.
    if root.is_symlink():
        raise ValueError()
    old = list(root.iterdir())
    if len(files) == len(old) == 1 and old[0].is_file() and "/" not in next(iter(files)):
        old[0].rename(root / next(iter(files)))
    for path in sorted(root.rglob("*"), reverse=True):
        if path.is_symlink():
            raise ValueError()
        if path.is_file() and str(path.relative_to(root)) not in files:
            path.unlink()
        elif path.is_dir() and not any(path.iterdir()):
            path.rmdir()
    sp.run(["/usr/bin/rsync", "-rc", "-e", SSH, "--rsync-path=" + name, host + ":./",
            str(root) + "/"], check=True, timeout=900, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    if any(p.is_symlink() for p in root.rglob("*")):
        raise ValueError()
    if {str(p.relative_to(root)): digest(p) for p in root.rglob("*") if not p.is_dir()} != files:
        raise ValueError()
    db, = root.glob(spec["sqlite"])
    if db.suffix == ".gz":
        with gzip.open(db, "rb") as src, (root.parent / "check.db").open("xb") as dst:
            shutil.copyfileobj(src, dst)
        db = root.parent / "check.db"
    with closing(sqlite3.connect(db.as_uri() + "?immutable=1", uri=True)) as conn:
        if not conn.execute("PRAGMA page_count").fetchone()[0] or conn.execute(
                "PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError()


def restic(*args, cwd=None):
    sp.run(["restic", "-r", "." if cwd is None else os.getcwd(), "--password-command", PASSWORD, *args], cwd=cwd,
           check=True, stdout=sp.DEVNULL, stderr=sp.DEVNULL)


def log(tag, step, exc):
    code = getattr(exc, "returncode", None) or getattr(exc, "errno", None) or type(exc).__name__
    print(time.strftime("%F %T"), tag, step, code, file=sys.stderr)


def run(cfg):
    tags = cfg["sources"]
    if not tags or not all(re.fullmatch("[a-z0-9-]+", tag) for tag in tags):
        raise ValueError()
    if sys.argv[1:] == ["--status"]:
        return int(any(not (STATE / tag).exists() or
                       time.time() - (STATE / tag).stat().st_mtime > 48 * 3600 for tag in tags))
    mount(cfg)
    if shutil.disk_usage(".").free < 1024**3:
        raise OSError(28, "space")
    restic("unlock")
    failed = False
    for tag, spec in sorted(tags.items(), key=lambda pair: "ssh" in pair[1]):
        step = "source"
        try:
            args = ("backup", "--tag", tag, "--group-by", "tags")
            if "ssh" in spec:
                with tempfile.TemporaryDirectory(prefix="pull-", dir=STATE) as tmp:
                    root = Path(tmp) / "data"
                    root.mkdir()
                    if (STATE / tag).exists():
                        step = "restore"
                        restic("restore", "latest", "--tag", tag, "--target", tmp)
                    step = "pull"
                    pull(spec, root)
                    step = "backup"
                    restic(*args, "--force", "data", cwd=tmp)
            else:
                path = source(spec)
                step = "backup"
                restic(*args, str(path))
            step = "forget"
            restic("forget", "--tag", tag, "--group-by", "tags", "--keep-daily", "7",
                   "--keep-weekly", "4")
            (STATE / tag).touch()
        except Exception as exc:
            log(tag, step, exc)
            failed = True
    try:
        restic("prune")
    except Exception as exc:
        log("repository", "prune", exc)
        failed = True
    checked = STATE / ".checked"
    if not checked.exists() or time.time() - checked.stat().st_mtime >= 7 * 86400:
        try:
            restic("check", "--read-data")
            checked.touch()
        except Exception as exc:
            log("repository", "check", exc)
            failed = True
    return int(failed)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if not sys.argv[1:]:
            STATE.mkdir(parents=True, exist_ok=True)
            sp.run(["/usr/bin/lockf", "-k", "-t", "0", STATE / ".lock",
                    sys.executable, "-I", __file__, "--locked"], check=True)
            sys.exit(0)
        if sys.argv[1:] not in (["--locked"], ["--status"]):
            raise ValueError()
        sys.exit(run(json.loads(CONFIG.read_text())))
    except Exception as exc:
        if sys.argv[1:] or not isinstance(exc, sp.CalledProcessError):
            log("repository", "setup", exc)
        if not sys.argv[1:]:
            sp.run(["/usr/bin/osascript", "-e",
                    'display notification "백업 로그를 확인하세요." with title "서비스 백업 실패"'],
                   stderr=sp.DEVNULL)
        sys.exit(1)
