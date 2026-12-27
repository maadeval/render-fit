#!/bin/bash
# SketchUp file -> everything the web page needs, in web/public/space.
# Usage: scripts/build_space.sh spaces/<name>.json [--preview]
set -euo pipefail
cd "$(dirname "$0")/.."
config=${1:?usage: scripts/build_space.sh spaces/<name>.json [--preview]}
name=$(basename "$config" .json)
work=work/$name
public=web/public/space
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
npx gltf-transform webp "$out/scene.glb" "$out/scene.glb" --quality 88 > /dev/null
previous=$work/previous  # kept until the new space is in place
rm -rf "$previous"
mkdir -p "$(dirname "$public")"
if [ -d "$public" ]; then mv "$public" "$previous"; fi
if ! mv "$out" "$public"; then
  if [ -d "$previous" ]; then mv "$previous" "$public"; fi
  exit 1
fi
rm -rf "$previous"
du -ch "$public"/*
