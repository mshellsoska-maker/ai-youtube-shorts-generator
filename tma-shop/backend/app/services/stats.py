from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Order, Payment, PaymentStatus


@dataclass(frozen=True, slots=True)
class MethodRevenue:
    gateway: str
    asset: str
    count: int
    amount: Decimal
    asset_amount: Decimal


@dataclass(frozen=True, slots=True)
class RevenueReport:
    since: datetime
    methods: list[MethodRevenue]
    #: Real money only: balance payments spend money that was counted (or granted) before.
    revenue: Decimal
    profit: Decimal
    orders: int


async def revenue_report(session: AsyncSession, period: str, timezone: str) -> RevenueReport:
    since = datetime.now(ZoneInfo(timezone)).replace(hour=0, minute=0, second=0, microsecond=0)
    if period == "month":
        since = since.replace(day=1)
    since = since.astimezone(UTC)
    paid = (Payment.status == PaymentStatus.PAID, Payment.paid_at >= since, Payment.gateway != "test")
    rows = await session.execute(
        select(
            Payment.gateway,
            Payment.asset,
            func.count(),
            func.sum(Payment.amount),
            func.sum(func.coalesce(Payment.asset_amount, 0)),
            func.sum(Order.cost),
        )
        .join(Order, Order.id == Payment.order_id)
        .where(*paid)
        .group_by(Payment.gateway, Payment.asset)
        .order_by(func.sum(Payment.amount).desc())
    )
    methods: list[MethodRevenue] = []
    revenue = cost = Decimal(0)
    orders = 0
    for gateway, asset, count, amount, asset_amount, method_cost in rows:
        methods.append(MethodRevenue(gateway, asset, count, Decimal(amount), Decimal(asset_amount)))
        orders += count
        cost += Decimal(method_cost)
        if gateway != "balance":
            revenue += Decimal(amount)
    return RevenueReport(since, methods, revenue, revenue - cost, orders)
