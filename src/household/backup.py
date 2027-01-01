"""Hot SQLite backup, integrity verification, rotation, and restore."""

from __future__ import annotations

import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from household.config import get_db_path
from household.db import connect

BACKUP_PREFIX = "household-"
BACKUP_SUFFIX = ".db"
DEFAULT_KEEP = 14
_SAFE_TAG_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")


def get_backup_dir(db_path: Path | str | None = None) -> Path:
    """Return the default backup directory (`<db_dir>/backups`, typically `data/backups/`)."""
    resolved_db = Path(db_path).expanduser().resolve() if db_path is not None else get_db_path()
    return resolved_db.parent / "backups"


def _verify_sqlite_integrity(path: Path) -> str:
    conn = sqlite3.connect(str(path), timeout=10.0)
    try:
        row = conn.execute("PRAGMA integrity_check;").fetchone()
        result = str(row[0]) if row else "unknown"
    finally:
        conn.close()
    if result.lower() != "ok":
        raise RuntimeError(f"SQLite integrity_check failed for {path}: {result}")
    return result


def list_backups(
    *,
    db_path: Path | str | None = None,
    backup_dir: Path | str | None = None,
) -> list[dict[str, Any]]:
    """List backup snapshots newest-first."""
    bdir = Path(backup_dir).expanduser().resolve() if backup_dir is not None else get_backup_dir(db_path)
    if not bdir.exists():
        return []
    files = sorted(
        (p for p in bdir.iterdir() if p.is_file() and p.name.startswith(BACKUP_PREFIX) and p.name.endswith(BACKUP_SUFFIX)),
        key=lambda p: (p.name, p.stat().st_mtime),
        reverse=True,
    )
    out: list[dict[str, Any]] = []
    for p in files:
        st = p.stat()
        out.append(
            {
                "name": p.name,
                "path": str(p),
                "size_bytes": st.st_size,
                "modified_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).strftime(
                    "%Y-%m-%dT%H:%M:%SZ"
                ),
            }
        )
    return out


def run_backup(
    *,
    db_path: Path | str | None = None,
    backup_dir: Path | str | None = None,
    keep: int = DEFAULT_KEEP,
    verify: bool = True,
    now: datetime | None = None,
    tag: str | None = None,
) -> dict[str, Any]:
    """Perform an online SQLite hot backup into `backup_dir` and rotate older snapshots."""
    if keep < 1:
        raise ValueError("keep must be >= 1")
    src_path = Path(db_path).expanduser().resolve() if db_path is not None else get_db_path()
    if not src_path.exists():
        raise FileNotFoundError(f"Database not found: {src_path}")

    bdir = Path(backup_dir).expanduser().resolve() if backup_dir is not None else get_backup_dir(src_path)
    bdir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(bdir, 0o700)
    except OSError:
        pass

    ts = (now or datetime.now(timezone.utc)).strftime("%Y-%m-%d-%H%M%S")
    if tag:
        if not _SAFE_TAG_RE.match(tag):
            raise ValueError(
                f"Invalid backup tag {tag!r}: must match {_SAFE_TAG_RE.pattern}"
            )
        suffix = f"-{tag}"
    else:
        suffix = ""
    dest_path = bdir / f"{BACKUP_PREFIX}{ts}{suffix}{BACKUP_SUFFIX}"
    if not dest_path.resolve().is_relative_to(bdir):
        raise ValueError(f"Backup path escapes backup directory: {dest_path}")
    # Avoid collisions if run twice within the same second
    counter = 1
    while dest_path.exists():
        dest_path = bdir / f"{BACKUP_PREFIX}{ts}{suffix}-{counter}{BACKUP_SUFFIX}"
        counter += 1

    tmp_path = dest_path.with_suffix(".db.tmp")
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)
    src_conn = connect(src_path)
    dst_conn = sqlite3.connect(str(tmp_path), timeout=10.0)
    try:
        src_conn.backup(dst_conn)
    except Exception:
        dst_conn.close()
        src_conn.close()
        tmp_path.unlink(missing_ok=True)
        raise
    else:
        dst_conn.close()
        src_conn.close()

    try:
        integrity = _verify_sqlite_integrity(tmp_path) if verify else "skipped"
        os.replace(tmp_path, dest_path)
        try:
            os.chmod(dest_path, 0o600)
        except OSError:
            pass
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

    # Rotate older backups beyond `keep`
    existing = list_backups(db_path=src_path, backup_dir=bdir)
    removed: list[str] = []
    for old in existing[keep:]:
        try:
            Path(old["path"]).unlink(missing_ok=True)
            removed.append(old["name"])
        except OSError:
            pass

    remaining = list_backups(db_path=src_path, backup_dir=bdir)
    # Auto-resolve any open stale-backup warning task once a fresh verified backup completes.
    try:
        from household.engine import HouseholdEngine
        from household.warnings import resolve_warning_tasks

        resolve_warning_tasks(
            HouseholdEngine(db_path=src_path),
            "backup_stale",
            reason="Verified SQLite backup completed",
            actor="backup",
        )
    except Exception:
        pass
    return {
        "backup_path": str(dest_path),
        "name": dest_path.name,
        "size_bytes": dest_path.stat().st_size,
        "integrity": integrity,
        "keep": keep,
        "removed": removed,
        "total_backups": len(remaining),
    }


def restore_backup(
    backup_file: Path | str,
    *,
    db_path: Path | str | None = None,
    safety_backup: bool = True,
) -> dict[str, Any]:
    """Restore a verified SQLite backup snapshot into the live database."""
    src_backup = Path(backup_file).expanduser()
    dst_path = Path(db_path).expanduser().resolve() if db_path is not None else get_db_path()
    if not src_backup.exists():
        # Also allow passing just the filename inside data/backups/
        candidate = get_backup_dir(dst_path) / src_backup.name
        if candidate.exists():
            src_backup = candidate
        else:
            raise FileNotFoundError(f"Backup file not found: {backup_file}")
    src_backup = src_backup.resolve()

    integrity = _verify_sqlite_integrity(src_backup)

    safety_info: dict[str, Any] | None = None
    if safety_backup and dst_path.exists():
        safety_info = run_backup(
            db_path=dst_path,
            backup_dir=get_backup_dir(dst_path),
            keep=max(DEFAULT_KEEP, len(list_backups(db_path=dst_path)) + 1),
            tag="pre-restore",
        )

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dst_path.with_name(f".{dst_path.name}.restore-{os.getpid()}.tmp")
    src_conn = sqlite3.connect(str(src_backup), timeout=10.0)
    dst_conn = sqlite3.connect(str(tmp_path), timeout=10.0)
    try:
        src_conn.backup(dst_conn)
        dst_conn.execute("PRAGMA journal_mode = WAL;")
    except Exception:
        dst_conn.close()
        src_conn.close()
        tmp_path.unlink(missing_ok=True)
        raise
    else:
        dst_conn.close()
        src_conn.close()
    try:
        os.chmod(tmp_path, 0o600)
    except OSError:
        pass
    for sidecar in (Path(f"{dst_path}-wal"), Path(f"{dst_path}-shm")):
        try:
            sidecar.unlink(missing_ok=True)
        except OSError:
            pass
    os.replace(tmp_path, dst_path)

    return {
        "restored_from": str(src_backup),
        "db_path": str(dst_path),
        "integrity": integrity,
        "safety_backup": safety_info["backup_path"] if safety_info else None,
    }
