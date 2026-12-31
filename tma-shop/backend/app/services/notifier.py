from __future__ import annotations

import asyncio
import io
import logging
from decimal import Decimal
from html import escape

import segno
from aiogram import Bot
from aiogram.exceptions import TelegramAPIError
from aiogram.types import BufferedInputFile, InlineKeyboardMarkup

from app.bot import keyboards, screens
from app.bot.keyboards import Row, button
from app.bot.text import money
from app.config import Settings
from app.fulfillment.base import Delivery
from app.models import FulfillmentType, Order
from app.payments.base import PaymentConfirmation, RefundTarget

logger = logging.getLogger(__name__)

CAPTION_LIMIT = 1000  # Telegram allows 1024 characters under a photo
GATEWAY_TITLES = {
    "stars": "Stars", "crypto": "криптовалюта", "balance": "баланс", "sbp": "СБП", "test": "проверка без оплаты",
}  # fmt: skip


class Notifier:
    """Outgoing Telegram messages. A failed message is logged and never breaks the order flow."""

    def __init__(self, settings: Settings, bot: Bot) -> None:
        self._settings = settings
        self._bot = bot

    @property
    def admin_chats(self) -> list[int]:
        return [self._settings.admin_chat_id] if self._settings.admin_chat_id else self._settings.admin_ids

    async def _send(self, chat_id: int, text: str, rows: list[Row] | None = None) -> None:
        if self._settings.bot_mode == "off":
            return
        markup = InlineKeyboardMarkup(inline_keyboard=rows) if rows else None
        try:
            await self._bot.send_message(chat_id, text, reply_markup=markup)
        except TelegramAPIError as exc:
            logger.warning("message to %s was not delivered: %s", chat_id, exc)

    async def _send_admins(self, text: str, markup: InlineKeyboardMarkup | None = None) -> None:
        for chat_id in self.admin_chats:
            await self._send(chat_id, text, markup.inline_keyboard if markup else None)

    async def _redraw_checkout(self, order: Order) -> bool:
        """The message with the payment buttons becomes the state of the order, so nobody pays twice."""
        if order.checkout_message_id is None or self._settings.bot_mode == "off":
            return False
        screen = screens.order(order, just_paid=True)
        try:
            # The goods must not wait for a slow Telegram.
            async with asyncio.timeout(5):
                await self._bot.edit_message_caption(
                    chat_id=order.user_id,
                    message_id=order.checkout_message_id,
                    caption=screen.text,
                    reply_markup=InlineKeyboardMarkup(inline_keyboard=screen.rows),
                )
        except (TelegramAPIError, TimeoutError) as exc:
            logger.info("checkout of order %s was not redrawn: %s", order.id, exc)
            return False
        return True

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

    async def order_started(self, order: Order) -> None:
        """The money has arrived. Instant goods follow at once, only an operator's work needs a word."""
        redrawn = await self._redraw_checkout(order)
        if not redrawn and (order.fulfillment_type is FulfillmentType.MANUAL or order.needs_admin):
            await self._send(order.user_id, screens.order(order, just_paid=True).text)

    async def order_taken(self, order: Order) -> None:
        await self._send(order.user_id, f"Заказ №{order.id} взяли в работу. Напишем, когда всё будет готово.")

    async def order_progress(self, order: Order, delivery: Delivery) -> None:
        """A part of the goods is here, for example the number that waits for an SMS."""
        text, rows = screens.goods(order, delivery.dump(), ready=False)
        await self._send(order.user_id, text, rows)

    async def order_completed(self, order: Order, delivery: Delivery) -> None:
        await self._redraw_checkout(order)
        order.delivery = delivery.dump()
        await self.send_goods(order)

    async def order_expired(self, order: Order) -> None:
        await self._redraw_checkout(order)

    async def send_goods(self, order: Order) -> None:
        delivery = order.delivery or {}
        text, rows = screens.goods(order, delivery, ready=order.status.value == "completed")
        if not delivery.get("qr") or self._settings.bot_mode == "off":
            await self._send(order.user_id, text, rows)
            return
        buffer = io.BytesIO()
        segno.make(delivery["qr"], error="m").save(buffer, kind="png", scale=10, border=4)
        photo = BufferedInputFile(buffer.getvalue(), f"esim-{order.id}.png")
        fits = len(text) <= CAPTION_LIMIT
        try:
            markup = InlineKeyboardMarkup(inline_keyboard=rows) if fits else None
            await self._bot.send_photo(order.user_id, photo, caption=text if fits else None, reply_markup=markup)
        except TelegramAPIError as exc:
            logger.warning("QR for order %s was not delivered: %s", order.id, exc)
            fits = False  # the codes below are enough to install the eSIM by hand
        if not fits:
            await self._send(order.user_id, text, rows)

    async def order_refunded(self, order: Order, target: RefundTarget, reason: str | None) -> None:
        if order.payment_method == "test":
            text = f"↩️ Заказ №{order.id}: проверка возврата прошла, денег в нём не было."
        else:
            where = "на баланс в магазине" if target is RefundTarget.BALANCE else "тем же способом, которым вы платили"
            text = f"↩️ Заказ №{order.id}: вернули {money(order.amount, order.currency)} {where}."
        await self._send(
            order.user_id,
            f"{text}\n{escape(reason)}" if reason else text,
            [[button("Заказать снова", f"+again:{order.id}"), button("В магазин", "+home")]],
        )

    async def overpayment(self, user_id: int, order_id: int, amount: Decimal) -> None:
        value = money(amount, self._settings.base_currency)
        await self._send(user_id, f"Заказ №{order_id} был оплачен дважды. {value} зачислены на ваш баланс.")
        await self._send_admins(f"Двойная оплата заказа №{order_id}: {value} зачислены на баланс клиента.")

    async def referral_reward(self, user_id: int, amount: Decimal) -> None:
        value = money(amount, self._settings.base_currency)
        if amount >= Decimal("0.01"):
            await self._send(user_id, f"🎁 Ваш друг сделал покупку: +{value} на баланс.")


def describe_order(order: Order) -> str:
    paid_with = GATEWAY_TITLES.get(order.payment_method or "", "не оплачен")
    lines = [
        f"<b>№{order.id}</b> · {escape(order.product_title)}, {escape(order.variant_title)}",
        f"Сумма: {money(order.amount, order.currency)} · {paid_with}",
        f'Клиент: <a href="tg://user?id={order.user_id}">{order.user_id}</a>',
    ]
    lines += [
        f"{screens.INPUT_LABEL.get(key, 'Данные')}: <code>{escape(value)}</code>"
        for key, value in order.input_data.items()
    ]
    if order.error:
        lines.append(f"Причина: {escape(order.error)}")
    return "\n".join(lines)
