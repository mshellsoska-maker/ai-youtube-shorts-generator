"""Renders a deal as a PNG card."""
import io
from pathlib import Path

import requests
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .market import STEAM_LIS, split_name

SKINS = ("https://raw.githubusercontent.com/ByMykel/CSGO-API/main/"
         "public/api/en/skins_not_grouped.json")
FONT = Path(__file__).parent / "assets" / "Manrope.ttf"

W, H, PAD = 1200, 1000, 72
BG, PANEL, LINE = (13, 14, 18), (23, 25, 31), (44, 47, 56)
WHITE, MUTED, GOLD, INK = (245, 243, 238), (146, 150, 162), (226, 190, 122), (24, 19, 9)

_catalog = {}


def font(size, weight):
    f = ImageFont.truetype(str(FONT), size)
    f.set_variation_by_axes([weight])
    return f


def skin_art(name):
    """(image or None, rarity colour). A missing picture never blocks a deal."""
    try:
        if not _catalog:
            data = requests.get(SKINS, timeout=60).json()
            _catalog.update({s["market_hash_name"]: (s["image"], s["rarity"]["color"])
                             for s in data if s.get("market_hash_name") and s.get("image")})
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


def render(signal, art=None):
    image, color = art or skin_art(signal.name)
    card = Image.new("RGB", (W, H), BG)

    # Soft light in the colour of the skin's rarity.
    glow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(glow).ellipse((250, 210, 950, 660), fill=95)
    card.paste(Image.new("RGB", (W, H), color), mask=glow.filter(ImageFilter.GaussianBlur(120)))

    d = ImageDraw.Draw(card)
    weapon, finish, wear = split_name(signal.name)

    roi = f"+{signal.roi:.0%}"
    roi_font = font(54, 800)
    pill = d.textlength(roi, roi_font) + 64
    d.rounded_rectangle((W - PAD - pill, 64, W - PAD, 156), 46, fill=GOLD)
    d.text((W - PAD - pill / 2, 110), roi, INK, roi_font, anchor="mm")

    room = W - 2 * PAD - pill - 40
    text, f = fit(d, weapon, 40, 500, room)
    d.text((PAD, 88), text, MUTED, f, anchor="lm")
    text, f = fit(d, finish, 76, 800, room)
    d.text((PAD, 156), text, WHITE, f, anchor="lm")
    d.ellipse((PAD, 222, PAD + 18, 240), fill=color)
    d.text((PAD + 34, 231), f"{wear}  ·  {signal.count} шт. на LIS" if wear
           else f"{signal.count} шт. на LIS", MUTED, font(34, 500), anchor="lm")

    if image:
        image = image.crop(image.getbbox())
        scale = min(820 / image.width, 400 / image.height)
        image = image.resize((round(image.width * scale), round(image.height * scale)),
                             Image.LANCZOS)
        card.paste(image, ((W - image.width) // 2, 480 - image.height // 2), image)

    buy_at, sell_at = ("Steam", "LIS") if signal.route == STEAM_LIS else ("LIS", "Steam")
    top, bottom, col = 716, 936, (W - 2 * PAD) / 3
    d.rounded_rectangle((PAD, top, W - PAD, bottom), 36, fill=PANEL, outline=LINE, width=2)
    for i, (label, value, tint) in enumerate((
        (f"Купить в {buy_at}", f"${signal.buy:.2f}", WHITE),
        (f"На руки с {sell_at}", f"${signal.sell_net:.2f}", WHITE),
        ("Плюс по расчёту", f"+${signal.profit:.2f}", GOLD),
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
