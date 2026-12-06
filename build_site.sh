#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
python_bin="${PYTHON:-.venv/bin/python}"
if [[ ! -x "$python_bin" ]] && ! command -v "$python_bin" >/dev/null 2>&1; then
    echo 'Run make setup first, or set PYTHON to a Python with requirements-dev.txt installed.' >&2
    exit 1
fi
exec "$python_bin" scripts/plugins.py build --output "${1:-_site/main}"
