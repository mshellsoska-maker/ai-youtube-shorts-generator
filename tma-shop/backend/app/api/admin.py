from __future__ import annotations

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps import Admin, Ctx, Session, get_admin
from app.errors import ConflictError, DomainError, NotFoundError
from app.fulfillment.base import Delivery
from app.models import Category, FulfillmentType, Order, OrderStatus, Product, ProductVariant, StockItem
from app.schemas import (
    AdminOrderOut,
    AdminProductOut,
    AdminVariantOut,
    CompleteIn,
    ProductCreateIn,
    ProductPatchIn,
    ReportOut,
    SettingsIO,
    StockIn,
    StockOut,
    VariantCreateIn,
    VariantPatchIn,
)  # fmt: skip
from app.services.app_settings import get_markup, set_markup
from app.services.catalog import SyncReport, refresh_search_text
from app.services.stats import revenue_report

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(get_admin)])


# --- statistics and settings ---


@router.get("/stats")
async def stats(ctx: Ctx, session: Session, period: Literal["day", "month"] = "day") -> ReportOut:
    return ReportOut.model_validate(await revenue_report(session, period, ctx.settings.report_timezone))


@router.get("/settings")
async def read_settings(ctx: Ctx, session: Session) -> SettingsIO:
    return SettingsIO(markup_percent=await get_markup(session, ctx.settings))


@router.put("/settings")
async def write_settings(body: SettingsIO, session: Session) -> SettingsIO:
    await set_markup(session, body.markup_percent)
    return body


# --- orders ---


@router.get("/orders")
async def orders(
    session: Session,
    status: OrderStatus | None = None,
    queue: bool = False,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[AdminOrderOut]:
    statement = select(Order).order_by(Order.id.desc()).limit(limit)
    if status:
        statement = statement.where(Order.status == status)
    if queue:
        statement = statement.where(
            Order.needs_admin.is_(True), Order.status.in_([OrderStatus.PAID, OrderStatus.PROCESSING])
        )
    return [AdminOrderOut.model_validate(order) for order in await session.scalars(statement)]


@router.post("/orders/{order_id}/take", status_code=204)
async def take(order_id: int, ctx: Ctx, admin: Admin) -> None:
    await ctx.orders.take(order_id, admin.id)


@router.post("/orders/{order_id}/complete", status_code=204)
async def complete(order_id: int, body: CompleteIn, ctx: Ctx, admin: Admin) -> None:
    if not await ctx.orders.complete(order_id, Delivery(note=body.text), admin_id=admin.id):
        raise ConflictError("Заказ уже закрыт")


@router.post("/orders/{order_id}/refund")
async def refund(order_id: int, ctx: Ctx) -> dict[str, str]:
    return {"target": (await ctx.orders.refund(order_id)).value}


# --- catalog ---


@router.post("/catalog/sync")
async def sync(ctx: Ctx) -> list[SyncReport]:
    return await ctx.catalog.sync_all()


@router.get("/products")
async def list_products(ctx: Ctx, session: Session, category: str | None = None) -> list[AdminProductOut]:
    statement = (
        select(Product)
        .join(Category)
        .options(selectinload(Product.variants), selectinload(Product.category))
        .order_by(Category.sort, Product.sort, Product.id)
    )
    if category:
        statement = statement.where(Category.slug == category)
    products = list(await session.scalars(statement))
    prices = await ctx.catalog.price_all(session, products)
    rows = await session.execute(
        select(StockItem.variant_id, func.count()).where(StockItem.order_id.is_(None)).group_by(StockItem.variant_id)
    )
    stock = {variant_id: count for variant_id, count in rows}
    return [
        AdminProductOut(
            id=p.id,
            category=p.category.slug,
            slug=p.slug,
            title=p.title,
            markup_percent=p.markup_percent,
            is_active=p.is_active,
            variants=[
                AdminVariantOut(
                    id=v.id,
                    provider=v.provider,
                    sku=v.sku,
                    title=v.title,
                    subtitle=v.subtitle,
                    cost=v.cost,
                    price=prices[v.id],
                    fulfillment_type=v.fulfillment_type,
                    is_active=v.is_active,
                    is_available=v.is_available,
                    stock=stock.get(v.id, 0) if _uses_stock(v) else None,
                )
                for v in p.variants
            ],
        )
        for p in products
    ]


@router.post("/products", status_code=201)
async def create_product(body: ProductCreateIn, session: Session) -> dict[str, int]:
    category = await session.scalar(select(Category).where(Category.slug == body.category))
    if category is None:
        raise NotFoundError("Категория не найдена")
    if await session.scalar(select(Product.id).where(Product.slug == body.slug)):
        raise ConflictError("Товар с таким адресом уже есть")
    product = Product(category_id=category.id, **body.model_dump(exclude={"category"}))
    refresh_search_text(product)
    session.add(product)
    await session.commit()
    return {"id": product.id}


@router.patch("/products/{product_id}", status_code=204)
async def patch_product(product_id: int, body: ProductPatchIn, session: Session) -> None:
    product = await _get(session, Product, product_id)
    for key, value in body.model_dump(exclude_unset=True).items():
        if value is None and key != "markup_percent":  # null resets the markup to the global one
            continue
        setattr(product, key, value)
    refresh_search_text(product)
    await session.commit()


@router.post("/products/{product_id}/variants", status_code=201)
async def create_variant(product_id: int, body: VariantCreateIn, session: Session) -> dict[str, int]:
    product = await _get(session, Product, product_id)
    variant = ProductVariant(
        product_id=product.id,
        provider="stock",
        sku=f"custom:{uuid.uuid4().hex}",
        attributes={},
        **body.model_dump(),
    )
    session.add(variant)
    await session.commit()
    return {"id": variant.id}


@router.patch("/variants/{variant_id}", status_code=204)
async def patch_variant(variant_id: int, body: VariantPatchIn, session: Session) -> None:
    variant = await _get(session, ProductVariant, variant_id)
    for key, value in body.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(variant, key, value)
    await session.commit()


@router.post("/variants/{variant_id}/stock", status_code=201)
async def add_stock(variant_id: int, body: StockIn, session: Session) -> StockOut:
    variant = await _get(session, ProductVariant, variant_id)
    if not _uses_stock(variant):
        raise DomainError("Ключи загружаются только для товаров со склада")
    # A key pasted twice would be sold to two customers.
    existing = set(await session.scalars(select(StockItem.payload).where(StockItem.variant_id == variant_id)))
    fresh = [key for key in dict.fromkeys(body.keys) if key and key not in existing]
    session.add_all(StockItem(variant_id=variant_id, payload=key) for key in fresh)
    await session.commit()
    available = await session.scalar(
        select(func.count())
        .select_from(StockItem)
        .where(StockItem.variant_id == variant_id, StockItem.order_id.is_(None))
    )
    return StockOut(added=len(fresh), available=available or 0)


def _uses_stock(variant: ProductVariant) -> bool:
    return variant.provider == "stock" and variant.fulfillment_type is FulfillmentType.AUTO


async def _get[T: (Product, ProductVariant)](session: AsyncSession, model: type[T], object_id: int) -> T:
    instance = await session.get(model, object_id)
    if instance is None:
        raise NotFoundError("Не найдено")
    return instance
