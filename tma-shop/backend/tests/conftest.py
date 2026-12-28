"""The app runs for real (routes, webhooks, dispatcher, DB). Only the two external HTTP APIs are faked.

By default the tests use SQLite and in-memory storage. To run them against the production stack:
TEST_DATABASE_URL=postgresql+asyncpg://... TEST_REDIS_URL=redis://... uv run pytest
"""

from __future__ import annotations

import hashlib
import hmac
import itertools
import json
import os
from collections.abc import AsyncGenerator, AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from aiogram import Bot
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.base import BaseSession
from aiogram.methods import CreateInvoiceLink, GetMe, SendMessage, SendPhoto, TelegramMethod
from aiogram.types import Chat, Message, User
from redis.asyncio import Redis
from sqlalchemy import select

from app.config import Settings
from app.context import AppContext
from app.db import Base, utcnow
from app.main import create_app
from app.models import Order, ProductVariant
from app.models import User as DbUser
from app.security import build_init_data

BOT_TOKEN = "42:TEST"
CRYPTO_TOKEN = "crypto-token"
WEBHOOK_SECRET = "hook-secret"
ADMIN, ALICE, BOB = 1, 100, 200


class FakeTelegram(BaseSession):
    def __init__(self) -> None:
        super().__init__()
        self.calls: list[TelegramMethod[Any]] = []

    async def make_request(self, bot: Bot, method: TelegramMethod[Any], timeout: int | None = None) -> Any:
        self.calls.append(method)
        if isinstance(method, GetMe):
            return User(id=42, is_bot=True, first_name="Shop", username="test_shop_bot")
        if isinstance(method, CreateInvoiceLink):
            return f"https://t.me/$invoice-{method.payload}"
        if isinstance(method, SendMessage | SendPhoto):
            chat = Chat(id=int(method.chat_id), type="private")
            return Message(message_id=len(self.calls), date=utcnow(), chat=chat)
        return True

    async def stream_content(self, *args: Any, **kwargs: Any) -> AsyncGenerator[bytes, None]:
        yield b""

    async def close(self) -> None:
        return None

    def of[T](self, kind: type[T]) -> list[T]:
        return [call for call in self.calls if isinstance(call, kind)]

    def texts(self, chat_id: int) -> list[str]:
        messages = [m.text for m in self.of(SendMessage) if m.chat_id == chat_id]
        return messages + [m.caption or "" for m in self.of(SendPhoto) if m.chat_id == chat_id]


class FakeCryptoPay:
    def __init__(self) -> None:
        self.invoices: dict[int, dict[str, Any]] = {}
        self._ids = itertools.count(1000)

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != "crypto.test":
            return httpx.Response(503)
        assert request.headers["Crypto-Pay-API-Token"] == CRYPTO_TOKEN
        method = request.url.path.rsplit("/", 1)[1]
        params = json.loads(request.content) if request.content else {}
        if method == "getExchangeRates":
            table = [("USDT", "USD", 1), ("USDT", "RUB", 80), ("TON", "USD", 2.5), ("BTC", "USD", 100000)]
            result: Any = [{"is_valid": True, "source": s, "target": t, "rate": str(r)} for s, t, r in table]
        elif method == "createInvoice":
            invoice_id = next(self._ids)
            url = f"https://t.me/CryptoBot/app?startapp=invoice-{invoice_id}"
            result = {**params, "invoice_id": invoice_id, "status": "active", "mini_app_invoice_url": url}
            self.invoices[invoice_id] = result
        elif method == "getInvoices":
            result = {"items": [i for k, i in self.invoices.items() if str(k) == str(params["invoice_ids"])]}
        elif method == "deleteInvoice":
            self.invoices.pop(params["invoice_id"])
            result = True
        else:
            return httpx.Response(404, json={"ok": False, "error": "unknown"})
        return httpx.Response(200, json={"ok": True, "result": result})

    def pay(self, invoice_id: int) -> dict[str, Any]:
        invoice = self.invoices[invoice_id]
        invoice.update(status="paid", paid_asset=invoice["accepted_assets"], paid_amount="1.5")
        return invoice


class Shop:
    """A tiny driver that lets the tests read like user stories."""

    def __init__(self, ctx: AppContext, client: httpx.AsyncClient, tg: FakeTelegram, crypto: FakeCryptoPay) -> None:
        self.ctx, self.client, self.tg, self.crypto = ctx, client, tg, crypto
        self._ids = itertools.count(1)

    async def api(
        self, method: str, path: str, user: int = ALICE, start_param: str | None = None, **kwargs: Any
    ) -> httpx.Response:
        raw = build_init_data(BOT_TOKEN, user, f"User{user}", start_param=start_param)
        response = await self.client.request(method, f"/api{path}", headers={"Authorization": f"tma {raw}"}, **kwargs)
        await self.ctx.drain()
        return response

    async def ok(self, method: str, path: str, user: int = ALICE, **kwargs: Any) -> Any:
        response = await self.api(method, path, user, **kwargs)
        assert response.is_success, response.text
        return response.json() if response.content else None

    async def variant(self, sku: str) -> ProductVariant:
        async with self.ctx.sessions() as session:
            return (await session.scalars(select(ProductVariant).where(ProductVariant.sku == sku))).one()

    async def order(self, sku: str, user: int = ALICE, **data: str) -> dict[str, Any]:
        variant = await self.variant(sku)
        result: dict[str, Any] = await self.ok("POST", "/orders", user, json={"variant_id": variant.id, "input": data})
        return result

    async def pay(self, order_id: int, method: str, user: int = ALICE, asset: str | None = None) -> dict[str, Any]:
        result: dict[str, Any] = await self.ok(
            "POST", f"/orders/{order_id}/pay", user, json={"method": method, "asset": asset}
        )
        return result

    async def row(self, order_id: int) -> Order:
        async with self.ctx.sessions() as session:
            return await session.get_one(Order, order_id)

    async def user(self, user_id: int) -> DbUser:
        async with self.ctx.sessions() as session:
            return await session.get_one(DbUser, user_id)

    # --- Telegram updates ---

    async def update(self, **payload: Any) -> httpx.Response:
        response = await self.client.post(
            "/webhooks/telegram",
            json={"update_id": next(self._ids), **payload},
            headers={"X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET},
        )
        await self.ctx.drain()
        return response

    @staticmethod
    def _message(user: int, **extra: Any) -> dict[str, Any]:
        return {
            "message_id": 1, "date": 1700000000, "chat": {"id": user, "type": "private"},
            "from": {"id": user, "is_bot": False, "first_name": f"User{user}"}, **extra,
        }  # fmt: skip

    async def say(self, user: int, text: str) -> None:
        entities = [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}] if text[0] == "/" else []
        await self.update(message=self._message(user, text=text, entities=entities))

    async def press(self, user: int, data: str) -> None:
        await self.update(
            callback_query={
                "id": "1",
                "from": {"id": user, "is_bot": False, "first_name": "Admin"},
                "chat_instance": "1",
                "data": data,
                "message": self._message(user, text="card"),
            }  # fmt: skip
        )

    async def stars_paid(self, payment_id: str, stars: int, charge: str, user: int = ALICE) -> httpx.Response:
        payment = {
            "currency": "XTR", "total_amount": stars, "invoice_payload": payment_id,
            "telegram_payment_charge_id": charge, "provider_payment_charge_id": "",
        }  # fmt: skip
        return await self.update(message=self._message(user, successful_payment=payment))

    async def buy_with_stars(self, sku: str, user: int = ALICE, **data: str) -> int:
        order = await self.order(sku, user, **data)
        payment = await self.pay(order["id"], "stars", user)
        await self.stars_paid(payment["payment_id"], order["price"]["stars"], f"charge-{order['id']}", user)
        return int(order["id"])

    async def crypto_webhook(self, invoice: dict[str, Any], token: str = CRYPTO_TOKEN) -> httpx.Response:
        body = json.dumps({"update_id": 1, "update_type": "invoice_paid", "payload": invoice}).encode()
        signature = hmac.new(hashlib.sha256(token.encode()).digest(), body, hashlib.sha256).hexdigest()
        response = await self.client.post(
            "/webhooks/crypto-pay", content=body, headers={"crypto-pay-api-signature": signature}
        )
        await self.ctx.drain()
        return response


@pytest.fixture
def overrides() -> dict[str, Any]:
    return {}


@pytest.fixture
async def shop(tmp_path: Path, overrides: dict[str, Any]) -> AsyncIterator[Shop]:
    options: dict[str, Any] = {
        "bot_token": BOT_TOKEN, "bot_mode": "webhook", "telegram_webhook_secret": WEBHOOK_SECRET,
        "public_url": "https://shop.test", "webapp_url": "https://shop.test", "admin_ids": [ADMIN],
        "crypto_pay_token": CRYPTO_TOKEN, "crypto_pay_api_url": "https://crypto.test", "run_worker": False,
        "database_url": os.environ.get("TEST_DATABASE_URL", f"sqlite+aiosqlite:///{tmp_path}/test.db"),
        "redis_url": os.environ.get("TEST_REDIS_URL"), "markup_percent": 20, "referral_percent": 5, **overrides,
    }  # fmt: skip
    settings = Settings(_env_file=None, **options)
    if settings.redis_url:
        redis = Redis.from_url(settings.redis_url)
        await redis.flushdb()
        await redis.aclose()
    tg, crypto = FakeTelegram(), FakeCryptoPay()
    bot = Bot(BOT_TOKEN, session=tg, default=DefaultBotProperties(parse_mode="HTML"))
    ctx = AppContext(settings, bot, httpx.AsyncClient(transport=httpx.MockTransport(crypto.handler)))
    async with ctx.engine.begin() as connection:
        await connection.run_sync(Base.metadata.drop_all)
        await connection.run_sync(Base.metadata.create_all)
    app = create_app(settings, ctx)
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="https://shop.test") as client,
    ):
        yield Shop(ctx, client, tg, crypto)
