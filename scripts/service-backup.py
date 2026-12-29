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
import stat
import subprocess as sp
import sys
import tarfile
import tempfile
from threading import Timer
import time

CONFIG = Path.home() / ".config/bootstrap/service-backup.json"
STATE = Path.home() / ".local/state/bootstrap/service-backup"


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
        at = item.stat().st_mtime
        now = time.time()
        if not -60 <= now - at <= 36 * 3600:
            raise ValueError()
        return item, min(at, now)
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
    return root, None


def unpack(stream, root):
    with tarfile.open(fileobj=stream, mode="r|", bufsize=65536) as archive:
        first = archive.next()
        if not first or first.name != "index.json" or not first.isfile() or first.size > 32 * 1024**2:
            raise ValueError()
        index = json.load(archive.extractfile(first))
        at, files = index["at"], index["files"]
        if not -60 <= time.time() - at <= 36 * 3600 or not isinstance(files, dict) or not files:
            raise ValueError()
        while (entry := archive.next()) is not None:
            name = entry.name
            if (not entry.isfile() or name not in files or name.startswith("/") or
                    any(p in ("", ".", "..") for p in name.split("/"))):
                raise ValueError()
            if min(shutil.disk_usage(root).free, shutil.disk_usage(".").free) < entry.size + 1024**3:
                raise OSError(28, "space")
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            with path.open("xb") as dst, archive.extractfile(entry) as src:
                for block in iter(lambda: src.read(1024**2), b""):
                    digest.update(block)
                    dst.write(block)
            if digest.hexdigest() != files.pop(name):
                raise ValueError()
        if files:
            raise ValueError()
        return min(at, time.time())


def pull(spec, root):
    host, name, key = spec["ssh"], spec["export"], Path(spec["identity"])
    if (not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9._-]*@[a-zA-Z0-9.-]+", host) or
            not re.fullmatch("[a-z0-9-]+", name) or not key.is_absolute()):
        raise ValueError()
    args = ["/usr/bin/ssh", "-F", "/dev/null", "-4", "-T", "-i", regular(key), "-oBatchMode=yes",
            "-oIdentitiesOnly=yes", "-oIdentityAgent=none", "-oForwardAgent=no", "-oForwardX11=no",
            "-oClearAllForwardings=yes", "-oControlMaster=no", "-oControlPath=none",
            "-oStrictHostKeyChecking=yes", "-oConnectTimeout=10", "-oServerAliveInterval=15",
            "-oServerAliveCountMax=2", host, name]
    with sp.Popen(args, stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL) as proc:
        timer = Timer(1800, proc.kill)
        timer.start()
        try:
            at = unpack(proc.stdout, root)
            # Consume tar padding before checking the SSH exit status.
            while proc.stdout.read(65536):
                pass
            if proc.wait():
                raise ValueError()
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()
    db, = root.glob(spec["sqlite"])
    if db.suffix == ".gz":
        with gzip.open(db, "rb") as src, (root.parent / "check.db").open("xb") as dst:
            for block in iter(lambda: src.read(1024**2), b""):
                if shutil.disk_usage(root).free < len(block) + 1024**3:
                    raise OSError(28, "space")
                dst.write(block)
        db = root.parent / "check.db"
    with closing(sqlite3.connect(db.as_uri() + "?immutable=1", uri=True)) as conn:
        if not conn.execute("PRAGMA page_count").fetchone()[0] or conn.execute(
                "PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError()
    if db == root.parent / "check.db":
        db.unlink()
    return at


def clean_pulls():
    if STATE.is_symlink() or STATE.stat().st_uid != os.getuid():
        raise ValueError()
    STATE.chmod(0o700)
    for path in STATE.glob("pull-*"):
        st = path.lstat()
        if (re.fullmatch("pull-[a-z0-9_]{8}", path.name) and st.st_uid == os.getuid()
                and stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o700
                and (path / ".service-backup").is_file() and not (path / ".service-backup").is_symlink()):
            shutil.rmtree(path)


def restic(*args):
    sp.run(["restic", "-r", ".", "--insecure-no-password", *args],
           check=True, stdout=sp.DEVNULL, stderr=sp.DEVNULL)


def log(tag, step, exc):
    code = getattr(exc, "returncode", None) or getattr(exc, "errno", None) or type(exc).__name__
    print(time.strftime("%F %T"), tag, step, code, file=sys.stderr)


def run(cfg):
    tags = cfg["sources"]
    if not tags or not all(re.fullmatch("[a-z0-9-]+", tag) for tag in tags):
        raise ValueError()
    checked = STATE / ".checked"
    started = STATE / ".started"
    prune_failed = STATE / ".prune-failed"
    check_failed = STATE / ".check-failed"
    if sys.argv[1:] == ["--status"]:
        now = time.time()
        if prune_failed.exists() or check_failed.exists():
            return 1
        if any(not (STATE / tag).is_file() or now - (STATE / tag).stat().st_mtime > 48 * 3600
               for tag in tags):
            return 1
        if not checked.is_file():
            return int(started.exists())  # Allow upgrades until the first backup attempt.
        return int(now - checked.stat().st_mtime > 14 * 86400)
    cleanup_failed = False
    try:
        clean_pulls()
        started.touch()
    except Exception as exc:
        log("repository", "cleanup", exc)
        cleanup_failed = True
    mount(cfg)
    if shutil.disk_usage(".").free < 1024**3:
        raise OSError(28, "space")
    restic("unlock")
    failed = cleanup_failed
    for tag, spec in sorted(tags.items(), key=lambda pair: "ssh" in pair[1]):
        if cleanup_failed and "ssh" in spec:
            continue
        step = "source"
        try:
            args = ("backup", "--tag", tag, "--group-by", "tags")
            if "ssh" in spec:
                with tempfile.TemporaryDirectory(prefix="pull-", dir=STATE) as tmp:
                    (Path(tmp) / ".service-backup").touch()
                    root = Path(tmp) / "data"
                    root.mkdir()
                    step = "pull"
                    at = pull(spec, root)
                    step = "backup"
                    restic(*args, str(root))
            else:
                path, at = source(spec)
                step = "backup"
                restic(*args, str(path))
            step = "forget"
            restic("forget", "--tag", tag, "--group-by", "tags", "--keep-daily", "7",
                   "--keep-weekly", "4")
            stamp = STATE / tag
            if at is None:
                stamp.touch()
            else:
                with tempfile.NamedTemporaryFile(dir=STATE, delete=False) as fresh:
                    os.utime(fresh.name, (at, at))
                    os.replace(fresh.name, stamp)
        except Exception as exc:
            log(tag, step, exc)
            failed = True
    try:
        restic("prune")
        prune_failed.unlink(missing_ok=True)
    except Exception as exc:
        prune_failed.touch()
        log("repository", "prune", exc)
        failed = True
    if check_failed.exists() or not checked.exists() or time.time() - checked.stat().st_mtime >= 7 * 86400:
        try:
            restic("check", "--read-data")
            checked.touch()
            check_failed.unlink(missing_ok=True)
        except Exception as exc:
            check_failed.touch()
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
