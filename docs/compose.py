from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "docs", "shots")
OUT = os.path.join(ROOT, "docs")

THEMES = [
    ("dracula", "Dracula", "#282A36", "#F8F8F2", "#38BDF8"),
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


def tight_crop(img, bg_hex, pad=16):
    bg = hexrgb(bg_hex)
    px = img.load()
    w, h = img.size
    x0, y0, x1, y1 = w, h, 0, 0
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > 8:
                if x < x0:
                    x0 = x
                if y < y0:
                    y0 = y
                if x > x1:
                    x1 = x
                if y > y1:
                    y1 = y
    if x1 <= x0 or y1 <= y0:
        return img
    return img.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)))


def round_card(img, radius=18, border_rgb=(44, 48, 62)):
    w, h = img.size
    mask = Image.new("L", (w, h), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, fill=255)
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    out.paste(img.convert("RGBA"), (0, 0), mask)
    od = ImageDraw.Draw(out)
    od.rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, outline=border_rgb + (255,), width=2)
    return out


def make_section_card(title, subtitle, accent, bg_hex, fg_hex, items, gap=18, pad=26, head=74):
    w = max(it.width for it in items) + pad * 2
    h = head + sum(it.height for it in items) + gap * max(0, len(items) - 1) + pad
    card = Image.new("RGB", (w, h), hexrgb(bg_hex))
    d = ImageDraw.Draw(card)
    d.ellipse((pad, 24, pad + 14, 38), fill=hexrgb(accent))
    d.text((pad + 24, 13), title, font=font(26, True), fill=hexrgb(fg_hex))
    d.text((pad + 24, 45), subtitle, font=font(16, False), fill=hexrgb("#94A3B8"))
    y = head
    for it in items:
        card.paste(it, (pad, y))
        y += it.height + gap
    return card


def build_showcase():
    """Главный коллаж: Antigravity Overlay (v2.1.1) + Gemini Desktop Overlay + Системный трей Win11."""
    ag_bg = "#282A36"
    gem_bg = "#131314"
    tray_bg = "#121319"

    ag_panel = tight_crop(Image.open(os.path.join(SHOTS, "ag_panel_dracula.png")).convert("RGB"), ag_bg, 14)
    ag_pill = tight_crop(Image.open(os.path.join(SHOTS, "ag_pill_dracula.png")).convert("RGB"), ag_bg, 10)
    gem_panel = tight_crop(Image.open(os.path.join(SHOTS, "gem_panel_compact.png")).convert("RGB"), gem_bg, 14)
    gem_pill = tight_crop(Image.open(os.path.join(SHOTS, "gem_pill.png")).convert("RGB"), gem_bg, 10)
    tray_img = tight_crop(Image.open(os.path.join(SHOTS, "tray_menu.png")).convert("RGB"), tray_bg, 16)

    c_ag = make_section_card(
        "Antigravity Overlay",
        "Карточки · Team Premium (~XX%) · AI Pro (XX%) · v2.1.1",
        "#38BDF8", ag_bg, "#F8F8F2", [ag_panel, ag_pill]
    )
    c_gem = make_section_card(
        "Gemini Desktop Overlay",
        "5ч / нед лимиты · AI-бриф переноса чата · 1-клик вход",
        "#60A5FA", gem_bg, "#E3E3E3", [gem_panel, gem_pill]
    )
    c_tray = make_section_card(
        "Трей Windows 11",
        "Модули AG / Gemini · автозапуск · апдейт",
        "#34D399", tray_bg, "#ECEEF2", [tray_img]
    )

    outer = 28
    gap = 24
    max_h = max(c_ag.height, c_gem.height, c_tray.height)
    W = outer * 2 + c_ag.width + c_gem.width + c_tray.width + gap * 2
    H = outer * 2 + max_h
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    x = outer
    for c in (c_ag, c_gem, c_tray):
        rc = round_card(c)
        canvas.alpha_composite(rc, (x, outer))
        x += c.width + gap

    scale = 0.62
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "agg-showcase.png")
    final.save(out_path, optimize=True)
    print("agg-showcase.png", final.size)


def build_ag_details():
    """Детальный разбор нового оверлея Antigravity v2.1.1: Popover-тултип, 429, тарифы и вкладка Claude."""
    ag_bg = "#282A36"

    tip_img = tight_crop(Image.open(os.path.join(SHOTS, "ag_tooltip.png")).convert("RGB"), ag_bg, 14)
    lim_img = tight_crop(Image.open(os.path.join(SHOTS, "ag_429_badges.png")).convert("RGB"), ag_bg, 14)
    cld_img = tight_crop(Image.open(os.path.join(SHOTS, "ag_claude_tab.png")).convert("RGB"), ag_bg, 14)

    c_left = make_section_card(
        "Кастомный Popover-тултип (~XX%)",
        "Калибровка · шаги · трафик (вх/кэш/вых) · 429 · выход трат",
        "#38BDF8", ag_bg, "#F8F8F2", [tip_img]
    )
    c_mid = make_section_card(
        "Бейджи планов и статус 429",
        "Team Premium / Team Std / AI Pro / AI Plus · кнопка «Сбросить»",
        "#FB7185", ag_bg, "#F8F8F2", [lim_img]
    )
    c_right = make_section_card(
        "Вкладка Claude & GPT",
        "Отдельные квоты 3P-моделей · подсказка PAYG для Team",
        "#FBBF24", ag_bg, "#F8F8F2", [cld_img]
    )

    outer = 28
    gap = 24
    max_h = max(c_left.height, c_mid.height, c_right.height)
    W = outer * 2 + c_left.width + c_mid.width + c_right.width + gap * 2
    H = outer * 2 + max_h
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    x = outer
    for c in (c_left, c_mid, c_right):
        canvas.alpha_composite(round_card(c), (x, outer))
        x += c.width + gap

    scale = 0.56
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "ag-overlay-details.png")
    final.save(out_path, optimize=True)
    print("ag-overlay-details.png", final.size)


def build_tray_and_settings():
    """Все настройки и меню управления: трей Windows 11, настройки переноса Gemini и выпадающие меню Antigravity."""
    ag_bg = "#282A36"
    gem_bg = "#131314"
    tray_bg = "#121319"

    tray_img = tight_crop(Image.open(os.path.join(SHOTS, "tray_menu.png")).convert("RGB"), tray_bg, 16)
    gem_full = tight_crop(Image.open(os.path.join(SHOTS, "gem_panel.png")).convert("RGB"), gem_bg, 14)
    ag_sort = tight_crop(Image.open(os.path.join(SHOTS, "ag_menu_sort.png")).convert("RGB"), ag_bg, 14)
    ag_add = tight_crop(Image.open(os.path.join(SHOTS, "ag_menu_add.png")).convert("RGB"), ag_bg, 14)

    c_tray = make_section_card(
        "Меню системного трея",
        "Тумблеры AG/Gemini · автозапуск · обновления · сброс кэша · удаление",
        "#34D399", tray_bg, "#ECEEF2", [tray_img]
    )
    c_ag_menus = make_section_card(
        "Меню оверлея Antigravity",
        "Сортировка по 5ч / нед / сбросу · добавление через OAuth или текущий АГ",
        "#38BDF8", ag_bg, "#F8F8F2", [ag_sort, ag_add], gap=18
    )
    c_gem_set = make_section_card(
        "Настройки переноса чата (Gemini)",
        "Режим (Выкл / Текущий / Выбор) · AI-бриф (Fast) / Локально · экспорт .md",
        "#60A5FA", gem_bg, "#E3E3E3", [gem_full]
    )

    outer = 28
    gap = 24
    # Левая колонка: трей + компактные меню AG друг под другом (или 3 колонки рядом)
    left_w = max(c_tray.width, c_ag_menus.width)
    # Выравниваем по ширине и ставим 3 колонки в один ряд — так высота компактнее и лучше читается в README
    max_h = max(c_tray.height, c_ag_menus.height, c_gem_set.height)
    W = outer * 2 + c_tray.width + c_ag_menus.width + c_gem_set.width + gap * 2
    H = outer * 2 + max_h
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    x = outer
    for c in (c_tray, c_ag_menus, c_gem_set):
        canvas.alpha_composite(round_card(c), (x, outer))
        x += c.width + gap

    scale = 0.56
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "tray-and-settings.png")
    final.save(out_path, optimize=True)
    print("tray-and-settings.png", final.size)


def build_themes():
    """Сетка 2x2 тем оформления для обновлённого Antigravity Overlay v2.1.1."""
    cells = []
    for key, label, bg, fg, primary in THEMES:
        panel = tight_crop(Image.open(os.path.join(SHOTS, f"ag_panel_{key}.png")).convert("RGB"), bg, 14)
        pill = tight_crop(Image.open(os.path.join(SHOTS, f"ag_pill_{key}.png")).convert("RGB"), bg, 10)
        cell = make_section_card(label, "Адаптация под цвета темы Antigravity", primary, bg, fg, [panel, pill], gap=16, pad=24, head=68)
        cells.append(cell)

    cols, rows = 2, 2
    gap_x = 26
    pad = 30
    cw = max(c.width for c in cells)
    ch = max(c.height for c in cells)
    W = pad * 2 + cw * cols + gap_x * (cols - 1)
    H = pad * 2 + ch * rows + gap_x * (rows - 1)
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    for i, cell in enumerate(cells):
        x = pad + (i % cols) * (cw + gap_x)
        y = pad + (i // cols) * (ch + gap_x)
        canvas.alpha_composite(round_card(cell), (x, y))

    scale = 0.60
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "panel-themes.png")
    final.save(out_path, optimize=True)
    print("panel-themes.png", final.size)


if __name__ == "__main__":
    build_showcase()
    build_ag_details()
    build_tray_and_settings()
    build_themes()
