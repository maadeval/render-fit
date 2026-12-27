"""Derive a tileable normal map from every colour texture (SketchUp files only carry colour).

Usage: texture_maps.py work/<space>
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def blur(a, r):
    """Tileable box blur, applied twice."""
    for _ in range(2):
        for axis in (0, 1):
            a = sum(np.roll(a, k, axis) for k in range(-r, r + 1)) / (2 * r + 1)
    return a


def main(folder):
    folder = Path(folder)
    for material in json.loads((folder / "scene.json").read_text())["materials"]:
        if not material["texture"]:
            continue
        path = folder / material["texture"]["file"]
        image = Image.open(path).convert("RGB")
        image.thumbnail((2048, 2048))
        height = np.asarray(image.convert("L"), float) / 255
        # Keep grain and joints, drop the slow colour changes between boards.
        height = blur(height, 1) - blur(height, 12)
        dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 4
        dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 4
        n = np.dstack([-dx, dy, np.ones_like(dx)])
        n /= np.linalg.norm(n, axis=2, keepdims=True)
        out = path.with_name(path.stem + "-normal.png")
        Image.fromarray(((n * 0.5 + 0.5) * 255).round().astype("uint8")).save(out)
        print(out.name, image.size)


if __name__ == "__main__":
    main(sys.argv[1])
