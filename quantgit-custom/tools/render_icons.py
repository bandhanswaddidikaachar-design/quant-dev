"""Render QuantGit PNG icons (logo.png, favicon.png, apple-touch-icon.png) matching logo.svg.

Run locally: python tools/render_icons.py   (needs Pillow)
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
IMG = ROOT / "custom" / "public" / "assets" / "img"
SS = 4  # supersampling factor


def render(size: int) -> Image.Image:
    s = size * SS
    k = s / 64.0
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(14 * k), fill="#1f2328")
    w = int(6 * k)
    r = 15 * k
    cx = cy = 30 * k
    d.ellipse([cx - r - w / 2, cy - r - w / 2, cx + r + w / 2, cy + r + w / 2], outline="#ffffff", width=w)
    d.line([39 * k, 39 * k, 50 * k, 50 * k], fill="#ffffff", width=w)
    for x, y in ((39 * k, 39 * k), (50 * k, 50 * k)):
        d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill="#ffffff")
    dot = 5 * k
    d.ellipse([cx - dot, cy - dot, cx + dot, cy + dot], fill="#3fb950")
    return im.resize((size, size), Image.LANCZOS)


def main() -> None:
    IMG.mkdir(parents=True, exist_ok=True)
    render(512).save(IMG / "logo.png")
    render(180).save(IMG / "favicon.png")
    render(180).save(IMG / "apple-touch-icon.png")


if __name__ == "__main__":
    main()
