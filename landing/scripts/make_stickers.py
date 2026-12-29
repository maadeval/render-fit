#!/usr/bin/env python3
"""Render 3D scenes in Blender Cycles and post-process into pixel-art stickers.

Style reference: low-resolution nearest-neighbor pixels, reduced color palette with dither,
stepped white sticker cutline and soft offset shadow on a light background.
"""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
STICKER_DIR = ROOT / "landing" / "public" / "stickers"


def find_blender():
    if os.environ.get("BLENDER"):
        return os.environ["BLENDER"]
    mac = Path("/Applications/Blender.app/Contents/MacOS/Blender")
    if mac.exists():
        return str(mac)
    found = shutil.which("blender")
    if found:
        return found
    raise RuntimeError("Blender 5.3 not found; set BLENDER=/path/to/blender")


def dilate_disk(mask, radius):
    """Binary morphological dilation with a Euclidean disk in low-res pixel space."""
    h, w = mask.shape
    pad = radius + 1
    padded = np.pad(mask, pad, mode="constant", constant_values=False)
    out = np.zeros_like(mask, dtype=bool)
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            if dx * dx + dy * dy <= radius * radius + 1:
                out |= padded[pad + dy : pad + dy + h, pad + dx : pad + dx + w]
    return out


def pixel_sticker(raw_png, out_png, target_width, scale=4, colors=28, border_px=3):
    img = Image.open(raw_png).convert("RGBA")
    arr = np.asarray(img)
    ys, xs = np.where(arr[:, :, 3] > 24)
    if len(xs) == 0:
        raise RuntimeError(f"{raw_png} rendered empty")
    crop = img.crop((max(0, int(xs.min()) - 8), max(0, int(ys.min()) - 8),
                     min(img.width, int(xs.max()) + 9), min(img.height, int(ys.max()) + 9)))

    aspect = crop.height / crop.width
    low_w = int(target_width)
    low_h = max(16, int(round(low_w * aspect)))

    # Premultiplied box downscale avoids dark fringes on antialiased edges
    c_arr = np.asarray(crop, dtype=np.float32) / 255.0
    alpha = c_arr[:, :, 3:4]
    premult = np.concatenate([c_arr[:, :, :3] * alpha, alpha], axis=2)
    pre_img = Image.fromarray((premult.clip(0, 1) * 255).round().astype(np.uint8), mode="RGBA")
    small = pre_img.resize((low_w, low_h), Image.Resampling.BOX)
    s_arr = np.asarray(small, dtype=np.float32) / 255.0

    mask = s_arr[:, :, 3] >= 0.36
    safe_a = np.maximum(s_arr[:, :, 3:4], 1e-4)
    rgb = np.where(mask[:, :, None], (s_arr[:, :, :3] / safe_a).clip(0, 1), 1.0)
    rgb_u8 = (rgb * 255).round().astype(np.uint8)

    # Quantize to reduced palette with classic pixel-art dithering
    quant = Image.fromarray(rgb_u8, mode="RGB").quantize(
        colors=colors,
        method=Image.Quantize.MEDIANCUT,
        dither=Image.Dither.FLOYDSTEINBERG,
    ).convert("RGB")
    q_rgb = np.asarray(quant, dtype=np.uint8)

    # Pad low-res canvas for stepped white sticker cutline + shadow room
    margin = border_px + 6
    H, W = low_h + margin * 2, low_w + margin * 2
    m_pad = np.zeros((H, W), dtype=bool)
    m_pad[margin : margin + low_h, margin : margin + low_w] = mask
    rgb_pad = np.full((H, W, 3), 255, dtype=np.uint8)
    rgb_pad[margin : margin + low_h, margin : margin + low_w] = q_rgb

    sticker_mask = dilate_disk(m_pad, border_px)
    rim_mask = dilate_disk(sticker_mask, 1) & ~sticker_mask

    # Compose low-res pixel sticker (white cutline + crisp subtle warm-gray outer hairline + quantized art)
    low_rgba = np.zeros((H, W, 4), dtype=np.uint8)
    low_rgba[rim_mask] = (224, 220, 212, 235)
    low_rgba[sticker_mask] = (255, 255, 255, 255)
    low_rgba[m_pad, :3] = rgb_pad[m_pad]
    low_rgba[m_pad, 3] = 255

    up_sticker = Image.fromarray(low_rgba, mode="RGBA").resize((W * scale, H * scale), Image.Resampling.NEAREST)

    # Soft offset drop shadow behind the stepped white sticker cutline
    shadow_low = np.zeros((H, W), dtype=np.uint8)
    shadow_low[sticker_mask] = 52
    shadow_up = Image.fromarray(shadow_low, mode="L").resize((W * scale, H * scale), Image.Resampling.NEAREST)
    shadow_blur = shadow_up.filter(ImageFilter.GaussianBlur(radius=scale * 2.6))

    canvas = Image.new("RGBA", (W * scale + scale * 3, H * scale + scale * 4), (0, 0, 0, 0))
    shadow_layer = Image.new("RGBA", canvas.size, (22, 20, 17, 0))
    shadow_alpha = Image.new("L", canvas.size, 0)
    shadow_alpha.paste(shadow_blur, (scale * 2, scale * 3))
    shadow_layer.putalpha(shadow_alpha)

    canvas = Image.alpha_composite(canvas, shadow_layer)
    fg_layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    fg_layer.paste(up_sticker, (0, 0))
    canvas = Image.alpha_composite(canvas, fg_layer)

    out_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_png, optimize=True)
    print(f"[stickers] wrote {out_png.name}: {canvas.width}x{canvas.height} ({out_png.stat().st_size // 1024} KB)")


def main():
    blender = find_blender()
    with tempfile.TemporaryDirectory(prefix="rf-stickers-") as tmp:
        raw = Path(tmp)
        subprocess.run(
            [
                blender,
                "-b",
                "--factory-startup",
                "--python-exit-code",
                "1",
                "-P",
                str(Path(__file__).with_name("blender_stickers.py")),
                "--",
                str(raw),
            ],
            check=True,
        )
        pixel_sticker(raw / "hero-atelier.png", STICKER_DIR / "hero-atelier.png", target_width=184, scale=4, colors=32, border_px=3)
        pixel_sticker(raw / "stage-skp.png", STICKER_DIR / "stage-skp.png", target_width=108, scale=5, colors=26, border_px=3)
        pixel_sticker(raw / "stage-cycles.png", STICKER_DIR / "stage-cycles.png", target_width=108, scale=5, colors=28, border_px=3)
        pixel_sticker(raw / "stage-web.png", STICKER_DIR / "stage-web.png", target_width=108, scale=5, colors=28, border_px=3)


if __name__ == "__main__":
    main()
