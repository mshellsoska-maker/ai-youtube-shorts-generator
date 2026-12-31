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
import re
from collections import defaultdict
from collections.abc import AsyncGenerator, AsyncIterator
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import httpx
import pytest
from aiogram import Bot
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.base import BaseSession
from aiogram.exceptions import TelegramBadRequest
from aiogram.methods import (
    AnswerCallbackQuery,
    CopyMessage,
    CreateInvoiceLink,
    EditMessageCaption,
    EditMessageMedia,
    EditMessageReplyMarkup,
    EditMessageText,
    GetFile,
    GetMe,
    SendMessage,
    SendPhoto,
    TelegramMethod,
)
from aiogram.types import Chat, File, InlineKeyboardButton, InputMediaPhoto, Message, MessageId, PhotoSize, User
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


class _Markup(HTMLParser):
    """Refuses what Telegram refuses: unknown or unclosed tags."""

    ALLOWED = {"b", "i", "code", "a"}

    def __init__(self, source: str) -> None:
        super().__init__(convert_charrefs=True)
        self.text = ""
        self._open: list[str] = []
        self.feed(source)
        self.close()
        assert not self._open, f"unclosed {self._open}: {source}"

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        assert tag in self.ALLOWED, f"<{tag}> is not a Telegram tag"
        self._open.append(tag)

    def handle_endtag(self, tag: str) -> None:
        assert self._open.pop() == tag

    def handle_data(self, data: str) -> None:
        self.text += data


@dataclass
class Bubble:
    """One message as the person sees it."""

    id: int
    text: str
    rows: list[list[InlineKeyboardButton]] = field(default_factory=list)
    #: `snow/home.jpg` for the shop's pictures, another file name for the rest.
    photo: str | None = None
    media: str | None = None

    @property
    def buttons(self) -> list[str]:
        return [button.text.replace("\u00a0", " ") for row in self.rows for button in row]


class FakeTelegram(BaseSession):
    """Keeps every chat the way Telegram does and refuses what Telegram would refuse."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[TelegramMethod[Any]] = []
        self.chats: dict[int, list[Bubble]] = defaultdict(list)
        self.files: dict[str, str] = {}
        self.document = b""
        self.lost: set[int] = set()  # chats that blocked the bot
        self._ids = itertools.count(1000)

    async def make_request(self, bot: Bot, method: TelegramMethod[Any], timeout: int | None = None) -> Any:
        self.calls.append(method)
        chat_id = getattr(method, "chat_id", None)
        if chat_id in self.lost and not isinstance(method, GetMe):
            raise TelegramBadRequest(method, "Forbidden: bot was blocked by the user")
        match method:
            case GetMe():
                return User(id=42, is_bot=True, first_name="Shop", username="test_shop_bot")
            case CreateInvoiceLink():
                return f"https://t.me/$invoice-{method.payload}"
            case GetFile():
                return File(file_id=method.file_id, file_unique_id="1", file_path="keys.txt")
            case SendMessage():
                return self._put(method, Bubble(0, self._text(method.text, 4096), self._rows(method)))
            case SendPhoto():
                media, name = self._photo(method, method.photo)
                bubble = Bubble(0, self._text(method.caption or "", 1024), self._rows(method), name, media)
                return self._put(method, bubble)
            case CopyMessage():
                source = self._bubble(method, int(method.from_chat_id), method.message_id)
                copy = Bubble(next(self._ids), source.text, self._rows(method), source.photo, source.media)
                self.chats[int(method.chat_id)].append(copy)
                return MessageId(message_id=copy.id)
            case EditMessageText():
                bubble = self._bubble(method, int(method.chat_id or 0), method.message_id or 0)
                if bubble.photo:
                    raise TelegramBadRequest(method, "Bad Request: there is no text in the message to edit")
                return self._change(method, bubble, self._text(method.text, 4096), bubble.photo, bubble.media)
            case EditMessageCaption():
                bubble = self._bubble(method, int(method.chat_id or 0), method.message_id or 0)
                if not bubble.photo:
                    raise TelegramBadRequest(method, "Bad Request: there is no caption in the message to edit")
                text = self._text(method.caption or "", 1024)
                return self._change(method, bubble, text, bubble.photo, bubble.media)
            case EditMessageMedia():
                bubble = self._bubble(method, int(method.chat_id or 0), method.message_id or 0)
                assert isinstance(method.media, InputMediaPhoto)
                media, name = self._photo(method, method.media.media)
                return self._change(method, bubble, self._text(method.media.caption or "", 1024), name, media)
            case EditMessageReplyMarkup():
                bubble = self._bubble(method, int(method.chat_id or 0), method.message_id or 0)
                return self._change(method, bubble, bubble.text, bubble.photo, bubble.media)
            case AnswerCallbackQuery():
                assert len(method.text or "") <= 200
        return True

    def _photo(self, method: TelegramMethod[Any], photo: Any) -> tuple[str, str]:
        if isinstance(photo, str):
            if photo not in self.files:
                raise TelegramBadRequest(method, "Bad Request: wrong file identifier/HTTP URL specified")
            return photo, self.files[photo]
        path = getattr(photo, "path", None)
        file_id = f"file-{next(self._ids)}"
        self.files[file_id] = f"{Path(path).parent.name}/{Path(path).name}" if path else str(photo.filename)
        return file_id, self.files[file_id]

    @staticmethod
    def _text(source: str, limit: int) -> str:
        text = _Markup(source).text
        assert len(text) <= limit, f"{len(text)} characters of {limit}"
        return text.replace("\u00a0", " ")

    @staticmethod
    def _rows(method: Any) -> list[list[InlineKeyboardButton]]:
        rows = getattr(method.reply_markup, "inline_keyboard", [])
        for button in (button for row in rows for button in row):
            assert 1 <= len(button.text) <= 64, button.text
            kinds = [button.callback_data, button.url, button.copy_text, button.web_app]
            assert len([kind for kind in kinds if kind is not None]) == 1, button
            assert button.callback_data is None or 1 <= len(button.callback_data.encode()) <= 64, button
            assert button.url is None or re.match(r"https://\S+$", button.url), button
            assert button.copy_text is None or 1 <= len(button.copy_text.text) <= 256, button
        return [list(row) for row in rows]

    def _bubble(self, method: TelegramMethod[Any], chat_id: int, message_id: int) -> Bubble:
        for bubble in self.chats[chat_id]:
            if bubble.id == message_id:
                return bubble
        raise TelegramBadRequest(method, "Bad Request: message to edit not found")

    def _put(self, method: SendMessage | SendPhoto, bubble: Bubble) -> Message:
        bubble.id = next(self._ids)
        self.chats[int(method.chat_id)].append(bubble)
        return self._message(int(method.chat_id), bubble)

    def _change(self, method: Any, bubble: Bubble, text: str, photo: str | None, media: str | None) -> Message:
        rows = self._rows(method)
        if (bubble.text, bubble.rows, bubble.media) == (text, rows, media):
            raise TelegramBadRequest(method, "Bad Request: message is not modified: specified new message content")
        bubble.text, bubble.rows, bubble.photo, bubble.media = text, rows, photo, media
        return self._message(int(method.chat_id), bubble)

    @staticmethod
    def _message(chat_id: int, bubble: Bubble) -> Message:
        sizes = [PhotoSize(file_id=bubble.media, file_unique_id="1", width=1, height=1)] if bubble.media else None
        chat = Chat(id=chat_id, type="private")
        return Message(message_id=bubble.id, date=utcnow(), chat=chat, photo=sizes)

    async def stream_content(self, *args: Any, **kwargs: Any) -> AsyncGenerator[bytes, None]:
        yield self.document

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

    def phone(self, user: int = ALICE) -> Phone:
        return Phone(self, user)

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


class Phone:
    """A person with the bot open: reads the chat, types and taps buttons by their names."""

    def __init__(self, shop: Shop, user: int) -> None:
        self.shop, self.user = shop, user

    @property
    def chat(self) -> list[Bubble]:
        return self.shop.tg.chats[self.user]

    @property
    def last(self) -> Bubble:
        return self.chat[-1]

    @property
    def screen(self) -> Bubble:
        """The latest message with a picture of the shop."""
        return next(b for b in reversed(self.chat) if b.photo and b.photo.startswith(("snow/", "plain/")))

    def button(self, name: str) -> tuple[Bubble, InlineKeyboardButton]:
        for bubble in reversed(self.chat):
            for button in (button for row in bubble.rows for button in row):
                if name in button.text.replace("\u00a0", " "):
                    return bubble, button
        raise AssertionError(f"no button «{name}» in {[b.buttons for b in self.chat[-3:]]}")

    async def say(self, text: str) -> Bubble:
        await self.shop.say(self.user, text)
        return self.last

    async def send(self, **content: Any) -> None:
        """Anything but text: a photo, a file."""
        bubble = Bubble(next(self.shop.tg._ids), "", photo="sent", media="sent")
        self.chat.append(bubble)
        await self.shop.update(message={**self.shop._message(self.user, **content), "message_id": bubble.id})

    async def tap(self, name: str) -> str | None:
        """Returns the pop-up, when the button answered with one."""
        bubble, button = self.button(name)
        assert button.callback_data, f"«{name}» does not call the bot"
        return await self.tap_data(bubble, button.callback_data)

    async def tap_data(self, bubble: Bubble, data: str) -> str | None:
        photo = [{"file_id": bubble.media, "file_unique_id": "1", "width": 1, "height": 1}] if bubble.media else None
        content: dict[str, Any] = {"photo": photo, "caption": bubble.text} if photo else {"text": bubble.text or "-"}
        before = len(self.shop.tg.of(AnswerCallbackQuery))
        person = {"id": self.user, "is_bot": False, "first_name": f"User{self.user}"}
        message = {**self.shop._message(self.user, **content), "message_id": bubble.id}
        await self.shop.update(
            callback_query={"id": "1", "from": person, "chat_instance": "1", "data": data, "message": message}
        )
        answers = self.shop.tg.of(AnswerCallbackQuery)[before:]
        assert len(answers) == 1, f"«{data}» was answered {len(answers)} times"
        return answers[0].text

    async def pay_stars(self) -> None:
        """Opens the invoice behind the pay button and confirms it."""
        _, button = self.button("Оплатить")
        payment_id = (button.url or "").removeprefix("https://t.me/$invoice-")
        stars = int(re.sub(r"\D", "", button.text))
        await self.shop.stars_paid(payment_id, stars, f"charge-{payment_id}", self.user)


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
        "redis_url": os.environ.get("TEST_REDIS_URL"), "markup_percent": 20, "referral_percent": 5,
        "allow_mock_sales": True, **overrides,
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
