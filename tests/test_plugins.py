import hashlib
import importlib.util
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

import yaml

spec = importlib.util.spec_from_file_location("plugins", Path(__file__).resolve().parents[1] / "scripts/plugins.py")
plugins = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugins)


class PackagingTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / "plugins").mkdir()
        self.output = self.root / "_site/main"
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Packaging test")
        self.git("commit", "--allow-empty", "-qm", "Initial")

    def git(self, *args):
        return plugins.git(self.root, *args)

    def fixture(self, plugin_id="example"):
        directory = self.root / "plugins" / plugin_id
        directory.mkdir()
        manifest = directory / f"{plugin_id}.yml"
        manifest.write_text(yaml.safe_dump({
            "name": "测试: example",
            "description": "A description: with YAML punctuation # and Unicode 中文",
            "version": "0.1.0",
            "ui": {"javascript": ["main.js"]},
        }, allow_unicode=True))
        (directory / "main.js").write_text("console.log('example');\n")
        return manifest

    def index(self):
        return yaml.safe_load((self.output / "index.yml").read_text())

    def test_empty_repository_produces_valid_index(self):
        plugins.build(self.root, self.output)
        self.assertEqual(self.index(), [])

    def test_archive_contents_checksum_and_reproducibility(self):
        self.fixture()
        self.git("add", "plugins")
        self.git("commit", "-qm", "Add plugin")
        plugins.build(self.root, self.output)
        record = self.index()[0]
        archive = self.output / record["path"]
        first = archive.read_bytes()
        self.assertEqual(record["sha256"], hashlib.sha256(first).hexdigest())
        self.assertEqual(record["name"], "测试: example")
        self.assertNotIn("-local.", record["version"])
        with zipfile.ZipFile(archive) as package:
            self.assertEqual(set(package.namelist()), {"example.yml", "main.js"})
        plugins.build(self.root, self.output)
        self.assertEqual(first, archive.read_bytes())

    def test_uncommitted_content_gets_distinct_versions(self):
        manifest = self.fixture()
        plugins.build(self.root, self.output)
        first = self.index()[0]["version"]
        (manifest.parent / "main.js").write_text("console.log('changed');\n")
        plugins.build(self.root, self.output)
        second = self.index()[0]["version"]
        self.assertIn("-local.", first)
        self.assertNotEqual(first, second)

    def test_missing_or_escaping_references_preserve_previous_build(self):
        manifest = self.fixture()
        plugins.build(self.root, self.output)
        original = (self.output / "index.yml").read_bytes()
        for reference in ("missing.js", "../../outside.js"):
            (self.root / "outside.js").write_text("// outside\n")
            data = yaml.safe_load(manifest.read_text())
            data["ui"]["javascript"] = [reference]
            manifest.write_text(yaml.safe_dump(data))
            with self.assertRaises(ValueError):
                plugins.build(self.root, self.output)
            self.assertEqual(original, (self.output / "index.yml").read_bytes())

    def test_dependencies(self):
        manifest = self.fixture()
        manifest.write_text("# requires: helper\n" + manifest.read_text())
        with self.assertRaises(ValueError):
            plugins.check(self.root)
        self.fixture("helper")
        plugins.build(self.root, self.output)
        self.assertEqual(self.index()[0]["requires"], ["helper"])

    def test_invalid_script_fails_build(self):
        manifest = self.fixture()
        (manifest.parent / "main.js").write_text("function { invalid")
        with self.assertRaises(subprocess.CalledProcessError):
            plugins.build(self.root, self.output)

    def test_reject_symlinks_and_output_outside_site(self):
        manifest = self.fixture()
        (manifest.parent / "link").symlink_to(manifest)
        with self.assertRaises(ValueError):
            plugins.check(self.root)
        with self.assertRaises(ValueError):
            plugins.build(self.root, self.root)


if __name__ == "__main__":
    unittest.main()
