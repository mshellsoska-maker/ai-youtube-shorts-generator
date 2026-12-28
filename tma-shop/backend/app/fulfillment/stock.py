from __future__ import annotations

from sqlalchemy import select, update

from app.db import SessionFactory
from app.fulfillment.base import (
    CatalogItem,
    Delivery,
    FulfillmentProvider,
    ProviderOrderRequest,
    ProviderResult,
    ProviderState,
)  # fmt: skip
from app.models import StockItem


class StockProvider(FulfillmentProvider):
    """Sells keys and accounts that the admins uploaded in advance."""

    code = "stock"

    def __init__(self, sessions: SessionFactory) -> None:
        self._sessions = sessions

    async def get_catalog(self, section: str) -> list[CatalogItem]:
        return []  # stock products are created in the admin panel, not imported

    async def create_order(self, request: ProviderOrderRequest) -> ProviderResult:
        async with self._sessions.begin() as session:
            item = await session.scalar(select(StockItem).where(StockItem.order_id == request.order_id))
            while item is None:
                candidate = await session.scalar(
                    select(StockItem)
                    .where(StockItem.variant_id == request.variant_id, StockItem.order_id.is_(None))
                    .order_by(StockItem.id)
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
                if candidate is None:
                    return ProviderResult(ProviderState.FAILED, error="На складе закончились ключи")
                # SQLite has no row locks, so the claim itself must be conditional.
                claimed = await session.execute(
                    update(StockItem)
                    .where(StockItem.id == candidate.id, StockItem.order_id.is_(None))
                    .values(order_id=request.order_id)
                    .execution_options(synchronize_session=False)
                )
                if claimed.rowcount:  # type: ignore[attr-defined]
                    item = candidate
        return ProviderResult(
            ProviderState.COMPLETED,
            provider_order_id=f"stock-{item.id}",
            delivery=Delivery(fields=[("Ваш код", item.payload)]),
        )

    async def check_order_status(self, provider_order_id: str) -> ProviderResult:
        async with self._sessions() as session:
            item = await session.get(StockItem, int(provider_order_id.removeprefix("stock-")))
        if item is None:
            return ProviderResult(ProviderState.FAILED, error="Ключ не найден")
        return ProviderResult(ProviderState.COMPLETED, provider_order_id, Delivery(fields=[("Ваш код", item.payload)]))
