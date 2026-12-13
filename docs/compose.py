from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "docs", "shots")
OUT = os.path.join(ROOT, "docs")

THEMES = [
    ("dracula", "Dracula", "#282A36", "#F8F8F2", "#BD93F9"),
    ("default-dark", "Default Dark", "#101010", "#CCCCCC", "#007ACC"),
    ("catppuccin", "Catppuccin", "#24273A", "#CAD3F5", "#C6A0F6"),
    ("solarized-light", "Solarized Light", "#FAF4E5", "#435155", "#CB4B16"),
]

FONT = r"C:\Windows\Fonts\segoeui.ttf"
FONTB = r"C:\Windows\Fonts\segoeuib.ttf"


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONTB if bold else FONT, size)
    except Exception:
        return ImageFont.load_default()


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def tight_crop(img, bg_hex, pad=18):
    bg = hexrgb(bg_hex)
    px = img.load()
    w, h = img.size
    x0, y0, x1, y1 = w, h, 0, 0
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > 8:
                if x < x0: x0 = x
                if y < y0: y0 = y
                if x > x1: x1 = x
                if y > y1: y1 = y
    if x1 <= x0 or y1 <= y0:
        return img
    return img.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)))


def build_showcase():
    ag_bg = "#282A36"
    gem_bg = "#131314"

    ag_panel = tight_crop(Image.open(os.path.join(SHOTS, "ag_panel_dracula.png")).convert("RGB"), ag_bg, 16)
    ag_pill = tight_crop(Image.open(os.path.join(SHOTS, "ag_pill_dracula.png")).convert("RGB"), ag_bg, 12)
    gem_panel = tight_crop(Image.open(os.path.join(SHOTS, "gem_panel.png")).convert("RGB"), gem_bg, 16)
    gem_pill = tight_crop(Image.open(os.path.join(SHOTS, "gem_pill.png")).convert("RGB"), gem_bg, 12)

    pad = 28
    head = 72
    gap = 18

    def make_card(title, subtitle, accent, bg_hex, fg_hex, panel, pill):
        w = max(panel.width, pill.width) + pad * 2
        h = head + panel.height + gap + pill.height + pad
        card = Image.new("RGB", (w, h), hexrgb(bg_hex))
        d = ImageDraw.Draw(card)
        d.ellipse((pad, 24, pad + 16, 40), fill=hexrgb(accent))
        d.text((pad + 26, 13), title, font=font(28, True), fill=hexrgb(fg_hex))
        d.text((pad + 26, 46), subtitle, font=font(17, False), fill=hexrgb("#9CA3AF"))
        card.paste(panel, (pad, head))
        card.paste(pill, (pad, head + panel.height + gap))
        return card

    c_ag = make_card(
        "Antigravity Overlay",
        "Квоты Gemini/Claude · синхронизация · тумблеры AG / Gemini",
        "#BD93F9", ag_bg, "#F8F8F2", ag_panel, ag_pill
    )
    c_gem = make_card(
        "Gemini Desktop Overlay",
        "5ч/нед лимиты · AI-бриф переноса чата (Fast) · 1-клик вход",
        "#60A5FA", gem_bg, "#E3E3E3", gem_panel, gem_pill
    )

    outer = 32
    mid_gap = 28
    W = outer * 2 + c_ag.width + mid_gap + c_gem.width
    H = outer * 2 + max(c_ag.height, c_gem.height)
    canvas = Image.new("RGB", (W, H), (14, 15, 20))
    canvas.paste(c_ag, (outer, outer))
    canvas.paste(c_gem, (outer + c_ag.width + mid_gap, outer))

    scale = 0.68
    canvas = canvas.resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "agg-showcase.png")
    canvas.save(out_path, optimize=True)
    print("agg-showcase.png", canvas.size)


def build_themes():
    cells = []
    for key, label, bg, fg, primary in THEMES:
        panel = tight_crop(Image.open(os.path.join(SHOTS, f"ag_panel_{key}.png")).convert("RGB"), bg, 16)
        pill = tight_crop(Image.open(os.path.join(SHOTS, f"ag_pill_{key}.png")).convert("RGB"), bg, 12)

        pad = 26
        head = 62
        gap = 16
        w = max(panel.width, pill.width) + pad * 2
        h = head + panel.height + gap + pill.height + pad
        cell = Image.new("RGB", (w, h), hexrgb(bg))
        d = ImageDraw.Draw(cell)
        d.ellipse((pad, 24, pad + 14, 38), fill=hexrgb(primary))
        d.text((pad + 24, 12), label, font=font(28, True), fill=hexrgb(fg))
        cell.paste(panel, (pad, head))
        cell.paste(pill, (pad, head + panel.height + gap))
        cells.append(cell)

    cols, rows = 2, 2
    gap_x = 28
    pad = 34
    cw = max(c.width for c in cells)
    ch = max(c.height for c in cells)
    W = pad * 2 + cw * cols + gap_x * (cols - 1)
    H = pad * 2 + ch * rows + gap_x * (rows - 1)
    canvas = Image.new("RGB", (W, H), (16, 17, 22))

    for i, cell in enumerate(cells):
        x = pad + (i % cols) * (cw + gap_x)
        y = pad + (i // cols) * (ch + gap_x)
        canvas.paste(cell, (x, y))

    scale = 0.62
    canvas = canvas.resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "panel-themes.png")
    canvas.save(out_path, optimize=True)
    print("panel-themes.png", canvas.size)


if __name__ == "__main__":
    build_showcase()
    build_themes()
