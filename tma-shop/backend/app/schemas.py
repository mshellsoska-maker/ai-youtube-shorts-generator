from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, StringConstraints

from app.models import FulfillmentType, OrderStatus

# Money travels as a string, so JavaScript never rounds it.
Amount = Annotated[Decimal, PlainSerializer(lambda v: f"{v:.2f}", return_type=str)]
CryptoValue = Annotated[Decimal, PlainSerializer(lambda v: f"{v.normalize():f}", return_type=str)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]


class PriceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    amount: Amount
    currency: str
    stars: int
    rub: Amount
    crypto: dict[str, CryptoValue]


class CategoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    slug: str
    title: str
    subtitle: str


class ProductOut(BaseModel):
    slug: str
    category: str
    title: str
    icon: str
    color: str
    price_from: PriceOut
    instant: bool


class InputField(BaseModel):
    key: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,31}$")]
    label: Title
    placeholder: str = ""
    hint: str = ""
    type: Literal["text", "email", "url"] = "text"
    required: bool = True
    pattern: str | None = None


class VariantOut(BaseModel):
    id: int
    title: str
    subtitle: str
    fulfillment_type: FulfillmentType
    in_stock: bool
    attributes: dict[str, Any]
    input_fields: list[InputField]
    price: PriceOut


class ProductDetailOut(BaseModel):
    slug: str
    category: str
    title: str
    description: str
    icon: str
    color: str
    variants: list[VariantOut]


class PaymentMethodOut(BaseModel):
    code: str
    title: str
    subtitle: str
    status: str
    assets: list[str]


class OrderCreateIn(BaseModel):
    variant_id: int
    input: dict[str, Annotated[str, StringConstraints(max_length=256)]] = Field(default_factory=dict, max_length=10)


class PayIn(BaseModel):
    method: str
    asset: str | None = None


class PayOut(BaseModel):
    payment_id: str
    method: str
    pay_url: str | None
    paid: bool


class DeliveryField(BaseModel):
    label: str
    value: str


class DeliveryOut(BaseModel):
    fields: list[DeliveryField] = []
    qr: str | None = None
    note: str | None = None


class OrderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    status: OrderStatus
    product_title: str
    variant_title: str
    product_slug: str
    category: str
    icon: str
    color: str
    fulfillment_type: FulfillmentType
    amount: Amount
    currency: str
    payment_method: str | None
    created_at: datetime
    expires_at: datetime


class OrderDetailOut(OrderOut):
    price: PriceOut
    input_data: dict[str, str]
    delivery: DeliveryOut | None
    refunded_to: Literal["original", "balance"] | None


class MeOut(BaseModel):
    id: int
    first_name: str
    balance: Amount
    currency: str
    is_admin: bool
    referral_link: str
    referral_percent: CryptoValue
    invited: int
    earned: Amount
    support_contact: str


# --- admin ---


class MethodRevenueOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    gateway: str
    asset: str
    count: int
    amount: Amount
    asset_amount: CryptoValue


class ReportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    since: datetime
    revenue: Amount
    profit: Amount
    orders: int
    methods: list[MethodRevenueOut]


class AdminOrderOut(OrderOut):
    user_id: int
    input_data: dict[str, str]
    needs_admin: bool
    admin_id: int | None
    error: str | None


class CompleteIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=3000)]


class SettingsIO(BaseModel):
    markup_percent: Annotated[Decimal, Field(ge=0, le=1000)]


class AdminVariantOut(BaseModel):
    id: int
    provider: str
    sku: str
    title: str
    subtitle: str
    cost: Amount
    price: Amount
    fulfillment_type: FulfillmentType
    is_active: bool
    is_available: bool
    stock: int | None


class AdminProductOut(BaseModel):
    id: int
    category: str
    slug: str
    title: str
    markup_percent: CryptoValue | None
    is_active: bool
    variants: list[AdminVariantOut]


class ProductCreateIn(BaseModel):
    category: str
    slug: Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9-]{1,95}$")]
    title: Title
    description: str = ""
    icon: Annotated[str, StringConstraints(max_length=16)] = ""
    color: Annotated[str, StringConstraints(pattern=r"^(#[0-9a-fA-F]{6})?$")] = ""
    keywords: str = ""


class ProductPatchIn(BaseModel):
    title: Title | None = None
    description: str | None = None
    is_active: bool | None = None
    markup_percent: Annotated[Decimal, Field(ge=0, le=1000)] | None = None
    sort: int | None = None


class VariantCreateIn(BaseModel):
    title: Title
    subtitle: Annotated[str, StringConstraints(max_length=255)] = ""
    cost: Annotated[Decimal, Field(gt=0, le=100_000)]
    #: auto = sold from uploaded keys, manual = an operator fulfils the order
    fulfillment_type: FulfillmentType
    input_fields: list[InputField] = Field(default_factory=list, max_length=5)


class VariantPatchIn(BaseModel):
    title: Title | None = None
    subtitle: Annotated[str, StringConstraints(max_length=255)] | None = None
    cost: Annotated[Decimal, Field(gt=0, le=100_000)] | None = None
    is_active: bool | None = None
    sort: int | None = None


class StockIn(BaseModel):
    keys: Annotated[
        list[Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]],
        Field(max_length=1000),
    ]


class StockOut(BaseModel):
    added: int
    available: int
