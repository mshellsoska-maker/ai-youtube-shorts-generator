from __future__ import annotations

from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.models import AppSetting

_MARKUP = "markup_percent"


async def get_markup(session: AsyncSession, settings: Settings) -> Decimal:
    """The value set in the admin panel wins over MARKUP_PERCENT from .env."""
    row = await session.get(AppSetting, _MARKUP)
    return Decimal(row.value) if row else settings.markup_percent


async def set_markup(session: AsyncSession, value: Decimal) -> None:
    await session.merge(AppSetting(key=_MARKUP, value=str(value)))
    await session.commit()
