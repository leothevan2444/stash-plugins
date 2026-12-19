"""Shared local/CI validation and Stash source packaging."""

import argparse
import ast
import hashlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


def files_in(directory):
    files = []
    for path in sorted(directory.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Symlinks cannot be packaged: {path}")
        if path.name in {"node_modules", "__pycache__", ".venv", ".env", ".git"}:
            raise ValueError(f"Move development files outside the plugin directory: {path}")
        if path.is_file():
            files.append(path)
    return files


def local_reference(directory, value):
    if not isinstance(value, str) or not value:
        raise ValueError(f"Invalid file reference in {directory}: {value!r}")
    if value.startswith(("https://", "http://")):
        return
    path = (directory / value).resolve()
    if not path.is_relative_to(directory.resolve()) or not path.exists():
        raise ValueError(f"Missing file or path outside plugin directory: {directory / value}")


def plugins(root):
    entries = []
    ids = set()
    plugin_root = root / "plugins"
    for manifest in sorted(plugin_root.rglob("*.yml")):
        plugin_id = manifest.stem
        directory = manifest.parent
        if directory.parent != plugin_root or directory.name != plugin_id:
            raise ValueError(f"Expected plugins/<id>/<id>.yml: {manifest}")
        if not re.fullmatch(r"[A-Za-z0-9_-]+", plugin_id) or plugin_id in ids:
            raise ValueError(f"Invalid or duplicate plugin ID: {plugin_id}")
        ids.add(plugin_id)
        data = yaml.safe_load(manifest.read_text())
        if not isinstance(data, dict):
            raise ValueError(f"Expected a YAML mapping: {manifest}")
        for field in ("name", "version"):
            if not isinstance(data.get(field), str) or not data[field].strip():
                raise ValueError(f"{manifest}: {field} must be a non-empty string (quote versions)")
        if not isinstance(data.get("description", ""), str):
            raise ValueError(f"{manifest}: description must be a string")
        ui = data.get("ui") or {}
        if not isinstance(ui, dict):
            raise ValueError(f"{manifest}: ui must be a mapping")
        for field in ("javascript", "css"):
            refs = ui.get(field, [])
            if not isinstance(refs, list):
                raise ValueError(f"{manifest}: ui.{field} must be a list")
            for reference in refs:
                local_reference(directory, reference)
        assets = ui.get("assets") or {}
        if not isinstance(assets, dict):
            raise ValueError(f"{manifest}: ui.assets must be a mapping")
        for reference in assets.values():
            local_reference(directory, reference)
        files = files_in(directory)
        dependencies = []
        for line in manifest.read_text().splitlines():
            if line.startswith("# requires:"):
                dependencies.extend(line.partition(":")[2].replace(",", " ").split())
        entries.append((manifest, data, files, dependencies))
    for manifest, _, _, dependencies in entries:
        if set(dependencies) - ids or manifest.stem in dependencies:
            raise ValueError(f"{manifest}: invalid package dependencies: {dependencies}")
    return entries


def check(root):
    entries = plugins(root)
    for _, _, files, _ in entries:
        for path in files:
            if path.suffix == ".py":
                ast.parse(path.read_text(), filename=str(path))
            elif path.suffix in {".js", ".mjs", ".cjs"}:
                subprocess.run(["node", "--check", str(path)], check=True)
    print(f"Validated {len(entries)} plugin(s).")
    return entries


def build(root, output):
    output = output.resolve()
    site = (root / "_site").resolve()
    if not output.is_relative_to(site):
        raise ValueError("Build output must be _site or one of its subdirectories")
    entries = check(root)
    # Stage first so invalid metadata leaves the previous build intact.
    with tempfile.TemporaryDirectory(prefix="stash-plugins-") as temporary:
        staging = Path(temporary)
        index = []
        for manifest, data, files, dependencies in entries:
            plugin_id = manifest.stem
            relative = manifest.parent.relative_to(root).as_posix()
            inputs = [relative]
            if plugin_id in ("metadata-translator", "whisperjav-headless-companion"):
                inputs += [f"backend/{plugin_id}", "scripts/build_metadata_translator.py"]
            commit = git(root, "log", "-1", "--format=%h", "--", *inputs) or "uncommitted"
            timestamp = git(root, "log", "-1", "--format=%ct", "--", *inputs) or "0"
            updated = datetime.fromtimestamp(int(timestamp), timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            archive = staging / f"{plugin_id}.zip"
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
                for path in files:
                    info = zipfile.ZipInfo(path.relative_to(manifest.parent).as_posix())
                    info.compress_type = zipfile.ZIP_DEFLATED
                    info.external_attr = (path.stat().st_mode & 0xFFFF) << 16
                    package.writestr(info, path.read_bytes())
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            version = f"{data['version']}-{commit}"
            if git(root, "status", "--porcelain", "--untracked-files=all", "--", *inputs):
                version += f"-local.{digest[:12]}"
            record = {
                "id": plugin_id,
                "name": data["name"],
                "metadata": {"description": data.get("description", "")},
                "version": version,
                "date": updated,
                "path": archive.name,
                "sha256": digest,
            }
            if dependencies:
                record["requires"] = dependencies
            index.append(record)
        (staging / "index.yml").write_text(yaml.safe_dump(index, sort_keys=False, allow_unicode=True))
        if output.exists():
            shutil.rmtree(output)
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(staging, output)
    print(f"Built {len(index)} package(s): {output / 'index.yml'}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("check", "build"))
    parser.add_argument("--output", type=Path, default=Path("_site/main"))
    args = parser.parse_args()
    try:
        if args.command == "check":
            check(ROOT)
        else:
            build(ROOT, ROOT / args.output)
    except (ValueError, OSError, yaml.YAMLError, subprocess.CalledProcessError, SyntaxError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
