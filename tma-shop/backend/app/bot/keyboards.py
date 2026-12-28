from __future__ import annotations

from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo

from app.config import Settings
from app.models import Order


def _webapp(settings: Settings, text: str, path: str = "") -> InlineKeyboardMarkup | None:
    # Telegram rejects web_app buttons with plain http, which is what a local setup has.
    if not settings.webapp_url.startswith("https://"):
        return None
    button = InlineKeyboardButton(text=text, web_app=WebAppInfo(url=f"{settings.webapp_url}{path}"))
    return InlineKeyboardMarkup(inline_keyboard=[[button]])


def open_shop(settings: Settings) -> InlineKeyboardMarkup | None:
    return _webapp(settings, "Открыть магазин")


def open_order(settings: Settings, order_id: int) -> InlineKeyboardMarkup | None:
    return _webapp(settings, "Открыть заказ", f"/orders/{order_id}")


def manual_order(order: Order) -> InlineKeyboardMarkup:
    rows = []
    if order.admin_id is None:
        rows.append([InlineKeyboardButton(text="Взять в работу", callback_data=f"take:{order.id}")])
    rows.append(
        [InlineKeyboardButton(text="Выполнить и отправить данные клиенту", callback_data=f"complete:{order.id}")]
    )
    rows.append([InlineKeyboardButton(text="Вернуть деньги", callback_data=f"refund:{order.id}")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def confirm_refund(order_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [InlineKeyboardButton(text="Да, вернуть деньги", callback_data=f"refund_yes:{order_id}")],
            [InlineKeyboardButton(text="Нет", callback_data=f"refund_no:{order_id}")],
        ]
    )


def admin_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(text="Выручка за день", callback_data="stats:day"),
                InlineKeyboardButton(text="За месяц", callback_data="stats:month"),
            ],
            [InlineKeyboardButton(text="Заказы в очереди", callback_data="queue")],
        ]
    )
