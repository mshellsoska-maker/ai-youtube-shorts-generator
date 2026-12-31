"""Composition root: builds every service once and shares it between FastAPI and the bot."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Coroutine
from typing import Any

import httpx
from aiogram import Bot
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncEngine

from app.bot.pictures import Pictures
from app.config import Settings
from app.db import create_engine, create_session_factory
from app.fulfillment.registry import ProviderRegistry
from app.kv import KeyValueStore, MemoryStore, RedisStore
from app.payments.registry import GatewayRegistry
from app.services.catalog import CatalogService
from app.services.notifier import Notifier
from app.services.orders import OrderService
from app.services.rates import RatesService

logger = logging.getLogger(__name__)


class AppContext:
    def __init__(self, settings: Settings, bot: Bot, http: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self.bot = bot
        self.bot_username = settings.bot_username or ""
        self.engine: AsyncEngine = create_engine(settings.database_url)
        self.sessions = create_session_factory(self.engine)
        self.kv: KeyValueStore = RedisStore(Redis.from_url(settings.redis_url)) if settings.redis_url else MemoryStore()
        self.http = http or httpx.AsyncClient(timeout=10)
        self.rates = RatesService(settings, self.kv, self.http)
        self.gateways = GatewayRegistry(settings, bot, self.http, self.rates)
        self.providers = ProviderRegistry(settings, self.sessions)
        self.notifier = Notifier(settings, bot)
        self.pictures = Pictures(bot, self.kv, settings.report_timezone)
        self.catalog = CatalogService(settings, self.sessions, self.providers, self.rates)
        self.orders = OrderService(
            settings,
            self.sessions,
            self.kv,
            self.gateways,
            self.providers,
            self.catalog,
            self.notifier,
            self.spawn,
        )
        self._tasks: set[asyncio.Task[None]] = set()

    def spawn(self, job: Coroutine[Any, Any, None]) -> None:
        """Run after the current request. If the process dies meanwhile, the worker picks the order up."""
        task = asyncio.create_task(job)
        self._tasks.add(task)
        task.add_done_callback(self._on_done)

    def _on_done(self, task: asyncio.Task[None]) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and (error := task.exception()):
            logger.error("background task failed", exc_info=error)

    async def drain(self) -> None:
        while self._tasks:
            await asyncio.wait(set(self._tasks))

    async def close(self) -> None:
        await self.drain()
        await self.http.aclose()
        await self.kv.close()
        await self.bot.session.close()
        await self.engine.dispose()
