#!/bin/sh
set -eu
plugin_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) exec "$plugin_dir/bin/linux-amd64/whisperjav-headless-companion" ;;
  Linux:aarch64|Linux:arm64) exec "$plugin_dir/bin/linux-arm64/whisperjav-headless-companion" ;;
  *) printf '%s\n' '{"output":{"version":1,"ok":false,"error":{"code":"unsupported_platform","message":"WhisperJAV Headless Companion requires Linux amd64 or arm64."}}}' ;;
esac
