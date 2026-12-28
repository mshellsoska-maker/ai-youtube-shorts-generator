from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.context import AppContext
from app.models import User
from app.security import InitDataError, validate_init_data
from app.services.users import get_or_create_user


def get_ctx(request: Request) -> AppContext:
    ctx: AppContext = request.app.state.ctx
    return ctx


Ctx = Annotated[AppContext, Depends(get_ctx)]


async def get_session(ctx: Ctx) -> AsyncIterator[AsyncSession]:
    async with ctx.sessions() as session:
        yield session


Session = Annotated[AsyncSession, Depends(get_session)]


async def get_current_user(ctx: Ctx, session: Session, authorization: Annotated[str, Header()] = "") -> User:
    """Every API call carries `Authorization: tma <initData>`; the signature is checked each time."""
    scheme, _, raw = authorization.partition(" ")
    if scheme.lower() != "tma" or not raw:
        raise HTTPException(401, "Откройте магазин через Telegram")
    try:
        data = validate_init_data(raw, ctx.settings.bot_token, ctx.settings.init_data_ttl_seconds)
    except InitDataError as exc:
        raise HTTPException(401, "Сессия устарела, откройте магазин заново") from exc
    user = await get_or_create_user(session, data.user.id, data.user.first_name, data.user.username, data.start_param)
    if user.is_banned:
        raise HTTPException(403, "Доступ ограничен. Напишите в поддержку.")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


async def get_admin(ctx: Ctx, user: CurrentUser) -> User:
    if user.id not in ctx.settings.admin_ids:
        raise HTTPException(403, "Только для администраторов")
    return user


Admin = Annotated[User, Depends(get_admin)]
