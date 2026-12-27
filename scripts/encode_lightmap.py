"""Turn the float bakes into WebP: the light, and the share of direct sun in it.

The light becomes a WebP the browser can use, and write its range into space.json.

Stored as sRGB(light / range), so the GPU decodes it for free. Usage: encode_lightmap.py work_dir out_dir
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def main(work, out):
    light = np.load(Path(work) / "lightmap.npy")
    light = np.nan_to_num(light).clip(0)
    top = float(np.percentile(light.max(axis=2), 99.7))
    value = (light / top).clip(0, 1)
    value = np.where(value <= 0.0031308, value * 12.92, 1.055 * value ** (1 / 2.4) - 0.055) * 255
    value += np.random.default_rng(1).random(value.shape) - 0.5  # dither: no bands in the shadows
    path = Path(out) / "lightmap.webp"
    Image.fromarray(value.round().clip(0, 255).astype("uint8")).save(path, quality=90, method=5)
    info = json.loads((Path(work) / "space.json").read_text())
    info["lightmapRange"] = top

    # Sun over its full strength facing it: visibility * cosine, 0..1, linear.
    sun = np.nan_to_num(np.load(Path(work) / "sunlight.npy"))[:, :, 0] * np.pi / (info["sun"]["strength"] * info["sun"]["color"][0])
    Image.fromarray((sun.clip(0, 1) * 255).round().astype("uint8")).save(Path(out) / "sunlight.webp", quality=85, method=5)
    (Path(out) / "space.json").write_text(json.dumps(info, indent=1))
    print(f"[lightmap] {light.shape[1]} px, range {top:.2f}, {path.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main(*sys.argv[1:3])
