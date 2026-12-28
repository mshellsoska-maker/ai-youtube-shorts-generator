from __future__ import annotations

import asyncio
import logging

from app.context import AppContext

logger = logging.getLogger(__name__)
TICK_SECONDS = 2


async def run_worker(ctx: AppContext) -> None:
    """Polls suppliers and invoices, expires orders. Several copies may run in parallel safely."""
    while True:
        try:
            await ctx.orders.run_due_jobs()
        except Exception:
            logger.exception("worker tick failed")
        await asyncio.sleep(TICK_SECONDS)
