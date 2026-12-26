"""Check the one-time offline entity conversion with synthetic data."""
import sqlite3
import tempfile
import unittest
from pathlib import Path

from scripts.migrate_metadata_translator import TABLES, migrate


class TranslatorMigrationTest(unittest.TestCase):
    def test_backup_and_conversion(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'translations.sqlite'
            db = sqlite3.connect(path)
            self.addCleanup(db.close)
            db.executescript("""
                PRAGMA user_version=2;
                PRAGMA journal_mode=WAL;
                CREATE TABLE jobs(state TEXT);
                CREATE TABLE worker(token TEXT);
                INSERT INTO jobs VALUES ('queued');
            """)
            for name in TABLES:
                db.execute(f'CREATE TABLE {name}(entity TEXT, value TEXT)')
                db.execute(f"INSERT INTO {name} VALUES ('123','untouched')")
            db.commit()
            with self.assertRaises(ValueError):
                migrate(path, True)
            db.execute("UPDATE jobs SET state='succeeded'")
            db.commit()
            migrate(path, False)
            self.assertFalse(list(path.parent.glob('*.bak')))
            migrate(path, True)
            old = sqlite3.connect(next(path.parent.glob('*.bak')))
            self.addCleanup(old.close)
            self.assertEqual(old.execute("PRAGMA user_version").fetchone(), (2,))
            self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (3,))
            for name in TABLES:
                self.assertEqual(old.execute(f'SELECT * FROM {name}').fetchone(), ('123', 'untouched'))
                self.assertEqual(db.execute(f'SELECT * FROM {name}').fetchone(), ('scene:123', 'untouched'))
            with self.assertRaises(ValueError):
                migrate(path, True)
