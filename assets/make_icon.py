"""Render the Stock Agent app icon as a 1024x1024 PNG (drawn at 4x, downsampled)."""
from PIL import Image, ImageDraw, ImageFilter, ImageChops
import sys, os

OUT = sys.argv[1] if len(sys.argv) > 1 else "stock-agent-icon.png"
FINAL = 1024
S = 4                      # supersample factor
W = FINAL * S

NAVY_TOP = (16, 40, 66)
NAVY_BOT = (6, 18, 34)
GREEN = (6, 199, 85)       # LINE green
GREEN_LIGHT = (92, 235, 150)
WHITE = (255, 255, 255)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


# ---------- background: rounded square with vertical gradient ----------
bg = Image.new("RGBA", (W, W), (0, 0, 0, 0))
grad = Image.new("RGB", (W, W))
gd = ImageDraw.Draw(grad)
for y in range(W):
    gd.line([(0, y), (W, y)], fill=lerp(NAVY_TOP, NAVY_BOT, y / W))

mask = Image.new("L", (W, W), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=int(W * 0.225), fill=255)
bg.paste(grad, (0, 0), mask)

# ---------- subtle grid ----------
grid = Image.new("RGBA", (W, W), (0, 0, 0, 0))
gdr = ImageDraw.Draw(grid)
for i in range(1, 6):
    y = int(W * (0.16 + i * 0.12))
    gdr.line([(int(W * 0.12), y), (int(W * 0.88), y)], fill=(255, 255, 255, 18), width=S * 2)
bg = Image.alpha_composite(bg, grid)

# ---------- chart geometry (inside circular safe zone) ----------
pts_n = [(0.17, 0.70), (0.31, 0.58), (0.43, 0.64), (0.57, 0.44), (0.68, 0.50), (0.83, 0.28)]
pts = [(int(x * W), int(y * W)) for x, y in pts_n]
line_w = int(W * 0.042)

# ---------- area fill under the line, fading downward ----------
area_mask = Image.new("L", (W, W), 0)
poly = pts + [(pts[-1][0], int(W * 0.86)), (pts[0][0], int(W * 0.86))]
ImageDraw.Draw(area_mask).polygon(poly, fill=255)
fade = Image.new("L", (W, W), 0)
fd = ImageDraw.Draw(fade)
y0, y1 = int(W * 0.28), int(W * 0.86)
for y in range(y0, y1):
    t = (y - y0) / (y1 - y0)
    fd.line([(0, y), (W, y)], fill=int(70 * (1 - t) ** 1.4))
area_mask = Image.composite(fade, Image.new("L", (W, W), 0), area_mask)
# fade the fill out horizontally toward the tip so there's no hard right edge
hfade = Image.new("L", (W, W), 255)
hd = ImageDraw.Draw(hfade)
x0, x1 = int(W * 0.62), int(W * 0.83)
for x in range(x0, x1 + 1):
    t = (x - x0) / (x1 - x0)
    hd.line([(x, 0), (x, W)], fill=int(255 * (1 - t) ** 1.2))
hd.rectangle([x1 + 1, 0, W, W], fill=0)
area_mask = ImageChops.multiply(area_mask, hfade)
area = Image.new("RGBA", (W, W), GREEN + (0,))
area.putalpha(area_mask)
bg = Image.alpha_composite(bg, area)

# ---------- glow behind the line ----------
glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ImageDraw.Draw(glow).line(pts, fill=GREEN + (255,), width=int(line_w * 1.6), joint="curve")
glow = glow.filter(ImageFilter.GaussianBlur(W * 0.035))
glow.putalpha(glow.getchannel("A").point(lambda a: int(a * 0.55)))
bg = Image.alpha_composite(bg, glow)

# ---------- the line itself ----------
line = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ld = ImageDraw.Draw(line)
ld.line(pts, fill=GREEN + (255,), width=line_w, joint="curve")
# round caps at both ends
r = line_w // 2
for p in (pts[0], pts[-1]):
    ld.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=GREEN + (255,))
bg = Image.alpha_composite(bg, line)

# ---------- "agent" node at the tip ----------
tip = pts[-1]
node = Image.new("RGBA", (W, W), (0, 0, 0, 0))
nd = ImageDraw.Draw(node)
R_outer = int(W * 0.075)
R_ring = int(W * 0.052)
R_core = int(W * 0.030)
# soft halo
halo = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ImageDraw.Draw(halo).ellipse(
    [tip[0] - R_outer, tip[1] - R_outer, tip[0] + R_outer, tip[1] + R_outer],
    fill=GREEN_LIGHT + (255,))
halo = halo.filter(ImageFilter.GaussianBlur(W * 0.02))
halo.putalpha(halo.getchannel("A").point(lambda a: int(a * 0.7)))
bg = Image.alpha_composite(bg, halo)
# ring (navy gap) + white core
nd.ellipse([tip[0] - R_ring, tip[1] - R_ring, tip[0] + R_ring, tip[1] + R_ring], fill=NAVY_BOT + (255,))
nd.ellipse([tip[0] - R_core, tip[1] - R_core, tip[0] + R_core, tip[1] + R_core], fill=WHITE + (255,))
bg = Image.alpha_composite(bg, node)

# ---------- downsample & save ----------
final = bg.resize((FINAL, FINAL), Image.LANCZOS)
final.save(OUT, "PNG")

# also a circular preview, since LINE shows profile photos cropped to a circle
circ_mask = Image.new("L", (FINAL, FINAL), 0)
ImageDraw.Draw(circ_mask).ellipse([0, 0, FINAL - 1, FINAL - 1], fill=255)
preview = Image.new("RGBA", (FINAL, FINAL), (0, 0, 0, 0))
preview.paste(final, (0, 0), circ_mask)
preview.save(os.path.splitext(OUT)[0] + "-circle-preview.png", "PNG")
print("wrote", OUT)
