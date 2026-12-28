"""Architectural slots: visible in the interface, waiting for a contract with a provider."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Order, Payment
from app.payments.base import GatewayError, GatewayStatus, PaymentGateway, PaymentStart


class SbpGateway(PaymentGateway):
    """Faster Payments System (SBP).

    ENABLE_SBP=true turns the method on in the UI. Before that, implement `create_payment` for your
    acquirer (YooKassa, T-Bank, Tochka...): create a payment, return its confirmation URL and id, and
    pass the acquirer's webhook to `OrderService.confirm_payment`, just like `CryptoPayGateway` does.
    """

    code = "sbp"
    title = "СБП"
    subtitle = "Перевод по QR из приложения банка"
    assets = ("RUB",)

    def __init__(self, enabled: bool) -> None:
        self._enabled = enabled

    @property
    def status(self) -> GatewayStatus:
        return GatewayStatus.AVAILABLE if self._enabled else GatewayStatus.SOON

    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart:
        raise GatewayError("Оплата через СБП ещё не подключена, выберите другой способ")


class TonConnectGateway(PaymentGateway):
    """TON Connect: direct wallet transfer. Needs an on-chain watcher that matches the payment id in the comment."""

    code = "ton_connect"
    title = "TON Connect"
    subtitle = "Напрямую с кошелька TON"
    assets = ("TON",)

    def __init__(self, enabled: bool) -> None:
        self._enabled = enabled

    @property
    def status(self) -> GatewayStatus:
        return GatewayStatus.AVAILABLE if self._enabled else GatewayStatus.SOON

    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart:
        raise GatewayError("TON Connect ещё не подключён, выберите другой способ")
