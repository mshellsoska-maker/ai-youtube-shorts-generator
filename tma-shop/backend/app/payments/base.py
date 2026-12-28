from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from decimal import Decimal
from enum import StrEnum

from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import DomainError
from app.models import Order, Payment


class GatewayStatus(StrEnum):
    AVAILABLE = "available"
    SOON = "soon"
    HIDDEN = "hidden"


class RefundTarget(StrEnum):
    ORIGINAL = "original"  # the money went back the way it came
    BALANCE = "balance"  # the caller must credit the internal balance


class GatewayError(DomainError):
    def __init__(self, message: str = "Платёжная система временно недоступна, попробуйте ещё раз") -> None:
        super().__init__(message, "gateway_error", 502)


@dataclass(frozen=True, slots=True)
class PaymentStart:
    """What the Mini App has to do next. `paid` means that nothing is left to do."""

    pay_url: str | None = None
    external_id: str | None = None
    asset_amount: Decimal | None = None
    paid: bool = False


@dataclass(frozen=True, slots=True)
class PaymentConfirmation:
    payment_id: str
    external_id: str
    asset: str
    asset_amount: Decimal


class PaymentGateway(ABC):
    """Strategy interface. To add a method: implement it and register it in `payments/registry.py`."""

    code: str
    title: str
    subtitle: str = ""
    assets: tuple[str, ...] = ()
    #: True if `check_payment` can ask the payment system for the current state.
    supports_polling: bool = False

    @property
    @abstractmethod
    def status(self) -> GatewayStatus: ...

    @abstractmethod
    async def create_payment(self, session: AsyncSession, order: Order, payment: Payment) -> PaymentStart: ...

    async def check_payment(self, payment: Payment) -> PaymentConfirmation | None:
        """Return a confirmation if the payment system says the invoice is paid."""
        return None

    async def cancel_payment(self, payment: Payment) -> None:
        """Best effort: make an unpaid invoice unpayable."""

    async def refund(self, payment: Payment) -> RefundTarget:
        return RefundTarget.BALANCE
