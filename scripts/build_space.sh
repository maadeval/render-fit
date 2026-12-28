#!/bin/bash
# SketchUp file -> everything the web page needs, in web/public/spaces/<name>.
# Usage: scripts/build_space.sh spaces/<name>.json [--preview]
set -euo pipefail
cd "$(dirname "$0")/.."
config=${1:?usage: scripts/build_space.sh spaces/<name>.json [--preview]}
name=$(basename "$config" .json)
work=work/$name
spaces=web/public/spaces
public=$spaces/$name
out=$work/out  # published only once everything worked
python=.venv/bin/python
blender=${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}
source=$("$python" -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["source"])' "$config")

previous=$work/previous  # the published space, kept until the new one is in place

# Hold a lock file through a descriptor of this shell: the system lets go of it however the build ends.
lock() {
  "$python" -I -c 'import fcntl, sys; fcntl.flock(int(sys.argv[1]), fcntl.LOCK_EX | (fcntl.LOCK_NB if sys.argv[2:] else 0))' "$@"
}

# Put back the space of a build killed halfway through publishing.
recover() {
  if [ -d "$previous" ] && [ ! -d "$public" ]; then mv "$previous" "$public"; fi
  rm -rf "$previous"
}

# In a subshell, so that the lock and the ignored signals end with it.
publish() (
  mkdir -p "$spaces"
  exec 8> work/index.lock
  lock 8  # one build at a time from reading the list to replacing it
  # This space's entry in the list the page reads, leaving the others where they are.
  "$python" -I - "$name" "$out/space.json" "$spaces/index.json" "$work/index.json" <<'EOF'
import json, sys
from pathlib import Path

name, space, index, out = sys.argv[1], *map(Path, sys.argv[2:])
entries = json.loads(index.read_text("utf-8")) if index.exists() else []
entry = {"name": name, "title": json.loads(space.read_text("utf-8")).get("title") or name}
if any(e["name"] == name for e in entries):
    entries = [entry if e["name"] == name else e for e in entries]
else:
    entries.append(entry)
out.write_text(json.dumps(entries, indent=1, ensure_ascii=False) + "\n", "utf-8")
EOF
  trap '' INT TERM HUP  # nothing stops between the moves, which take no time
  if [ -d "$public" ]; then mv "$public" "$previous"; fi
  if ! { mv "$out" "$public" && mv "$work/index.json" "$spaces/index.json"; }; then
    rm -rf "$public"
    recover
    exit 1
  fi
  rm -rf "$previous"
)

mkdir -p "$work"
exec 9> "$work/build.lock"
if ! lock 9 now 2> /dev/null; then
  echo "$name is already being built" >&2
  exit 1
fi
recover
rm -rf "$out"
mkdir -p "$out"
"$python" -I scripts/skp_export.py "$source" "$work"
"$python" -I scripts/check_space.py "$config" "$work"  # a config that cannot work stops here, not after the bake
"$python" -I scripts/texture_maps.py "$work"
log=$work/blender.log
if ! "$blender" -b --factory-startup --python-exit-code 1 -P blender/build.py -- "$config" "$work" "$out" "${@:2}" > "$log" 2>&1; then
  tail -20 "$log"
  echo "Blender failed, full log in $log" >&2
  exit 1
fi
grep -E '^\[' "$log"
"$python" -I scripts/encode_lightmap.py "$work" "$out"
node scripts/pack_web.mjs "$out"
publish
du -ch "$public"/*
# Last, where it is seen. Counted from the export, because a repeated build does not simplify again.
"$python" -I - "$work/geometry.npz" <<'EOF'
import sys

import numpy as np

sys.path.insert(0, "scripts")
from skp_export import TRIANGLES

placed = len(np.load(sys.argv[1])["front"])
if placed > TRIANGLES:
    print(f"warning: {placed} triangles placed, over the budget of {TRIANGLES} even after simplifying: the page may be slow")
EOF
