#!/usr/bin/env bash
# Rebound Legacy14909a staging: Node owns verified assembly; dpkg owns the DEB.
set -euo pipefail
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exec node "$PROJECT_ROOT/scripts/stage-linux-package.mjs" --desktop "$@"
