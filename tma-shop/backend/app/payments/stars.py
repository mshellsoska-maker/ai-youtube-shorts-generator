from __future__ import annotations

from decimal import Decimal

from aiogram import Bot
from aiogram.exceptions import TelegramAPIError, TelegramBadRequest
from aiogram.types import LabeledPrice
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Order, Payment
from app.payments.base import GatewayError, GatewayStatus, PaymentGateway, PaymentStart, RefundTarget
from app.services.rates import RatesService


class StarsGateway(PaymentGateway):
    """Telegram Stars. Confirmation arrives as `successful_payment`, see `bot/payments.py`."""

    code = "stars"
    title = "Telegram Stars"
    subtitle = "Оплата внутри Telegram"
    assets = ("XTR",)

    def __init__(self, bot: Bot, rates: RatesService) -> None:
        self._bot = bot
        self._rates = rates

    @property
    def status(self) -> GatewayStatus:
        return GatewayStatus.AVAILABLE

    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart:
        stars = self._rates.quote(order.amount, await self._rates.get()).stars
        try:
            link = await self._bot.create_invoice_link(
                title=order.product_title[:32],
                description=f"{order.variant_title} · заказ №{order.id}"[:255],
                payload=payment.id,
                currency="XTR",
                prices=[LabeledPrice(label=order.variant_title[:32], amount=stars)],
            )
        except TelegramAPIError as exc:
            raise GatewayError() from exc
        return PaymentStart(pay_url=link, asset_amount=Decimal(stars))

    async def refund(self, payment: Payment) -> RefundTarget:
        if not payment.external_id:
            raise GatewayError("У платежа нет идентификатора Telegram, возврат невозможен")
        try:
            await self._bot.refund_star_payment(user_id=payment.user_id, telegram_payment_charge_id=payment.external_id)
        except TelegramBadRequest as exc:
            # A retry after a crash between the refund and our commit: the money is already back.
            if "CHARGE_ALREADY_REFUNDED" not in exc.message:
                raise GatewayError(f"Telegram отклонил возврат: {exc.message}") from exc
        except TelegramAPIError as exc:
            raise GatewayError() from exc
        return RefundTarget.ORIGINAL
