from __future__ import annotations

from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import DomainError
from app.models import Order, Payment
from app.payments.base import GatewayStatus, PaymentGateway, PaymentStart, RefundTarget


class DryRunGateway(PaymentGateway):
    """Lets an admin walk through a whole purchase without money. Works for fake goods of MockProvider only."""

    code = "test"
    title = "Проверка без оплаты"

    @property
    def status(self) -> GatewayStatus:
        return GatewayStatus.HIDDEN  # customers never see it, the registry gives it to admins only

    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart:
        if order.provider != "mock":
            raise DomainError("Без оплаты можно проверить только тестовый товар", "gateway_unavailable")
        return PaymentStart(paid=True, asset_amount=Decimal(0))

    async def refund(self, payment: Payment) -> RefundTarget:
        return RefundTarget.ORIGINAL  # nothing was paid, so nothing must land on the balance
