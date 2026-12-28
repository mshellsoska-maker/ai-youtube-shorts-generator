from __future__ import annotations

from html import escape

from aiogram import F, Router
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import Message

from app.bot import keyboards
from app.context import AppContext
from app.services.users import get_or_create_user


async def start(message: Message, command: CommandObject, ctx: AppContext) -> None:
    if message.from_user is None:
        return
    async with ctx.sessions() as session:
        await get_or_create_user(
            session,
            message.from_user.id,
            message.from_user.first_name,
            message.from_user.username,
            command.args,
        )
    await message.answer(
        f"Привет, {escape(message.from_user.first_name)}!\n\n"
        "Здесь можно купить eSIM для поездки, оплатить зарубежную подписку, пополнить Steam "
        "или получить номер для SMS.",
        reply_markup=keyboards.open_shop(ctx.settings),
    )


# Telegram requires every bot that takes payments to answer /paysupport and /terms.
async def support(message: Message, ctx: AppContext) -> None:
    contact = ctx.settings.support_contact
    where = f"Напишите нам: {escape(contact)}" if contact else "Ответим в этом чате."
    await message.answer(
        f"Вопросы по оплате и заказам\n\n{where}\nУкажите номер заказа, он есть в разделе «Заказы».\n\n"
        "Если услугу не удалось оказать, вернём деньги: Stars вернутся в Telegram, остальное на баланс магазина."
    )


async def terms(message: Message, ctx: AppContext) -> None:
    url = ctx.settings.terms_url
    await message.answer(f"Условия использования: {escape(url)}" if url else "Условия пока не опубликованы.")


def build_user_router() -> Router:
    router = Router(name="user")
    router.message.filter(F.chat.type == "private")
    router.message.register(start, CommandStart())
    router.message.register(support, Command("paysupport", "support", "help"))
    router.message.register(terms, Command("terms"))
    return router
