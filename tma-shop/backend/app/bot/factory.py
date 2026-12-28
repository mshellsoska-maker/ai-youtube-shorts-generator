from __future__ import annotations

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.telegram import TelegramAPIServer
from aiogram.fsm.storage.base import BaseStorage
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.fsm.storage.redis import RedisStorage
from aiogram.types import BotCommand, MenuButtonWebApp, WebAppInfo

from app.bot.admin import build_admin_router
from app.bot.payments import build_payments_router
from app.bot.user import build_user_router
from app.config import Settings
from app.context import AppContext
from app.kv import RedisStore

WEBHOOK_PATH = "/webhooks/telegram"


def create_bot(settings: Settings) -> Bot:
    session = AiohttpSession(api=TelegramAPIServer.from_base(settings.telegram_api_base))
    return Bot(
        settings.bot_token,
        session=session,
        default=DefaultBotProperties(parse_mode="HTML", link_preview_is_disabled=True),
    )


def create_dispatcher(ctx: AppContext) -> Dispatcher:
    storage: BaseStorage = RedisStorage(ctx.kv.redis) if isinstance(ctx.kv, RedisStore) else MemoryStorage()
    dispatcher = Dispatcher(storage=storage, ctx=ctx)
    # Payments first: an admin who is typing a delivery message can still buy something.
    dispatcher.include_routers(build_payments_router(), build_admin_router(ctx.settings.admin_ids), build_user_router())
    return dispatcher


async def setup_bot(ctx: AppContext, dispatcher: Dispatcher) -> None:
    settings, bot = ctx.settings, ctx.bot
    if not ctx.bot_username:
        ctx.bot_username = (await bot.me()).username or ""
    await bot.set_my_commands(
        [
            BotCommand(command="start", description="Открыть магазин"),
            BotCommand(command="paysupport", description="Помощь с оплатой"),
            BotCommand(command="terms", description="Условия использования"),
        ]
    )
    if settings.webapp_url.startswith("https://"):
        await bot.set_chat_menu_button(
            menu_button=MenuButtonWebApp(text="Магазин", web_app=WebAppInfo(url=settings.webapp_url))
        )
    if settings.bot_mode == "webhook":
        await bot.set_webhook(
            f"{settings.public_url}{WEBHOOK_PATH}",
            secret_token=settings.telegram_webhook_secret,
            allowed_updates=dispatcher.resolve_used_update_types(),
        )
    else:
        await bot.delete_webhook()
