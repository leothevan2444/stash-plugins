"""Offline v2 to v3 migration for Metadata Translator v0.7.0."""

import argparse
import datetime
import os
from pathlib import Path
import sqlite3

TABLES = ("sources", "translations", "epochs", "items", "draft_scenes", "library_scenes")


def migrate(path, apply):
    uri = path.resolve().as_uri()
    mode = "rw" if apply else "ro"
    db = sqlite3.connect(f"{uri}?mode={mode}", uri=True, isolation_level=None)
    try:
        db.execute("BEGIN IMMEDIATE" if apply else "BEGIN")
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version != 2:
            raise ValueError(f"Expected schema 2, found {version}")
        if db.execute("SELECT 1 FROM worker UNION ALL SELECT 1 FROM jobs WHERE state IN ('queued','preparing') LIMIT 1").fetchone():
            raise ValueError("Wait for translation jobs to finish before migrating")
        counts = {}
        for name in TABLES:
            count, invalid = db.execute(
                f"SELECT count(*), count(CASE WHEN entity IS NULL OR entity='' OR entity GLOB '*[^0-9]*' THEN 1 END) FROM {name}"
            ).fetchone()
            if invalid:
                raise ValueError(f"Unexpected entity in {name}")
            counts[name] = count
        print("Source row counts", counts)
        if not apply:
            return
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        backup = path.with_name(f"{path.name}.{stamp}.v2.bak")
        with backup.open("xb"):
            os.chmod(backup, 0o600)
        # Hold the reserved writer lock while a separate reader snapshots the WAL.
        source = sqlite3.connect(f"{uri}?mode=ro", uri=True)
        copy = sqlite3.connect(backup)
        try:
            source.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Backup integrity check failed")
        finally:
            source.close()
            copy.close()
        print("Verified backup", backup.name)
        for name in TABLES:
            if db.execute(f"UPDATE {name} SET entity='scene:' || entity").rowcount != counts[name]:
                raise ValueError(f"Unexpected update count in {name}")
        db.execute("PRAGMA user_version=3")
        if db.execute("PRAGMA foreign_key_check").fetchone() or db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Database integrity check failed")
        db.commit()
        print("Migrated to schema 3")
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("--apply", action="store_true", help="Back up and migrate in one maintenance window")
    args = parser.parse_args()
    migrate(args.database, args.apply)
