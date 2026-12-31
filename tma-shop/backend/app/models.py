from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, BigInteger, Enum, ForeignKey, Index, Numeric, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base, UTCDateTime, utcnow

Money = Numeric(14, 4)
CryptoAmount = Numeric(24, 9)
Json = JSON().with_variant(JSONB(), "postgresql")


def _enum(cls: type[StrEnum]) -> Enum:
    return Enum(cls, native_enum=False, length=32, values_callable=lambda e: [m.value for m in e])


class OrderStatus(StrEnum):
    PENDING_PAYMENT = "pending_payment"
    PAID = "paid"
    PROCESSING = "processing"
    COMPLETED = "completed"
    REFUNDED = "refunded"
    CANCELLED = "cancelled"


class FulfillmentType(StrEnum):
    AUTO = "auto"
    MANUAL = "manual"


class PaymentStatus(StrEnum):
    PENDING = "pending"
    PAID = "paid"
    CREDITED = "credited"  # money arrived for an already paid order and went to the user's balance
    CANCELLED = "cancelled"
    REFUNDED = "refunded"


class BalanceTxKind(StrEnum):
    REFERRAL = "referral"
    REFERRAL_REVERSAL = "referral_reversal"
    PURCHASE = "purchase"
    REFUND = "refund"
    OVERPAYMENT = "overpayment"


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    username: Mapped[str | None] = mapped_column(String(64))
    first_name: Mapped[str] = mapped_column(String(128), default="")
    ref_code: Mapped[str] = mapped_column(String(16), unique=True)
    referrer_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    balance: Mapped[Decimal] = mapped_column(Money, default=Decimal(0))
    is_banned: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Category(Base):
    __tablename__ = "categories"

    id: Mapped[int] = mapped_column(primary_key=True)
    slug: Mapped[str] = mapped_column(String(64), unique=True)
    title: Mapped[str] = mapped_column(String(128))
    subtitle: Mapped[str] = mapped_column(String(255), default="")
    sort: Mapped[int] = mapped_column(default=0)
    is_active: Mapped[bool] = mapped_column(default=True)


class Product(Base):
    __tablename__ = "products"

    id: Mapped[int] = mapped_column(primary_key=True)
    category_id: Mapped[int] = mapped_column(ForeignKey("categories.id"), index=True)
    slug: Mapped[str] = mapped_column(String(96), unique=True)
    title: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text, default="")
    icon: Mapped[str] = mapped_column(String(16), default="")
    color: Mapped[str] = mapped_column(String(16), default="")
    keywords: Mapped[str] = mapped_column(Text, default="")
    search_text: Mapped[str] = mapped_column(Text, default="")
    markup_percent: Mapped[Decimal | None] = mapped_column(Numeric(7, 2))
    sort: Mapped[int] = mapped_column(default=0)
    is_active: Mapped[bool] = mapped_column(default=True)

    category: Mapped[Category] = relationship(lazy="raise")
    variants: Mapped[list[ProductVariant]] = relationship(
        back_populates="product", lazy="raise", order_by="(ProductVariant.sort, ProductVariant.id)"
    )


class ProductVariant(Base):
    __tablename__ = "product_variants"
    __table_args__ = (UniqueConstraint("provider", "sku", name="uq_product_variants_provider_sku"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    provider: Mapped[str] = mapped_column(String(32))
    sku: Mapped[str] = mapped_column(String(128))
    title: Mapped[str] = mapped_column(String(128))
    subtitle: Mapped[str] = mapped_column(String(255), default="")
    cost: Mapped[Decimal] = mapped_column(Money)  # purchase cost in BASE_CURRENCY, before markup
    fulfillment_type: Mapped[FulfillmentType] = mapped_column(_enum(FulfillmentType))
    attributes: Mapped[dict[str, Any]] = mapped_column(Json, default=dict)
    input_fields: Mapped[list[dict[str, Any]]] = mapped_column(Json, default=list)
    sort: Mapped[int] = mapped_column(default=0)
    is_active: Mapped[bool] = mapped_column(default=True)
    # False when the supplier dropped the SKU; kept apart from the admin's own is_active switch.
    is_available: Mapped[bool] = mapped_column(default=True)

    product: Mapped[Product] = relationship(back_populates="variants", lazy="raise")


class StockItem(Base):
    """A pre-loaded key/account sold by the `stock` provider."""

    __tablename__ = "stock_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    variant_id: Mapped[int] = mapped_column(ForeignKey("product_variants.id"), index=True)
    payload: Mapped[str] = mapped_column(Text)
    order_id: Mapped[int | None] = mapped_column(ForeignKey("orders.id"), unique=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (Index("ix_orders_status_next_check", "status", "next_check_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    variant_id: Mapped[int] = mapped_column(ForeignKey("product_variants.id"))
    status: Mapped[OrderStatus] = mapped_column(_enum(OrderStatus), default=OrderStatus.PENDING_PAYMENT)
    # Snapshot of the catalog at purchase time: later catalog edits must not change history.
    product_title: Mapped[str] = mapped_column(String(128))
    variant_title: Mapped[str] = mapped_column(String(128))
    icon: Mapped[str] = mapped_column(String(16), default="")
    color: Mapped[str] = mapped_column(String(16), default="")
    category: Mapped[str] = mapped_column(String(64), default="")
    product_slug: Mapped[str] = mapped_column(String(96), default="")
    provider: Mapped[str] = mapped_column(String(32))
    sku: Mapped[str] = mapped_column(String(128))
    fulfillment_type: Mapped[FulfillmentType] = mapped_column(_enum(FulfillmentType))
    cost: Mapped[Decimal] = mapped_column(Money)
    amount: Mapped[Decimal] = mapped_column(Money)
    currency: Mapped[str] = mapped_column(String(8))
    input_data: Mapped[dict[str, str]] = mapped_column(Json, default=dict)
    delivery: Mapped[dict[str, Any] | None] = mapped_column(Json)
    payment_method: Mapped[str | None] = mapped_column(String(32))
    provider_order_id: Mapped[str | None] = mapped_column(String(128))
    needs_admin: Mapped[bool] = mapped_column(default=False)
    admin_id: Mapped[int | None] = mapped_column(BigInteger)
    error: Mapped[str | None] = mapped_column(Text)
    # The bot's message with the payment buttons: it turns into the state of the order after payment.
    checkout_message_id: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    next_check_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class Payment(Base):
    __tablename__ = "payments"
    __table_args__ = (UniqueConstraint("gateway", "external_id", name="uq_payments_gateway_external_id"),)

    # A UUID: it travels to the payment systems as the invoice payload.
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    gateway: Mapped[str] = mapped_column(String(32))
    status: Mapped[PaymentStatus] = mapped_column(_enum(PaymentStatus), default=PaymentStatus.PENDING, index=True)
    asset: Mapped[str] = mapped_column(String(16))  # XTR / USDT / TON / BTC / base currency
    asset_amount: Mapped[Decimal | None] = mapped_column(CryptoAmount)
    amount: Mapped[Decimal] = mapped_column(Money)  # in BASE_CURRENCY
    external_id: Mapped[str | None] = mapped_column(String(255))
    pay_url: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)


class BalanceTransaction(Base):
    __tablename__ = "balance_transactions"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    order_id: Mapped[int | None] = mapped_column(ForeignKey("orders.id"))
    kind: Mapped[BalanceTxKind] = mapped_column(_enum(BalanceTxKind))
    amount: Mapped[Decimal] = mapped_column(Money)  # signed
    # Unique per business event ("referral:order:5"): a second attempt violates the constraint.
    idempotency_key: Mapped[str] = mapped_column(String(128), unique=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)
