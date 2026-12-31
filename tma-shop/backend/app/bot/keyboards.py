from __future__ import annotations

from aiogram.types import CopyTextButton, InlineKeyboardButton, InlineKeyboardMarkup

from app.models import Order

Row = list[InlineKeyboardButton]


def button(
    text: str, data: str | None = None, *, url: str | None = None, copy: str | None = None, style: str | None = None
) -> InlineKeyboardButton:
    """One button. `data` starting with «+» opens a new message instead of changing the pressed one."""
    return InlineKeyboardButton(
        text=text, callback_data=data, url=url, copy_text=CopyTextButton(text=copy) if copy else None, style=style
    )


def pack(buttons: list[InlineKeyboardButton], limit: int = 18) -> list[Row]:
    """Two short buttons share a row, a long one takes the whole width and lets the short ones meet around it."""
    rows: list[Row] = []
    waiting: Row | None = None
    for item in buttons:
        short = len(item.text) <= limit
        if short and waiting is not None:
            waiting.append(item)
            waiting = None
            continue
        rows.append([item])
        if short:
            waiting = rows[-1]
    return rows


def pages(prefix: str, page: int, total: int, size: int) -> list[Row]:
    """«‹  2 из 5  ›», or nothing when everything fits."""
    count = (total + size - 1) // size
    if count <= 1:
        return []
    return [
        [
            button("‹", f"{prefix}:{(page - 1) % count}"),
            button(f"{page + 1} из {count}", "noop"),
            button("›", f"{prefix}:{(page + 1) % count}"),
        ]
    ]


# --- admin ---


def manual_order(order: Order) -> InlineKeyboardMarkup:
    rows = []
    if order.admin_id is None:
        rows.append([button("Взять в работу", f"take:{order.id}")])
    rows.append([button("Отправить товар клиенту", f"complete:{order.id}", style="success")])
    rows.append([button("Вернуть деньги", f"refund:{order.id}")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def confirm_refund(order_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [button("Да, вернуть деньги", f"refund_yes:{order_id}", style="danger")],
            [button("Нет", f"refund_no:{order_id}")],
        ]
    )


def admin_menu(queue: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [button(f"Ждут выполнения: {queue}", "queue", style="primary" if queue else None)],
            [button("Выручка за день", "stats:day"), button("За месяц", "stats:month")],
            [button("Товары и цены", "g_all"), button("Наценка", "form:shop:0:markup")],
            [button("Обновить каталог", "sync")],
        ]
    )
