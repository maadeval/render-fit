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

rm -rf "$out"
mkdir -p "$out"
"$python" -I scripts/skp_export.py "$source" "$work"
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
mkdir -p "$spaces"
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
previous=$work/previous  # kept until the new space is in place
rm -rf "$previous"
if [ -d "$public" ]; then mv "$public" "$previous"; fi
if ! { mv "$out" "$public" && mv "$work/index.json" "$spaces/index.json"; }; then
  rm -rf "$public"
  if [ -d "$previous" ]; then mv "$previous" "$public"; fi
  exit 1
fi
rm -rf "$previous"
du -ch "$public"/*
