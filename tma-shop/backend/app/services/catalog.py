from __future__ import annotations

import logging
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import Select, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import Settings
from app.db import SessionFactory
from app.fulfillment.registry import ProviderRegistry
from app.models import Category, Product, ProductVariant, StockItem
from app.services.app_settings import get_markup
from app.services.rates import RatesService, apply_markup

logger = logging.getLogger(__name__)

SECTIONS = [
    ("esim", "eSIM", "Интернет в поездках"),
    ("subscriptions", "Подписки", "Нейросети, музыка, видео"),
    ("giftcards", "Игры и карты", "Steam, Apple, Google"),
    ("otp", "Номера для SMS", "Код за минуту"),
]


@dataclass(frozen=True, slots=True)
class SyncReport:
    section: str
    provider: str
    created: int
    updated: int
    withdrawn: int


def refresh_search_text(product: Product) -> None:
    # Lowercased in Python: SQLite's LOWER() ignores Cyrillic.
    product.search_text = f"{product.title} {product.description} {product.keywords}".lower()


class CatalogService:
    def __init__(
        self, settings: Settings, sessions: SessionFactory, providers: ProviderRegistry, rates: RatesService
    ) -> None:
        self._settings = settings
        self._sessions = sessions
        self._providers = providers
        self._rates = rates

    # --- import from suppliers ---

    async def seed_if_empty(self) -> None:
        async with self._sessions() as session:
            if await session.scalar(select(func.count()).select_from(Category)):
                return
            for index, (slug, title, subtitle) in enumerate(SECTIONS):
                session.add(Category(slug=slug, title=title, subtitle=subtitle, sort=index))
            await session.commit()
        for report in await self.sync_all():
            logger.info("catalog seeded: %s", report)

    async def sync_all(self) -> list[SyncReport]:
        return [await self.sync_section(section) for section in self._providers.sections]

    async def sync_section(self, section: str) -> SyncReport:
        """Pull a section from its configured provider.

        Titles, order, visibility and markup of existing products belong to the admin and are kept.
        SKUs the supplier no longer lists, and SKUs of the section's previous supplier, are withdrawn.
        Stock products are managed by hand and never touched.
        """
        code = self._providers.sections[section]
        items = await self._providers.get(code).get_catalog(section)
        rates = await self._rates.get()
        created = updated = 0

        async with self._sessions.begin() as session:
            category = await session.scalar(select(Category).where(Category.slug == section))
            if category is None or (not items and code != "stock"):
                # An empty answer is far more likely to be a supplier outage than an empty shop.
                logger.warning("catalog sync skipped for %s: no category or empty catalog", section)
                return SyncReport(section, code, 0, 0, 0)
            products = {p.slug: p for p in await session.scalars(select(Product))}
            known = {
                v.sku: v for v in await session.scalars(select(ProductVariant).where(ProductVariant.provider == code))
            }
            for index, item in enumerate(items):
                product = products.get(item.product_slug)
                if product is None:
                    product = Product(
                        category_id=category.id, slug=item.product_slug, title=item.product_title,
                        description=item.description, icon=item.icon, color=item.color,
                        keywords=item.keywords, sort=index,
                    )  # fmt: skip
                    refresh_search_text(product)
                    session.add(product)
                    await session.flush()
                    products[item.product_slug] = product
                variant = known.get(item.sku)
                if variant is None:
                    variant = ProductVariant(product_id=product.id, provider=code, sku=item.sku, sort=index)
                    session.add(variant)
                    created += 1
                else:
                    updated += 1
                variant.title, variant.subtitle = item.title, item.subtitle
                variant.cost = self._rates.from_usd(item.cost_usd, rates)
                variant.fulfillment_type = item.fulfillment_type
                variant.attributes, variant.input_fields = item.attributes, item.input_fields
                variant.is_available = True
            await session.flush()

            section_products = select(Product.id).where(Product.category_id == category.id)
            stale = (
                (ProductVariant.provider != code)
                if not items
                else (ProductVariant.provider != code) | ProductVariant.sku.not_in([i.sku for i in items])
            )
            result = await session.execute(
                update(ProductVariant)
                .where(
                    ProductVariant.product_id.in_(section_products),
                    ProductVariant.provider != "stock",
                    ProductVariant.is_available.is_(True),
                    stale,
                )
                .values(is_available=False)
                .execution_options(synchronize_session=False)
            )
        return SyncReport(section, code, created, updated, result.rowcount)  # type: ignore[attr-defined]

    # --- reading ---

    async def price(self, session: AsyncSession, variant: ProductVariant, product: Product) -> Decimal:
        markup = product.markup_percent
        return apply_markup(variant.cost, markup if markup is not None else await get_markup(session, self._settings))

    async def price_all(self, session: AsyncSession, products: list[Product]) -> dict[int, Decimal]:
        default = await get_markup(session, self._settings)
        return {
            v.id: apply_markup(v.cost, p.markup_percent if p.markup_percent is not None else default)
            for p in products
            for v in p.variants
        }

    @staticmethod
    def _visible_products() -> Select[tuple[Product]]:
        return (
            select(Product)
            .join(Category)
            .where(Product.is_active.is_(True), Category.is_active.is_(True))
            .options(selectinload(Product.variants), selectinload(Product.category))
            .order_by(Category.sort, Product.sort, Product.id)
        )

    async def list_products(self, session: AsyncSession, section: str | None, query: str | None) -> list[Product]:
        statement = self._visible_products()
        if section:
            statement = statement.where(Category.slug == section)
        for word in (query or "").lower().split()[:5]:
            statement = statement.where(Product.search_text.contains(word, autoescape=True))
        products = list(await session.scalars(statement))
        return [p for p in products if any(v.is_active and v.is_available for v in p.variants)]

    async def get_product(self, session: AsyncSession, slug: str) -> Product | None:
        return await session.scalar(self._visible_products().where(Product.slug == slug))

    @staticmethod
    async def out_of_stock(session: AsyncSession, variants: list[ProductVariant]) -> set[int]:
        """Ids of `stock` variants without unsold keys. Other providers do not report stock levels."""
        ids = [v.id for v in variants if v.provider == "stock" and v.fulfillment_type == "auto"]
        if not ids:
            return set()
        in_stock = await session.scalars(
            select(StockItem.variant_id).where(StockItem.variant_id.in_(ids), StockItem.order_id.is_(None)).distinct()
        )
        return set(ids) - set(in_stock)
