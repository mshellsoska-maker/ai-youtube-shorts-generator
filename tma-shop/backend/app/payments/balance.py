from __future__ import annotations

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import DomainError
from app.models import BalanceTransaction, BalanceTxKind, Order, Payment, User
from app.payments.base import GatewayStatus, PaymentGateway, PaymentStart


class BalanceGateway(PaymentGateway):
    """Internal balance (referral rewards, refunds). Settles inside the caller's DB transaction."""

    code = "balance"
    title = "Баланс"
    subtitle = "Бонусы и возвраты"

    @property
    def status(self) -> GatewayStatus:
        return GatewayStatus.AVAILABLE

    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart:
        # The balance check and the debit are one statement, so parallel requests cannot overspend.
        result = await session.execute(
            update(User)
            .where(User.id == order.user_id, User.balance >= order.amount)
            .values(balance=User.balance - order.amount)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount == 0:  # type: ignore[attr-defined]
            raise DomainError("Недостаточно средств на балансе", "insufficient_balance")
        session.add(
            BalanceTransaction(
                user_id=order.user_id,
                order_id=order.id,
                kind=BalanceTxKind.PURCHASE,
                amount=-order.amount,
                idempotency_key=f"purchase:{payment.id}",
            )
        )
        return PaymentStart(paid=True, asset_amount=order.amount)
