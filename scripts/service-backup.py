"""Manual or scheduled macOS backup. Never initializes a repository."""
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess as sp
import sys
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


def restic(*args):
    sp.run(["restic", "-r", ".", "--password-command", PASSWORD, *args],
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
    for tag, spec in tags.items():
        step = "source"
        try:
            path = source(spec)
            step = "backup"
            restic("backup", "--tag", tag, "--group-by", "tags", str(path))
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
