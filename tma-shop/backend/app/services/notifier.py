from __future__ import annotations

import io
import logging
from decimal import Decimal
from html import escape

import segno
from aiogram import Bot
from aiogram.exceptions import TelegramAPIError
from aiogram.types import BufferedInputFile, InlineKeyboardMarkup

from app.bot import keyboards
from app.config import Settings
from app.fulfillment.base import Delivery
from app.models import Order
from app.payments.base import PaymentConfirmation, RefundTarget

logger = logging.getLogger(__name__)


def money(amount: Decimal, currency: str) -> str:
    text = f"{amount:,.2f}".replace(",", " ")
    return f"${text}" if currency == "USD" else f"{text} ₽"


class Notifier:
    """Outgoing Telegram messages. A failed message is logged and never breaks the order flow."""

    def __init__(self, settings: Settings, bot: Bot) -> None:
        self._settings = settings
        self._bot = bot

    async def _send(self, chat_id: int, text: str, markup: InlineKeyboardMarkup | None = None) -> None:
        if self._settings.bot_mode == "off":
            return
        try:
            await self._bot.send_message(chat_id, text, reply_markup=markup)
        except TelegramAPIError as exc:
            logger.warning("message to %s was not delivered: %s", chat_id, exc)

    async def _send_admins(self, text: str, markup: InlineKeyboardMarkup | None = None) -> None:
        chats = [self._settings.admin_chat_id] if self._settings.admin_chat_id else self._settings.admin_ids
        for chat_id in chats:
            await self._send(chat_id, text, markup)

    # --- admins ---

    async def order_paid(self, order: Order) -> None:
        await self._send_admins(f"💰 Оплачен заказ, выдаётся автоматически\n\n{describe_order(order)}")

    async def manual_order(self, order: Order) -> None:
        title = "⚠️ Автовыдача не сработала" if order.error else "🛠 Новый заказ на ручную выдачу"
        await self._send_admins(f"{title}\n\n{describe_order(order)}", keyboards.manual_order(order))

    async def unmatched_payment(self, gateway: str, payment: PaymentConfirmation) -> None:
        await self._send_admins(
            f"🚨 Пришли деньги, но заказ не найден. Разберитесь вручную.\n\n"
            f"{escape(gateway)}: {payment.asset_amount.normalize():f} {escape(payment.asset)}\n"
            f"ID платежа: <code>{escape(payment.external_id)}</code>"
        )

    # --- customers ---

    async def order_taken(self, order: Order) -> None:
        await self._send(order.user_id, f"Заказ №{order.id} взяли в работу. Напишем, когда всё будет готово.")

    async def order_completed(self, order: Order, delivery: Delivery) -> None:
        lines = [
            f"✅ <b>{escape(order.product_title)}, {escape(order.variant_title)}</b>",
            f"Заказ №{order.id}",
            "",
        ]
        lines += [f"{escape(label)}: <code>{escape(value)}</code>" for label, value in delivery.fields]
        if delivery.note:
            lines += ["", escape(delivery.note)]
        text = "\n".join(lines)
        markup = keyboards.open_order(self._settings, order.id)
        if delivery.qr is None or self._settings.bot_mode == "off":
            await self._send(order.user_id, text, markup)
            return
        buffer = io.BytesIO()
        segno.make(delivery.qr, error="m").save(buffer, kind="png", scale=10, border=4)
        try:
            photo = BufferedInputFile(buffer.getvalue(), f"esim-{order.id}.png")
            await self._bot.send_photo(order.user_id, photo, caption=text, reply_markup=markup)
        except TelegramAPIError as exc:
            logger.warning("QR for order %s was not delivered: %s", order.id, exc)

    async def order_refunded(self, order: Order, target: RefundTarget, reason: str | None) -> None:
        where = "на баланс в магазине" if target is RefundTarget.BALANCE else "тем же способом, которым вы платили"
        text = f"↩️ Заказ №{order.id}: вернули {money(order.amount, order.currency)} {where}."
        await self._send(order.user_id, f"{text}\n{escape(reason)}" if reason else text)

    async def overpayment(self, user_id: int, order_id: int, amount: Decimal) -> None:
        value = money(amount, self._settings.base_currency)
        await self._send(user_id, f"Заказ №{order_id} был оплачен дважды. {value} зачислены на ваш баланс.")
        await self._send_admins(f"Двойная оплата заказа №{order_id}: {value} зачислены на баланс клиента.")

    async def referral_reward(self, user_id: int, amount: Decimal) -> None:
        value = money(amount, self._settings.base_currency)
        if amount >= Decimal("0.01"):
            await self._send(user_id, f"🎁 Ваш друг сделал покупку: +{value} на баланс.")


def describe_order(order: Order) -> str:
    lines = [
        f"<b>№{order.id}</b> · {escape(order.product_title)}, {escape(order.variant_title)}",
        f"Сумма: {money(order.amount, order.currency)} · {order.payment_method or 'не оплачен'}",
        f'Клиент: <a href="tg://user?id={order.user_id}">{order.user_id}</a>',
    ]
    lines += [f"{escape(key)}: <code>{escape(value)}</code>" for key, value in order.input_data.items()]
    if order.error:
        lines.append(f"Причина: {escape(order.error)}")
    return "\n".join(lines)
