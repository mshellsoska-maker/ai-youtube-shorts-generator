from __future__ import annotations

import asyncio
import logging
from decimal import Decimal

from aiogram import F, Router
from aiogram.types import Message, PreCheckoutQuery

from app.context import AppContext
from app.payments.base import PaymentConfirmation

logger = logging.getLogger(__name__)


async def pre_checkout(query: PreCheckoutQuery, ctx: AppContext) -> None:
    """Telegram waits 10 seconds for the answer. This is the last chance to refuse the money."""
    ok = query.currency == "XTR" and await ctx.orders.can_accept_stars(
        query.invoice_payload, query.from_user.id, query.total_amount
    )
    await query.answer(ok=ok, error_message=None if ok else "Счёт устарел. Оформите заказ заново.")


async def successful_payment(message: Message, ctx: AppContext) -> None:
    payment = message.successful_payment
    assert payment is not None
    confirmation = PaymentConfirmation(
        payment_id=payment.invoice_payload,
        external_id=payment.telegram_payment_charge_id,
        asset=payment.currency,
        asset_amount=Decimal(payment.total_amount),
    )
    for attempt in range(3):
        try:
            await ctx.orders.confirm_payment("stars", confirmation)
            return
        except Exception:
            logger.exception("could not register Stars payment %s", confirmation)
            await asyncio.sleep(attempt + 1)
    # In webhook mode the exception becomes HTTP 500 and Telegram delivers the update again.
    raise RuntimeError(f"Stars payment {confirmation.external_id} was not registered")


def build_payments_router() -> Router:
    router = Router(name="payments")
    router.pre_checkout_query.register(pre_checkout)
    router.message.register(successful_payment, F.successful_payment)
    return router
