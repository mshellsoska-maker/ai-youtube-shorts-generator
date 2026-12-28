from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from decimal import Decimal
from enum import StrEnum
from typing import Any

from app.models import FulfillmentType


class ProviderError(Exception):
    """The provider could not take the order. The order is handed over to the admins."""


class ProviderState(StrEnum):
    PENDING = "pending"
    COMPLETED = "completed"
    FAILED = "failed"  # needs a human
    EXPIRED = "expired"  # the service was not provided (e.g. no SMS came): refund automatically


@dataclass(frozen=True, slots=True)
class CatalogItem:
    """One purchasable package as the provider describes it. `cost_usd` is the purchase price."""

    product_slug: str
    product_title: str
    sku: str
    title: str
    cost_usd: Decimal
    subtitle: str = ""
    description: str = ""
    icon: str = ""
    color: str = ""
    keywords: str = ""
    fulfillment_type: FulfillmentType = FulfillmentType.AUTO
    attributes: dict[str, Any] = field(default_factory=dict)
    input_fields: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class ProviderOrderRequest:
    #: Our order id. Pass it to the provider as an idempotency key / external reference.
    order_id: int
    variant_id: int
    sku: str
    fulfillment_type: FulfillmentType
    product_title: str
    variant_title: str
    input_data: dict[str, str]


@dataclass(frozen=True, slots=True)
class Delivery:
    """What the customer receives. `qr` is raw text that the client renders as a QR code."""

    fields: list[tuple[str, str]] = field(default_factory=list)
    qr: str | None = None
    note: str | None = None

    def dump(self) -> dict[str, Any]:
        return {
            "fields": [{"label": label, "value": value} for label, value in self.fields],
            "qr": self.qr,
            "note": self.note,
        }


@dataclass(frozen=True, slots=True)
class ProviderResult:
    state: ProviderState
    provider_order_id: str | None = None
    #: With PENDING it is a partial result, e.g. a rented number that still waits for its SMS.
    delivery: Delivery | None = None
    error: str | None = None


class FulfillmentProvider(ABC):
    """Adapter interface for a supplier of digital goods."""

    code: str

    @abstractmethod
    async def get_catalog(self, section: str) -> list[CatalogItem]:
        """Everything the supplier sells in a catalog section: esim, subscriptions, giftcards or otp."""

    @abstractmethod
    async def create_order(self, request: ProviderOrderRequest) -> ProviderResult:
        """Buy one item. Raise ProviderError, or return FAILED, if it did not work out."""

    @abstractmethod
    async def check_order_status(self, provider_order_id: str) -> ProviderResult:
        """Called periodically while the order is PENDING. Raise ProviderError on a temporary failure."""
