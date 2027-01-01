"""Renders deals, plans and totals as picture cards."""
import io
import re
from functools import lru_cache
from pathlib import Path

import requests
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

from .market import MARKET_STEAM, PLACES, STEAM_MARKET, split_name

CATALOG = "https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/"
FILES = ("skins_not_grouped", "stickers", "crates", "collectibles", "music_kits", "keychains",
         "patches", "agents", "tools")
ASSETS = Path(__file__).parent / "assets"

W, PAD = 1200, 84
TOP, BOTTOM = (24, 23, 25), (9, 9, 10)  # background, lit from above
WHITE, MUTED, GOLD, RED = (246, 242, 233), (157, 152, 144), (221, 189, 131), (221, 128, 112)
FOIL = ((250, 232, 194), (188, 146, 84))  # gold, from top to bottom
ROUTES = {STEAM_MARKET: "Steam → Market.CSGO", MARKET_STEAM: "Market.CSGO → Steam"}

_catalog = {}


# ---- Pictures of skins

@lru_cache(64)
def _picture(url):
    raw = requests.get(url, timeout=30)
    raw.raise_for_status()
    return Image.open(io.BytesIO(raw.content)).convert("RGBA")


def skin_art(name):
    """(image or None, rarity colour). A missing picture never blocks a deal."""
    try:
        if not _catalog:
            found = {}
            for file in FILES:
                for s in requests.get(f"{CATALOG}{file}.json", timeout=60).json():
                    name = s.get("market_hash_name") or s.get("name")
                    if name and s.get("image"):
                        color = (s.get("rarity") or {}).get("color") or "#ddbd83"
                        found.setdefault(name, (s["image"], color))
            _catalog.update(found)
        url, color = _catalog[name]
        return _picture(url), tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
    except (requests.RequestException, KeyError, TypeError, ValueError, OSError):
        return None, GOLD


# ---- Drawing

@lru_cache(64)
def sans(size, weight=500):
    f = ImageFont.truetype(str(ASSETS / "Manrope.ttf"), size)
    f.set_variation_by_axes([weight])
    f.sized = lambda size: sans(size, weight)
    return f


@lru_cache(64)
def serif(size):
    f = ImageFont.truetype(str(ASSETS / "Prata.ttf"), size)
    f.sized = serif
    return f


def digits(size):
    """Numbers are set in the sans: the serif "1" looks like an "l"."""
    return sans(size, 400)


def dollars(value, sign=False):
    mark = "−" if value < 0 else "+" if sign else ""
    return f"{mark}${abs(value):.2f}"


def percent(value):
    return f"{'−' if value < 0 else '+'}{abs(value):.1%}"


def plural(n, one, few, many):
    if n % 10 == 1 and n % 100 != 11:
        return f"{n} {one}"
    return f"{n} {few if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14) else many}"


def title_of(name):
    """(finish, 'weapon · wear'), without characters the fonts do not have."""
    weapon, finish, wear = split_name(name)
    latin = re.sub(r"[^\x20-\u04ff]+", "", finish).strip()
    if latin != finish:
        latin = re.sub(r"^\((.+)\)$", r"\1", latin)  # '龍王 (Dragon King)'
    return latin or finish, "  ·  ".join(t for t in (weapon, wear) if t)


def gradient(size, top, bottom):
    ramp = Image.linear_gradient("L").resize(size)
    return Image.composite(Image.new("RGB", size, bottom), Image.new("RGB", size, top), ramp)


class Card:
    def __init__(self, height):
        self.h = height
        self.image = gradient((W, height), TOP, BOTTOM)
        self.d = ImageDraw.Draw(self.image)

    def light(self, box, color, strength, blur):
        """Soft coloured light inside a shape."""
        mask = Image.new("L", (W, self.h), 0)
        ImageDraw.Draw(mask).ellipse(box, fill=strength)
        self.image.paste(Image.new("RGB", (W, self.h), color),
                         mask=mask.filter(ImageFilter.GaussianBlur(blur)))

    def text(self, x, y, text, font, fill=WHITE, anchor="ls", width=None, smallest=40):
        """Shrinks the text to `width`, then shortens it as a last resort."""
        if width:
            size = font.size
            while size > smallest and self.d.textlength(text, font) > width:
                size -= 2
                font = font.sized(size)
            while len(text) > 4 and self.d.textlength(text, font) > width:
                text = text.rstrip(".")[:-1].rstrip() + "..."
        if fill == GOLD and font.size >= 56:  # large gold is foil
            box = self.d.textbbox((x, y), text, font, anchor)
            box = (int(box[0]) - 2, int(box[1]) - 2, int(box[2]) + 2, int(box[3]) + 2)
            size = (box[2] - box[0], box[3] - box[1])
            mask = Image.new("L", size, 0)
            ImageDraw.Draw(mask).text((x - box[0], y - box[1]), text, 255, font, anchor)
            self.image.paste(gradient(size, *FOIL), box[:2], mask)
        else:
            self.d.text((x, y), text, fill, font, anchor)
        return self.d.textlength(text, font)

    def line(self, y, x0=PAD, x1=W - PAD, color=GOLD, strength=110):
        """Hairline that fades out towards both ends."""
        half = Image.linear_gradient("L").rotate(90).resize(((x1 - x0) // 2, 2))
        mask = Image.new("L", (x1 - x0, 2), 0)
        mask.paste(half, (0, 0))
        mask.paste(half.transpose(Image.FLIP_LEFT_RIGHT), (half.width, 0))
        mask = mask.point(lambda v: v * strength // 255)
        self.image.paste(Image.new("RGB", mask.size, color), (x0, y), mask)

    def skin(self, art, x, y, width, height, strength=120):
        """The picture centred at (x, y) in the light of its rarity, with a shadow."""
        image, color = art
        # Pure rarity colours are harsh, so they are mixed with warm grey.
        color = tuple((c * 3 + w) // 4 for c, w in zip(color, (150, 140, 128)))
        self.light((x - width * 0.46, y - height * 0.42, x + width * 0.46, y + height * 0.42),
                   color, strength, width // 7)
        if not image:
            return
        image = image.crop(image.getbbox())
        scale = min(width / image.width, height / image.height)
        image = image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
        corner = x - image.width // 2, y - image.height // 2
        shadow = Image.new("L", (W, self.h), 0)
        shadow.paste(image.getchannel("A").point(lambda v: v * 150 // 255),
                     (corner[0], corner[1] + max(6, width // 36)))
        self.image.paste(Image.new("RGB", (W, self.h), (4, 4, 5)),
                         mask=shadow.filter(ImageFilter.GaussianBlur(max(6, width // 45))))
        self.image.paste(image, corner, image)

    def jpeg(self):
        # Fine grain: without it the soft light turns into visible rings.
        grain = Image.effect_noise((W, self.h), 5).convert("RGB")
        image = ImageChops.add(self.image, grain, offset=-128)
        out = io.BytesIO()
        image.save(out, "JPEG", quality=92, subsampling=0)
        return out.getvalue()


# ---- Cards

def render_skin(name, head, side, cells, label, value, good=True, art=None):
    """One skin: a big picture, three numbers and the main result."""
    card = Card(1400)
    card.skin(art or skin_art(name), W // 2, 440, 980, 520)
    card.text(PAD, 118, head, sans(36, 600), GOLD)
    card.text(W - PAD, 118, side, sans(36), MUTED, "rs")

    finish, details = title_of(name)
    card.text(PAD - 4, 836, finish, serif(104), WHITE, width=W - 2 * PAD, smallest=64)
    card.text(PAD, 900, details, sans(38), MUTED, width=W - 2 * PAD, smallest=30)

    card.line(962)
    for i, (caption, number, color) in enumerate(cells):
        x = PAD + i * 360
        card.text(x, 1030, caption, sans(34), MUTED)
        card.text(x, 1112, number, digits(60), color, width=320)
    card.line(1172)

    color = GOLD if good else RED
    card.text(PAD, 1288, label, sans(40, 600), WHITE)
    card.text(W - PAD, 1300, value, sans(100, 300), color, "rs")
    return card.jpeg()


def render(signal, circle=None, art=None):
    """A deal. The first leg of a circle is judged by the whole circle."""
    buy_at, sell_at = (x.replace("Market.CSGO", "Market") for x in PLACES[signal.route])
    cells = ((f"Купить {buy_at}", dollars(signal.buy), WHITE),
             (f"На руки {sell_at}", dollars(signal.sell_net), WHITE),
             ("Разница", dollars(signal.profit, True), GOLD if signal.profit >= 0 else MUTED))
    whole = signal.roi < 0 and circle is not None
    result = circle if whole else signal.roi
    return render_skin(
        signal.name, ROUTES[signal.route],
        plural(signal.sales, "продажа", "продажи", "продаж") + " в неделю", cells,
        "Итог полного круга" if whole else "Чистый плюс" if result >= 0 else "По расчёту минус",
        percent(result), result >= 0, art)


def render_sold(name, price, net, paid=None, art=None):
    cells = [("Цена", dollars(price), WHITE), ("Комиссия", dollars(price - net), MUTED)]
    if paid is not None:
        cells.insert(0, ("Покупка", dollars(paid), WHITE))
    return render_skin(name, "Market.CSGO", "Скин купили", cells, "Тебе на руки", dollars(net),
                       art=art)


def render_plan(plan, title, arts=None):
    """Both steps with quantities, and what the money turns into."""
    arts = arts or {}
    steps = [(head, lots) for head, lots in (
        ("Купить в Steam, продать на Market", plan.out),
        ("Купить на Market, продать в Steam", plan.back)) if lots]
    total = sum(len(lots) for _, lots in steps)
    row = 300 if total <= 2 else 176
    card = Card(250 + len(steps) * 118 + total * row + 330)

    card.text(PAD - 3, 158, title, serif(92), WHITE, width=W - 2 * PAD)
    y = 208
    for n, (head, lots) in enumerate(steps, 1):
        card.line(y)
        card.text(PAD, y + 72, f"{'Шаг ' + str(n) + '  ·  ' if len(steps) > 1 else ''}{head}",
                  sans(36, 600), GOLD)
        y += 100
        for lot in lots:
            s, middle = lot.signal, y + row // 2
            size = row * 1.02
            card.skin(arts.get(s.name) or skin_art(s.name), PAD + round(size * 0.62), middle,
                      round(size * 1.15), round(size * 0.74), 105)
            x = PAD + round(size * 1.24) + 44
            finish, details = title_of(s.name)
            big = row > 200
            card.text(x, middle - (8 if big else 4), finish, serif(64 if big else 46), WHITE,
                      width=W - PAD - x - 230, smallest=38)
            card.text(x, middle + (48 if big else 42), details, sans(34 if big else 30), MUTED,
                      width=W - PAD - x - 230, smallest=26)
            card.text(W - PAD, middle - (8 if big else 4), dollars(lot.cost),
                      digits(50 if big else 42), WHITE, "rs")
            card.text(W - PAD, middle + (48 if big else 42), f"{lot.qty} × {dollars(s.buy)}",
                      sans(34 if big else 30), MUTED, "rs")
            y += row
        y += 18

    y = card.h - 300
    card.line(y)
    card.text(PAD, y + 92, "Сейчас", sans(36), MUTED)
    card.text(PAD - 2, y + 190, dollars(plan.start), digits(70), WHITE)
    card.text(W // 2, y + 176, "→", sans(64, 300), MUTED, "ms")
    card.text(W - PAD, y + 92, "После круга" if plan.out else "После продажи", sans(36), MUTED, "rs")
    card.text(W - PAD, y + 190, dollars(plan.end), sans(88, 300), GOLD, "rs")
    card.text(W // 2, y + 252, f"{dollars(plan.profit, True)}   ({percent(plan.profit / plan.start)})",
              sans(36, 600), GOLD if plan.profit >= 0 else RED, "ms")
    return card.jpeg()


def render_total(title, value, note, rows, names=(), good=True, arts=None):
    """One big number, a few lines under it and up to four skins."""
    names = list(dict.fromkeys(names))[:4]
    card = Card(500 + (250 if names else 0) + len(rows) * 104)
    card.light((W * 0.45, -260, W * 1.15, 300), (196, 158, 96), 60, 150)
    card.text(PAD, 130, title, sans(40, 600), GOLD)
    card.text(PAD - 6, 300, value, sans(148, 300), GOLD if good else RED, width=W - 2 * PAD)
    card.text(PAD, 376, note, sans(38), MUTED, width=W - 2 * PAD, smallest=28)
    y = 430
    if names:
        step = (W - 2 * PAD) / len(names)
        for i, name in enumerate(names):
            card.skin((arts or {}).get(name) or skin_art(name), round(PAD + step * (i + 0.5)),
                      y + 120, min(round(step * 0.86), 330), 190, 140)
        y += 250
    for label, number, color in rows:
        card.line(y)
        card.text(PAD, y + 66, label, sans(38), MUTED)
        card.text(W - PAD, y + 68, number, digits(46), color, "rs")
        y += 104
    return card.jpeg()


def render_cover(arts):
    """Greeting picture; made once and kept in assets/cover.jpg."""
    card = Card(800)
    for art, x, y, size in zip(arts, (870, 800, 900), (190, 420, 640), (560, 620, 520)):
        card.skin(art, x, y, size, round(size * 0.5), 110)
    card.text(PAD - 4, 330, "Скины", serif(128), WHITE)
    card.text(PAD - 4, 470, "в плюс", serif(128), GOLD)
    card.text(PAD, 560, "Steam и Market.CSGO", sans(40), MUTED)
    return card.jpeg()
