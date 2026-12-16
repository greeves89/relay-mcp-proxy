#!/bin/sh
set -eu
cd "$(dirname "$0")"
command -v python3 >/dev/null || { echo "Bitte Python 3 installieren." >&2; exit 1; }
exec python3 -B install.py "$@"
