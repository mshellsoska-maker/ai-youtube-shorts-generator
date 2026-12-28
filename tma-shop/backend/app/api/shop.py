from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select

from app.api.deps import Ctx, CurrentUser, Session, get_current_user
from app.errors import NotFoundError
from app.models import BalanceTransaction, Category, FulfillmentType, Order, OrderStatus, PaymentStatus
from app.schemas import (
    CategoryOut,
    DeliveryOut,
    InputField,
    MeOut,
    OrderCreateIn,
    OrderDetailOut,
    OrderOut,
    PayIn,
    PaymentMethodOut,
    PayOut,
    PriceOut,
    ProductDetailOut,
    ProductOut,
    VariantOut,
)  # fmt: skip
from app.services.users import REF_PREFIX, referral_stats

router = APIRouter(prefix="/api", tags=["shop"], dependencies=[Depends(get_current_user)])


@router.get("/me")
async def me(ctx: Ctx, session: Session, user: CurrentUser) -> MeOut:
    stats = await referral_stats(session, user.id)
    app_path = f"/{ctx.settings.mini_app_short_name}" if ctx.settings.mini_app_short_name else ""
    return MeOut(
        id=user.id,
        first_name=user.first_name,
        balance=user.balance,
        currency=ctx.settings.base_currency,
        is_admin=user.id in ctx.settings.admin_ids,
        referral_link=f"https://t.me/{ctx.bot_username}{app_path}?startapp={REF_PREFIX}{user.ref_code}",
        referral_percent=ctx.settings.referral_percent,
        invited=stats.invited,
        earned=stats.earned,
        support_contact=ctx.settings.support_contact,
    )


@router.get("/categories")
async def categories(session: Session) -> list[CategoryOut]:
    rows = await session.scalars(select(Category).where(Category.is_active.is_(True)).order_by(Category.sort))
    return [CategoryOut.model_validate(row) for row in rows]


@router.get("/products")
async def products(
    ctx: Ctx,
    session: Session,
    category: str | None = None,
    q: Annotated[str | None, Query(max_length=64)] = None,
) -> list[ProductOut]:
    rows = await ctx.catalog.list_products(session, category, q)
    prices = await ctx.catalog.price_all(session, rows)
    rates = await ctx.rates.get()
    result = []
    for product in rows:
        variants = [v for v in product.variants if v.is_active and v.is_available]
        lowest: Decimal = min(prices[v.id] for v in variants)
        result.append(
            ProductOut(
                slug=product.slug,
                category=product.category.slug,
                title=product.title,
                icon=product.icon,
                color=product.color,
                price_from=PriceOut.model_validate(ctx.rates.quote(lowest, rates)),
                instant=any(v.fulfillment_type is FulfillmentType.AUTO for v in variants),
            )
        )
    return result


@router.get("/products/{slug}")
async def product_detail(slug: str, ctx: Ctx, session: Session) -> ProductDetailOut:
    product = await ctx.catalog.get_product(session, slug)
    if product is None:
        raise NotFoundError("Товар не найден")
    prices = await ctx.catalog.price_all(session, [product])
    sold_out = await ctx.catalog.out_of_stock(session, product.variants)
    rates = await ctx.rates.get()
    return ProductDetailOut(
        slug=product.slug,
        category=product.category.slug,
        title=product.title,
        description=product.description,
        icon=product.icon,
        color=product.color,
        variants=[
            VariantOut(
                id=v.id,
                title=v.title,
                subtitle=v.subtitle,
                fulfillment_type=v.fulfillment_type,
                in_stock=v.id not in sold_out,
                attributes=v.attributes,
                input_fields=[InputField.model_validate(f) for f in v.input_fields],
                price=PriceOut.model_validate(ctx.rates.quote(prices[v.id], rates)),
            )
            for v in product.variants
            if v.is_active and v.is_available
        ],
    )


@router.get("/payment-methods")
async def payment_methods(ctx: Ctx) -> list[PaymentMethodOut]:
    return [
        PaymentMethodOut(code=g.code, title=g.title, subtitle=g.subtitle, status=g.status.value, assets=list(g.assets))
        for g in ctx.gateways.visible()
    ]


async def _detail(ctx: Ctx, order: Order) -> OrderDetailOut:
    refunded_to: Literal["original", "balance"] | None = None
    if order.status is OrderStatus.REFUNDED:
        key = BalanceTransaction.idempotency_key == f"refund:order:{order.id}"
        async with ctx.sessions() as session:
            credited = await session.scalar(select(BalanceTransaction.id).where(key))
        refunded_to = "balance" if credited else "original"
    return OrderDetailOut(
        **OrderOut.model_validate(order).model_dump(),
        price=PriceOut.model_validate(ctx.rates.quote(order.amount, await ctx.rates.get())),
        input_data=order.input_data,
        delivery=DeliveryOut.model_validate(order.delivery) if order.delivery else None,
        refunded_to=refunded_to,
    )


@router.post("/orders", status_code=201)
async def create_order(body: OrderCreateIn, ctx: Ctx, user: CurrentUser) -> OrderDetailOut:
    if await ctx.kv.hit(f"rate:orders:{user.id}", 60) > 10:
        raise HTTPException(429, "Слишком много заказов подряд, подождите минуту")
    return await _detail(ctx, await ctx.orders.create(user.id, body.variant_id, body.input))


@router.get("/orders")
async def list_orders(
    session: Session,
    user: CurrentUser,
    before: int | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> list[OrderOut]:
    statement = select(Order).where(Order.user_id == user.id).order_by(Order.id.desc()).limit(limit)
    if before:
        statement = statement.where(Order.id < before)
    return [OrderOut.model_validate(order) for order in await session.scalars(statement)]


@router.get("/orders/{order_id}")
async def get_order(order_id: int, ctx: Ctx, session: Session, user: CurrentUser) -> OrderDetailOut:
    return await _detail(ctx, await ctx.orders.get_for_user(session, user.id, order_id))


@router.post("/orders/{order_id}/pay")
async def pay(order_id: int, body: PayIn, ctx: Ctx, user: CurrentUser) -> PayOut:
    payment = await ctx.orders.pay(user.id, order_id, body.method, body.asset)
    paid = payment.status is not PaymentStatus.PENDING
    return PayOut(payment_id=payment.id, method=payment.gateway, pay_url=payment.pay_url, paid=paid)


@router.post("/orders/{order_id}/check")
async def check_payment(order_id: int, ctx: Ctx, session: Session, user: CurrentUser) -> OrderDetailOut:
    """«Я оплатил»: ask the payment system right now instead of waiting for its webhook."""
    order = await ctx.orders.get_for_user(session, user.id, order_id)
    if order.status in (OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED):
        if await ctx.kv.hit(f"rate:check:{order_id}", 10) <= 5:
            await ctx.orders.poll_order_payments(order_id)
        await session.refresh(order)
    return await _detail(ctx, order)


@router.post("/orders/{order_id}/cancel", status_code=204)
async def cancel_order(order_id: int, ctx: Ctx, user: CurrentUser) -> None:
    await ctx.orders.cancel(user.id, order_id)
