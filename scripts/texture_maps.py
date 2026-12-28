"""Prepare every colour texture for the page: its size, and a tileable normal map (SketchUp files only carry colour).

While all of them fit in MEMORY they keep their size. Past that, each one gets the pixels its surface can show:
<name>-web.png or .jpg replaces the original, and only large surfaces keep a normal map.
Usage: texture_maps.py work/<space>
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

MEMORY = 700e6  # bytes on the graphics card, mipmaps included
RELIEF = 2048  # pixels, longest side of a normal map
LARGE = 1.0  # square metres from which relief is worth a second texture
Image.MAX_IMAGE_PIXELS = None  # architects paste whole plans as textures


def blur(a, r):
    """Tileable box blur, applied twice."""
    for _ in range(2):
        for axis in (0, 1):
            a = sum(np.roll(a, k, axis) for k in range(-r, r + 1)) / (2 * r + 1)
    return a


def fit(size, side):
    scale = min(1, side / max(size))
    return max(1, round(size[0] * scale)), max(1, round(size[1] * scale))


def choose(textures):
    """Longest side of each texture, or None when they all fit as they are."""
    def cost(sides, relief):
        """Four bytes a pixel and a third more for mipmaps, at the sizes main() writes."""
        return sum((np.prod(fit(t["pixels"], s)) + r * np.prod(fit(t["pixels"], min(s, RELIEF)))) * 4 * 4 / 3
                   for t, s, r in zip(textures, sides, relief))

    full = [max(t["pixels"]) for t in textures]  # kept as they are, whatever their size
    if cost(full, [True] * len(textures)) <= MEMORY:
        return None
    relief = [t["area"] > LARGE for t in textures]
    density = 2000  # pixels per metre
    while True:
        # One repeat of the texture spans `repeat` metres. A plan or picture used once may take more than a tile.
        sides = [int(np.clip(t["repeat"] * density, 32, 4096 if t["repeat"] > 5 else 2048)) for t in textures]
        if cost(sides, relief) <= MEMORY or density < 50:
            print(f"[textures] {len(textures)} reduced to {density:.0f} px per metre, {cost(sides, relief) / 1e6:.0f} MB on the graphics card")
            return sides
        density *= 0.8


def main(folder):
    folder = Path(folder)
    textures = [m for m in json.loads((folder / "scene.json").read_text())["materials"] if m["texture"]]
    # What an earlier run made. A material may itself be called "web" or "normal": its texture stays.
    originals = {folder / t["texture"]["file"] for t in textures}
    for old in {*folder.glob("textures/*-normal.png"), *folder.glob("textures/*-web.*")} - originals:
        old.unlink()
    for t in textures:
        t["path"] = folder / t["texture"]["file"]
        with Image.open(t["path"]) as image:
            t["pixels"] = image.size
    sides = choose(textures)
    for i, t in enumerate(textures):
        path, image = t["path"], Image.open(t["path"])
        if sides and max(image.size) > sides[i]:
            clear = image.mode in ("RGBA", "LA") or "transparency" in image.info
            image = image.convert("RGBA" if clear else "RGB").resize(fit(image.size, sides[i]), Image.LANCZOS)
            image.save(path.with_name(f"{path.stem}-web{'.png' if clear else '.jpg'}"), quality=93)
        if sides and t["area"] <= LARGE:
            continue
        image = image.convert("RGB")
        image.thumbnail((RELIEF, RELIEF))
        height = np.asarray(image.convert("L"), float) / 255
        # Keep grain and joints, drop the slow colour changes between boards.
        height = blur(height, 1) - blur(height, 12)
        dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 4
        dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 4
        n = np.dstack([-dx, dy, np.ones_like(dx)])
        n /= np.linalg.norm(n, axis=2, keepdims=True)
        Image.fromarray(((n * 0.5 + 0.5) * 255).round().astype("uint8")).save(path.with_name(path.stem + "-normal.png"))
    print(f"[textures] {len(textures)} ready")


if __name__ == "__main__":
    main(sys.argv[1])
