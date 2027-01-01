"""Renders deals and full circles as PNG cards."""
import io
from pathlib import Path

import requests
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .market import PLACES, split_name

CATALOG = "https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/"
FILES = ("skins_not_grouped", "stickers", "crates", "collectibles", "music_kits", "keychains")
FONT = Path(__file__).parent / "assets" / "Manrope.ttf"

W, H, PAD = 1200, 1000, 72
BG, PANEL, LINE = (13, 14, 18), (23, 25, 31), (44, 47, 56)
WHITE, MUTED, GOLD, INK = (245, 243, 238), (146, 150, 162), (226, 190, 122), (24, 19, 9)
RED = (232, 122, 112)

_catalog = {}


def font(size, weight):
    f = ImageFont.truetype(str(FONT), size)
    f.set_variation_by_axes([weight])
    return f


def skin_art(name):
    """(image or None, rarity colour). A missing picture never blocks a deal."""
    try:
        if not _catalog:
            for file in FILES:
                for s in requests.get(f"{CATALOG}{file}.json", timeout=60).json():
                    if s.get("market_hash_name") and s.get("image"):
                        color = (s.get("rarity") or {}).get("color") or "#e2be7a"
                        _catalog[s["market_hash_name"]] = s["image"], color
        url, color = _catalog[name]
        raw = requests.get(url, timeout=30)
        raw.raise_for_status()
        image = Image.open(io.BytesIO(raw.content)).convert("RGBA")
        return image, tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
    except (requests.RequestException, KeyError, TypeError, ValueError, OSError):
        return None, GOLD


def fit(draw, text, size, weight, width):
    """Largest font up to `size` that fits; shortens the text as a last resort."""
    while size > 40 and draw.textlength(text, font(size, weight)) > width:
        size -= 2
    f = font(size, weight)
    if draw.textlength(text, f) > width:
        while draw.textlength(text + "…", f) > width:
            text = text[:-1]
        text += "…"
    return text, f


def draw_pill(draw, roi, digits):
    """Result badge in the top right corner; returns its width."""
    text, f = f"{'+' if roi >= 0 else '−'}{abs(roi):.{digits}%}", font(54, 800)
    width = draw.textlength(text, f) + 64
    draw.rounded_rectangle((W - PAD - width, 64, W - PAD, 156), 46, fill=GOLD if roi >= 0 else RED)
    draw.text((W - PAD - width / 2, 110), text, INK, f, anchor="mm")
    return width


def place(card, image, x, y, width, height):
    """Pastes the picture centred at (x, y), scaled to fit the box."""
    image = image.crop(image.getbbox())
    scale = min(width / image.width, height / image.height)
    image = image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
    card.paste(image, (x - image.width // 2, y - image.height // 2), image)


def render(signal, art=None):
    image, color = art or skin_art(signal.name)
    card = Image.new("RGB", (W, H), BG)

    # Soft light in the colour of the skin's rarity.
    glow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(glow).ellipse((250, 210, 950, 660), fill=95)
    card.paste(Image.new("RGB", (W, H), color), mask=glow.filter(ImageFilter.GaussianBlur(120)))

    d = ImageDraw.Draw(card)
    weapon, finish, wear = split_name(signal.name)

    accent = GOLD if signal.profit >= 0 else RED
    sign = "+" if signal.profit >= 0 else "−"
    pill = draw_pill(d, signal.roi, 0)

    room = W - 2 * PAD - pill - 40
    text, f = fit(d, weapon, 40, 500, room)
    d.text((PAD, 88), text, MUTED, f, anchor="lm")
    text, f = fit(d, finish, 76, 800, room)
    d.text((PAD, 156), text, WHITE, f, anchor="lm")
    d.ellipse((PAD, 222, PAD + 18, 240), fill=color)
    sales = f"{signal.sales} продаж за месяц"
    d.text((PAD + 34, 231), f"{wear}  ·  {sales}" if wear else sales, MUTED, font(34, 500), anchor="lm")

    if image:
        place(card, image, W // 2, 480, 820, 400)

    buy_at, sell_at = PLACES[signal.route]
    top, bottom, col = 716, 936, (W - 2 * PAD) / 3
    d.rounded_rectangle((PAD, top, W - PAD, bottom), 36, fill=PANEL, outline=LINE, width=2)
    for i, (label, value, tint) in enumerate((
        (f"Купить {buy_at}", f"${signal.buy:.2f}", WHITE),
        (f"На руки {sell_at}", f"${signal.sell_net:.2f}", WHITE),
        ("Плюс по расчёту" if signal.profit >= 0 else "Потеря",
         f"{sign}${abs(signal.profit):.2f}", accent),
    )):
        x = PAD + i * col
        if i:
            d.line((x, top + 48, x, bottom - 48), LINE, 2)
        d.text((x + 36, top + 70), label, MUTED, font(32, 500), anchor="lm")
        text, f = fit(d, value, 64, 800, col - 60)
        d.text((x + 36, top + 142), text, tint, f, anchor="lm")

    out = io.BytesIO()
    card.save(out, "PNG")
    return out.getvalue()


def render_circle(out, back, total, arts=None):
    """Both steps of a circle on one card."""
    height = 1130
    card = Image.new("RGB", (W, height), BG)
    d = ImageDraw.Draw(card)
    d.text((PAD, 110), "Полный круг", WHITE, font(72, 800), anchor="lm")
    draw_pill(d, total, 1)

    for i, signal in enumerate((out, back)):
        image, color = arts[i] if arts else skin_art(signal.name)
        top = 200 + i * 385
        box = (PAD, top, W - PAD, top + 360)
        # The rarity light stays inside the panel.
        glow, mask = Image.new("L", (W, height), 0), Image.new("L", (W, height), 0)
        ImageDraw.Draw(glow).ellipse((PAD, top + 40, PAD + 420, top + 320), fill=120)
        ImageDraw.Draw(mask).rounded_rectangle(box, 36, fill=255)
        panel = Image.new("RGB", (W, height), PANEL)
        panel.paste(Image.new("RGB", (W, height), color),
                    mask=glow.filter(ImageFilter.GaussianBlur(70)))
        card.paste(panel, mask=mask)
        d.rounded_rectangle(box, 36, outline=LINE, width=2)
        if image:
            place(card, image, PAD + 215, top + 180, 350, 270)

        weapon, finish, wear = split_name(signal.name)
        x, room = PAD + 430, W - 2 * PAD - 430 - 36
        d.text((x, top + 56), f"Шаг {i + 1}  ·  {'Steam → LIS' if i == 0 else 'LIS → Steam'}", GOLD, font(32, 700), anchor="lm")
        text, f = fit(d, finish, 52, 800, room)
        d.text((x, top + 116), text, WHITE, f, anchor="lm")
        text, f = fit(d, "  ·  ".join(t for t in (weapon, wear) if t), 32, 500, room)
        d.text((x, top + 168), text, MUTED, f, anchor="lm")
        d.line((x, top + 210, W - PAD - 36, top + 210), LINE, 2)
        for dx, label, value, tint in (
            (0, "Купить", f"${signal.buy:.2f}", WHITE),
            (205, "На руки", f"${signal.sell_net:.2f}", WHITE),
            (440, "Итог", f"{'+' if signal.roi >= 0 else '−'}{abs(signal.roi):.0%}",
             GOLD if signal.roi >= 0 else RED),
        ):
            d.text((x + dx, top + 250), label, MUTED, font(28, 500), anchor="lm")
            text, f = fit(d, value, 46, 800, 200)
            d.text((x + dx, top + 302), text, tint, f, anchor="lm")

    d.text((PAD, 1040), "Из $100 по расчёту станет", MUTED, font(38, 500), anchor="lm")
    d.text((W - PAD, 1040), f"${100 * (1 + total):.2f}", GOLD if total >= 0 else RED,
           font(64, 800), anchor="rm")

    png = io.BytesIO()
    card.save(png, "PNG")
    return png.getvalue()
