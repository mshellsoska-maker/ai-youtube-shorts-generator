"""What the owner does with goods by hand. Shared by the admin API and the bot."""

from __future__ import annotations

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, DomainError, NotFoundError
from app.models import Category, FulfillmentType, Product, ProductVariant, StockItem
from app.schemas import ProductCreateIn, VariantCreateIn
from app.services.catalog import refresh_search_text


def sells_keys(variant: ProductVariant) -> bool:
    return variant.provider == "stock" and variant.fulfillment_type is FulfillmentType.AUTO


async def create_product(session: AsyncSession, data: ProductCreateIn) -> Product:
    category = await session.scalar(select(Category).where(Category.slug == data.category))
    if category is None:
        raise NotFoundError("Категория не найдена")
    if await session.scalar(select(Product.id).where(Product.slug == data.slug)):
        raise ConflictError("Товар с таким адресом уже есть")
    product = Product(category_id=category.id, **data.model_dump(exclude={"category"}))
    refresh_search_text(product)
    session.add(product)
    await session.commit()
    return product


async def create_variant(session: AsyncSession, product_id: int, data: VariantCreateIn) -> ProductVariant:
    if await session.get(Product, product_id) is None:
        raise NotFoundError("Не найдено")
    variant = ProductVariant(
        product_id=product_id, provider="stock", sku=f"custom:{uuid.uuid4().hex}", attributes={}, **data.model_dump()
    )
    session.add(variant)
    await session.commit()
    return variant


async def add_keys(session: AsyncSession, variant: ProductVariant, keys: list[str]) -> tuple[int, int]:
    """Returns how many keys were new and how many are on sale now."""
    if not sells_keys(variant):
        raise DomainError("Ключи загружаются только для товаров со склада")
    # A key pasted twice would be sold to two customers.
    existing = set(await session.scalars(select(StockItem.payload).where(StockItem.variant_id == variant.id)))
    fresh = [key for key in dict.fromkeys(keys) if key and key not in existing]
    session.add_all(StockItem(variant_id=variant.id, payload=key) for key in fresh)
    await session.commit()
    return len(fresh), (await stock_levels(session, [variant.id])).get(variant.id, 0)


async def stock_levels(session: AsyncSession, variant_ids: list[int] | None = None) -> dict[int, int]:
    """Unsold keys by variant. Variants without keys are absent."""
    statement = (
        select(StockItem.variant_id, func.count()).where(StockItem.order_id.is_(None)).group_by(StockItem.variant_id)
    )
    if variant_ids is not None:
        statement = statement.where(StockItem.variant_id.in_(variant_ids))
    return {variant_id: count for variant_id, count in await session.execute(statement)}
