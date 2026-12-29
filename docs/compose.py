from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "docs", "shots")
OUT = os.path.join(ROOT, "docs")

THEME_CELLS = [
    ("ag_panel_dracula.png", "Antigravity · Dracula", "Адаптация под тёмную палитру Dracula · v2.1.6", "#282A36", "#F8F8F2", "#94A3B8", "#BD93F9", (44, 48, 62)),
    ("ag_panel_default-dark.png", "Antigravity · Default Dark", "Адаптация под базовую тёмную тему · v2.1.6", "#141416", "#E4E4E7", "#94A3B8", "#3B82F6", (44, 48, 62)),
    ("gem_panel_compact.png", "Gemini · Material 3 Dark", "Тёмная тема Material 3 в поле ввода · v2.1.6", "#131314", "#E3E3E3", "#9AA0A6", "#A8C7FA", (44, 48, 62)),
    ("ag_panel_catppuccin.png", "Antigravity · Catppuccin", "Адаптация под мягкую палитру Catppuccin · v2.1.6", "#24273A", "#CAD3F5", "#94A3B8", "#C6A0F6", (44, 48, 62)),
    ("ag_panel_solarized-light.png", "Antigravity · Solarized Light", "Светлая тема с контрастными акцентами · v2.1.6", "#FAF4E5", "#3B4A4F", "#657B83", "#CB4B16", (215, 206, 185)),
    ("gem_panel_light.png", "Gemini · Material 3 Light", "Светлая тема Material 3 в поле ввода · v2.1.6", "#FFFFFF", "#1F1F1F", "#5F6368", "#0B57D0", (212, 220, 232)),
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


def make_section_card(title, subtitle, accent, bg_hex, fg_hex, items, gap=18, pad=26, head=76, sub_hex="#94A3B8"):
    w = max(it.width for it in items) + pad * 2
    h = head + sum(it.height for it in items) + gap * max(0, len(items) - 1) + pad
    card = Image.new("RGB", (w, h), hexrgb(bg_hex))
    d = ImageDraw.Draw(card)
    d.ellipse((pad, 24, pad + 14, 38), fill=hexrgb(accent))
    d.text((pad + 24, 13), title, font=font(26, True), fill=hexrgb(fg_hex))
    d.text((pad + 24, 46), subtitle, font=font(16, False), fill=hexrgb(sub_hex))
    y = head
    for it in items:
        card.paste(it, (pad, y))
        y += it.height + gap
    return card


def make_tier_strip(target_w, bg_hex, surface_hex, border_hex, label_hex, title, rows):
    """Аккуратная карточка с 3 режимами ширины встроенного триггера (wide / mid / narrow) в масштабе 1:1."""
    pad_x = 22
    pad_y = 18
    head_h = 34
    row_gap = 14
    item_gap = 18
    tag_gap = 8

    f_head = font(18, True)
    f_tag = font(14, True)

    row_heights = []
    for row in rows:
        rh = max(img.height for _, img in row)
        row_heights.append(rh)

    total_h = pad_y * 2 + head_h + sum(row_heights) + row_gap * max(0, len(rows) - 1)
    strip = Image.new("RGB", (target_w, total_h), hexrgb(bg_hex))
    d = ImageDraw.Draw(strip)
    d.rounded_rectangle(
        (0, 0, target_w - 1, total_h - 1),
        radius=20,
        fill=hexrgb(surface_hex),
        outline=hexrgb(border_hex),
        width=2,
    )
    d.text((pad_x, pad_y - 2), title, font=f_head, fill=hexrgb(label_hex))

    y = pad_y + head_h
    for row_idx, row in enumerate(rows):
        rh = row_heights[row_idx]
        x = pad_x
        for tag, img in row:
            tb = d.textbbox((0, 0), tag, font=f_tag)
            tw = tb[2] - tb[0]
            th = tb[3] - tb[1]
            pill_w = tw + 18
            pill_h = th + 10
            py = y + (rh - pill_h) // 2
            d.rounded_rectangle(
                (x, py, x + pill_w, py + pill_h),
                radius=10,
                fill=hexrgb(bg_hex),
                outline=hexrgb(border_hex),
                width=1,
            )
            d.text((x + 9, py + 4 - tb[1]), tag, font=f_tag, fill=hexrgb(label_hex))
            x += pill_w + tag_gap
            iy = y + (rh - img.height) // 2
            if x + img.width > target_w - pad_x + 2:
                raise ValueError(f"Tier strip overflow on row {row_idx} ({tag}): {x + img.width} > {target_w - pad_x}")
            strip.paste(img, (x, iy))
            x += img.width + item_gap
        y += rh + row_gap
    return strip


def load_crop(filename, bg_hex, pad=14):
    return tight_crop(Image.open(os.path.join(SHOTS, filename)).convert("RGB"), bg_hex, pad)


def build_showcase():
    """Главный коллаж v2.1.6: Панель Antigravity в поле ввода + Панель Gemini Desktop (Material 3) + Трей Windows 11."""
    ag_bg = "#282A36"
    gem_bg = "#131314"
    tray_bg = "#121319"

    ag_panel = load_crop("ag_panel_dracula.png", ag_bg, 14)
    ag_surf = "#21222C"
    ag_wide_c = load_crop("ag_trig_wide_corp.png", ag_surf, 2)
    ag_mid_c = load_crop("ag_trig_mid_corp.png", ag_surf, 2)
    ag_narrow_c = load_crop("ag_trig_narrow_corp.png", ag_surf, 2)
    ag_wide_p = load_crop("ag_trig_wide_cons.png", ag_surf, 2)
    ag_mid_p = load_crop("ag_trig_mid_cons.png", ag_surf, 2)
    ag_narrow_p = load_crop("ag_trig_narrow_cons.png", ag_surf, 2)

    ag_tiers = make_tier_strip(
        ag_panel.width,
        ag_bg,
        ag_surf,
        "#3E4256",
        "#A3B3C9",
        "Режимы ширины кнопки в поле ввода (wide / mid / narrow)",
        [
            [("wide", ag_wide_c), ("narrow", ag_narrow_c)],
            [("wide", ag_wide_p), ("mid", ag_mid_p), ("narrow", ag_narrow_p)],
        ],
    )

    gem_panel = load_crop("gem_panel_compact.png", gem_bg, 14)
    gem_surf = "#1E1F20"
    gem_wide_w = load_crop("gem_trig_wide_ws.png", gem_surf, 2)
    gem_mid_w = load_crop("gem_trig_mid_ws.png", gem_surf, 2)
    gem_narrow_w = load_crop("gem_trig_narrow_ws.png", gem_surf, 2)
    gem_wide_e = load_crop("gem_trig_wide_ent.png", gem_surf, 2)
    gem_narrow_e = load_crop("gem_trig_narrow_ent.png", gem_surf, 2)
    gem_wide_p = load_crop("gem_trig_wide_cons.png", gem_surf, 2)
    gem_mid_p = load_crop("gem_trig_mid_cons.png", gem_surf, 2)
    gem_narrow_p = load_crop("gem_trig_narrow_cons.png", gem_surf, 2)

    gem_tiers = make_tier_strip(
        gem_panel.width,
        gem_bg,
        gem_surf,
        "#333537",
        "#9AA0A6",
        "Режимы ширины кнопки в поле ввода (wide / mid / narrow)",
        [
            [("wide", gem_wide_w), ("mid", gem_mid_w), ("narrow", gem_narrow_w)],
            [("wide", gem_wide_p), ("narrow", gem_narrow_p)],
            [("mid", gem_mid_p), ("wide", gem_wide_e), ("narrow", gem_narrow_e)],
        ],
    )

    tray_img = load_crop("tray_menu.png", tray_bg, 16)

    c_ag = make_section_card(
        "Панель Antigravity",
        "Встроена в поле ввода · Team Premium (5ч / нед) · AI Ultra / Pro · v2.1.6",
        "#38BDF8", ag_bg, "#F8F8F2", [ag_panel, ag_tiers], gap=18
    )
    c_gem = make_section_card(
        "Панель Gemini Desktop",
        "Material 3 в поле ввода · Workspace / Enterprise · ULTRA / PRO · v2.1.6",
        "#60A5FA", gem_bg, "#E3E3E3", [gem_panel, gem_tiers], gap=18
    )
    c_tray = make_section_card(
        "Трей Windows 11",
        "Модули AG / Gemini · автозапуск · обновления · v2.1.6",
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
        canvas.alpha_composite(round_card(c), (x, outer))
        x += c.width + gap

    scale = 0.60
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "agg-showcase.png")
    final.save(out_path, optimize=True)
    print("agg-showcase.png", final.size)


def build_plans_and_tooltip():
    """Матрица тарифов Antigravity v2.1.6 (Team Premium 5ч/нед) и резервный подсчёт квоты (~XX%) с подсказкой."""
    ag_bg = "#282A36"

    tip_img = load_crop("ag_tooltip.png", ag_bg, 14)
    all_img = load_crop("ag_plans_all.png", ag_bg, 14)

    c_left = make_section_card(
        "Резервный подсчёт квоты (~XX%)",
        "Автоматически для Enterprise / PAYG при отсутствии официальных процентов",
        "#38BDF8", ag_bg, "#F8F8F2", [tip_img]
    )
    c_right = make_section_card(
        "Матрица тарифов и бейджи планов",
        "Team Premium (5ч / нед) · PAYG · Team Std · AI Plus · Starter · v2.1.6",
        "#A78BFA", ag_bg, "#F8F8F2", [all_img]
    )

    outer = 28
    gap = 24
    max_h = max(c_left.height, c_right.height)
    W = outer * 2 + c_left.width + c_right.width + gap
    H = outer * 2 + max_h
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    x = outer
    for c in (c_left, c_right):
        canvas.alpha_composite(round_card(c), (x, outer))
        x += c.width + gap

    scale = 0.64
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "ag-plans-tooltip.png")
    final.save(out_path, optimize=True)
    print("ag-plans-tooltip.png", final.size)


def build_ag_details():
    """Особые ситуации Antigravity v2.1.6: Лимит 429, статусы аккаунтов, вкладка Claude, скрытие адресов и 3 режима ширины."""
    ag_bg = "#282A36"

    lim_img = load_crop("ag_429_statuses.png", ag_bg, 14)
    cld_img = load_crop("ag_claude_tab.png", ag_bg, 14)
    hid_img = load_crop("ag_hidden_sort.png", ag_bg, 14)

    ag_surf = "#21222C"
    ag_wide_c = load_crop("ag_trig_wide_corp.png", ag_surf, 2)
    ag_mid_c = load_crop("ag_trig_mid_corp.png", ag_surf, 2)
    ag_narrow_c = load_crop("ag_trig_narrow_corp.png", ag_surf, 2)
    ag_wide_p = load_crop("ag_trig_wide_cons.png", ag_surf, 2)
    ag_mid_p = load_crop("ag_trig_mid_cons.png", ag_surf, 2)
    ag_narrow_p = load_crop("ag_trig_narrow_cons.png", ag_surf, 2)

    tiers_box = make_tier_strip(
        hid_img.width,
        ag_bg,
        ag_surf,
        "#3E4256",
        "#A3B3C9",
        "Встроенная кнопка (wide / mid / narrow)",
        [
            [("wide", ag_wide_c)],
            [("mid", ag_mid_c), ("narrow", ag_narrow_c)],
            [("wide", ag_wide_p), ("narrow", ag_narrow_p)],
        ],
    )

    c_left = make_section_card(
        "Лимит 429 и статусы сессий",
        "Сброс 429 вручную · истёкшая сессия · синхронизация из Gemini",
        "#FB7185", ag_bg, "#F8F8F2", [lim_img]
    )
    c_mid = make_section_card(
        "Вкладка Claude (PAYG и Team)",
        "Точные квоты AI Ultra/Pro · доступ PAYG · подсказка без PAYG",
        "#FBBF24", ag_bg, "#F8F8F2", [cld_img]
    )
    c_right = make_section_card(
        "Скрытие адресов, сортировка и кнопка",
        "Маскировка почты · меню сортировки · 3 режима ширины · v2.1.6",
        "#38BDF8", ag_bg, "#F8F8F2", [hid_img, tiers_box], gap=16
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
    """Системный трей Windows 11 (оба состояния), меню Antigravity и настройки переноса чата Gemini v2.1.6."""
    ag_bg = "#282A36"
    gem_bg = "#131314"
    tray_bg = "#121319"

    tray_ok = load_crop("tray_menu.png", tray_bg, 14)
    tray_warn = load_crop("tray_menu_warn.png", tray_bg, 14)
    gem_full = load_crop("gem_panel.png", gem_bg, 14)
    ag_sort = load_crop("ag_menu_sort.png", ag_bg, 14)
    ag_add = load_crop("ag_menu_add.png", ag_bg, 14)

    c_tray = make_section_card(
        "Меню системного трея",
        "Рабочий режим · перезапуск с панелью · обновление v2.1.6",
        "#34D399", tray_bg, "#ECEEF2", [tray_ok, tray_warn], gap=18
    )
    c_ag_menus = make_section_card(
        "Меню панели Antigravity",
        "Сортировка (5ч / нед / сброс) · OAuth или текущий Antigravity",
        "#38BDF8", ag_bg, "#F8F8F2", [ag_sort, ag_add], gap=18
    )
    c_gem_set = make_section_card(
        "Перенос чата и статусы (Gemini)",
        "Material 3 чекбоксы · чистый Workspace · Копировать MD / Сохранить",
        "#60A5FA", gem_bg, "#E3E3E3", [gem_full]
    )

    outer = 28
    gap = 24
    max_h = max(c_tray.height, c_ag_menus.height, c_gem_set.height)
    W = outer * 2 + c_tray.width + c_ag_menus.width + c_gem_set.width + gap * 2
    H = outer * 2 + max_h
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    x = outer
    for c in (c_tray, c_ag_menus, c_gem_set):
        canvas.alpha_composite(round_card(c), (x, outer))
        x += c.width + gap

    scale = 0.54
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "tray-and-settings.png")
    final.save(out_path, optimize=True)
    print("tray-and-settings.png", final.size)


def build_themes():
    """Сетка 3x2 адаптивных тем оформления v2.1.6: 4 темы Antigravity + Material 3 Dark/Light в Gemini Desktop."""
    cells = []
    borders = []
    for fname, title, subtitle, bg, fg, sub_fg, accent, bd_rgb in THEME_CELLS:
        panel = load_crop(fname, bg, 14)
        cell = make_section_card(title, subtitle, accent, bg, fg, [panel], gap=14, pad=24, head=72, sub_hex=sub_fg)
        cells.append(cell)
        borders.append(bd_rgb)

    cols, rows = 3, 2
    gap_x = 24
    gap_y = 24
    pad = 28
    cw = max(c.width for c in cells)
    ch = max(c.height for c in cells)
    W = pad * 2 + cw * cols + gap_x * (cols - 1)
    H = pad * 2 + ch * rows + gap_y * (rows - 1)
    canvas = Image.new("RGBA", (W, H), (13, 15, 21, 255))

    for i, cell in enumerate(cells):
        bg_rgb = cell.getpixel((0, 0))
        if cell.width != cw or cell.height != ch:
            padded = Image.new("RGB", (cw, ch), bg_rgb)
            padded.paste(cell, (0, 0))
            cell = padded
        x = pad + (i % cols) * (cw + gap_x)
        y = pad + (i // cols) * (ch + gap_y)
        canvas.alpha_composite(round_card(cell, border_rgb=borders[i]), (x, y))

    scale = 0.52
    final = canvas.convert("RGB").resize((int(W * scale), int(H * scale)), Image.LANCZOS)
    out_path = os.path.join(OUT, "panel-themes.png")
    final.save(out_path, optimize=True)
    print("panel-themes.png", final.size)


if __name__ == "__main__":
    build_showcase()
    build_plans_and_tooltip()
    build_ag_details()
    build_tray_and_settings()
    build_themes()
