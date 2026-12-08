#!/usr/bin/env bash
# Build the installable KernelSU module zip from this repo.
#   ./build.sh   ->  <id>-v<version>.zip  (contents at the zip root)
set -euo pipefail
cd "$(dirname "$0")"

NAME="$(sed -n 's/^id=//p' module.prop | head -1)"
VER="$(sed -n 's/^version=//p' module.prop | head -1)"
OUT="${NAME}-v${VER}.zip"

OUT="$OUT" python3 - <<'PY'
import os, sys, zipfile
out = os.environ["OUT"]
if os.path.exists(out):
    os.remove(out)
skip_dirs = {".git", ".github", "dist"}
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk("."):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for f in sorted(files):
            p = os.path.join(root, f)
            if p == "./" + out or p.endswith(".zip"):
                continue
            z.write(p, os.path.relpath(p, "."))
print("built", out)
PY

ls -lh "$OUT"
