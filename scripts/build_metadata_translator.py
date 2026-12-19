"""Build reproducible Linux Raw Plugin binaries outside version control."""
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    build("metadata-translator", "./cmd/metadata-translator")
    build("whisperjav-headless-companion", ".")


def build(plugin, package):
    source = ROOT / "backend" / plugin
    for arch in ("amd64", "arm64"):
        target = ROOT / "plugins" / plugin / "bin" / f"linux-{arch}" / plugin
        target.parent.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ, GOOS="linux", GOARCH=arch, CGO_ENABLED="0")
        env.setdefault("GOCACHE", "/tmp/metadata-translator-go-cache")
        subprocess.run(["go", "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", str(target), package], cwd=source, env=env, check=True)
        target.chmod(0o755)
        print(f"Built {plugin} backend: linux-{arch}")


if __name__ == "__main__":
    main()
