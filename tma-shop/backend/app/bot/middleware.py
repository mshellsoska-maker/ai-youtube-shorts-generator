from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from aiogram import BaseMiddleware
from aiogram.types import CallbackQuery, Message, TelegramObject

from app.context import AppContext
from app.services.users import get_or_create_user


class CustomerMiddleware(BaseMiddleware):
    """Loads the customer for every handler and keeps banned ones out."""

    async def __call__(
        self, handler: Callable[[TelegramObject, dict[str, Any]], Awaitable[Any]], event: TelegramObject,
        data: dict[str, Any],
    ) -> Any:  # fmt: skip
        if not isinstance(event, Message | CallbackQuery) or event.from_user is None:
            return None
        ctx: AppContext = data["ctx"]
        # «/start ref_abc» is how a friend's link arrives.
        text = event.text or "" if isinstance(event, Message) else ""
        start_param = text.partition(" ")[2].strip() if text.startswith("/start ") else None
        person = event.from_user
        async with ctx.sessions() as session:
            user = await get_or_create_user(session, person.id, person.first_name, person.username, start_param)
        if user.is_banned:
            if isinstance(event, CallbackQuery):
                await event.answer("Доступ к магазину закрыт.", show_alert=True)
            return None
        return await handler(event, {**data, "user": user})
