from __future__ import annotations

import logging

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.client.session.aiohttp import AiohttpSession
from aiogram.client.telegram import TelegramAPIServer
from aiogram.exceptions import TelegramAPIError, TelegramUnauthorizedError
from aiogram.fsm.storage.base import BaseStorage
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.fsm.storage.redis import RedisStorage
from aiogram.types import BotCommand, BotCommandScopeChat, MenuButtonCommands, MenuButtonWebApp, WebAppInfo

from app.bot.admin import build_admin_router
from app.bot.manage import build_manage_router
from app.bot.payments import build_payments_router
from app.bot.shop import build_shop_router
from app.config import Settings
from app.context import AppContext
from app.kv import RedisStore

WEBHOOK_PATH = "/webhooks/telegram"
logger = logging.getLogger(__name__)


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
    admin = build_admin_router(ctx.settings.admin_ids)
    admin.include_router(build_manage_router())  # behind the same «admins only» filter
    dispatcher.include_routers(build_payments_router(), admin, build_shop_router())
    return dispatcher


COMMANDS = [
    BotCommand(command="start", description="Магазин"),
    BotCommand(command="orders", description="Мои заказы"),
    BotCommand(command="profile", description="Баланс и друзья"),
    BotCommand(command="paysupport", description="Помощь с заказом и оплатой"),
    BotCommand(command="terms", description="Условия"),
]
# What people see before they press «Start».
DESCRIPTION = (
    "eSIM для поездок, подписки, пополнение Steam и подарочные карты, номера для SMS.\n\n"
    "Оплата прямо в Telegram, товар приходит в этот чат."
)
SHORT_DESCRIPTION = "eSIM, подписки, пополнение игр и номера для SMS. Товар приходит прямо в чат."


async def setup_bot(ctx: AppContext, dispatcher: Dispatcher) -> None:
    settings, bot = ctx.settings, ctx.bot
    try:
        me = await bot.me()
    except TelegramUnauthorizedError:
        logger.critical("Telegram не принял BOT_TOKEN. Скопируйте токен из @BotFather ещё раз, целиком.")
        raise
    ctx.bot_username = ctx.bot_username or me.username or ""
    logger.info("bot @%s is ready, admins: %s", me.username, settings.admin_ids or "none, set ADMIN_IDS")
    await _introduce(bot, settings)
    if settings.bot_mode == "webhook":
        await bot.set_webhook(
            f"{settings.public_url}{WEBHOOK_PATH}",
            secret_token=settings.telegram_webhook_secret,
            allowed_updates=dispatcher.resolve_used_update_types(),
        )
    else:
        await bot.delete_webhook()


async def _introduce(bot: Bot, settings: Settings) -> None:
    """Commands, menu button and description. Cosmetics: a refusal here must not stop the shop."""
    # The Mini App is optional: without a public https address the bot is the whole shop.
    menu = (
        MenuButtonWebApp(text="Магазин", web_app=WebAppInfo(url=settings.webapp_url))
        if settings.webapp_url.startswith("https://")
        else MenuButtonCommands()
    )
    jobs = [
        bot.set_my_commands(COMMANDS),
        bot.set_chat_menu_button(menu_button=menu),
        bot.set_my_description(DESCRIPTION),
        bot.set_my_short_description(SHORT_DESCRIPTION),
    ]
    for admin_id in settings.admin_ids:
        extra = [*COMMANDS, BotCommand(command="admin", description="Управление магазином")]
        jobs.append(bot.set_my_commands(extra, scope=BotCommandScopeChat(chat_id=admin_id)))
    for job in jobs:
        try:
            await job
        except TelegramAPIError as exc:  # e.g. an admin who has not opened the bot yet
            logger.info("the bot's profile was not updated: %s", exc)
