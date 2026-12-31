"""Numbers, dates and names the way a Russian reader expects them."""

from __future__ import annotations

from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from html import escape
from zoneinfo import ZoneInfo

NBSP = "\u00a0"
_MONTHS = "янв. фев. мар. апр. мая июн. июл. авг. сен. окт. ноя. дек.".split()


def integer(value: int) -> str:
    return f"{value:,}".replace(",", NBSP)


def money(amount: Decimal, currency: str) -> str:
    """«$24», but «$24,50»: a round sum does not need its zeros."""
    value = amount.quantize(Decimal("0.01"), ROUND_HALF_UP)
    text = f"{abs(value):,.2f}".replace(",", NBSP).replace(".", ",").removesuffix(",00")
    sign = "-" if value < 0 else ""
    return f"{sign}${text}" if currency == "USD" else f"{sign}{text}{NBSP}₽"


def stars(value: int) -> str:
    return f"{integer(value)}{NBSP}⭐"


def coins(value: Decimal, asset: str) -> str:
    """Keeps every significant digit: the customer pays exactly this."""
    whole, _, fraction = f"{value:f}".partition(".")
    fraction = fraction.rstrip("0")
    return f"{whole},{fraction.ljust(2, '0')}{NBSP}{asset}" if fraction else f"{whole}{NBSP}{asset}"


def percent(value: Decimal) -> str:
    return f"{value.normalize():f}".replace(".", ",") + "%"


def moment(value: datetime, timezone: str) -> str:
    local = value.astimezone(ZoneInfo(timezone))
    return f"{local.day} {_MONTHS[local.month - 1]} {local:%H:%M}"


def plural(count: int, one: str, few: str, many: str) -> str:
    if count % 10 == 1 and count % 100 != 11:
        word = one
    elif 2 <= count % 10 <= 4 and not 12 <= count % 100 <= 14:
        word = few
    else:
        word = many
    return f"{integer(count)}{NBSP}{word}"


def clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def safe(text: str, limit: int = 300) -> str:
    return escape(clip(text, limit), quote=False)
