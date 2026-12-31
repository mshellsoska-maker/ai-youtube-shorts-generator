"""Pictures above the shop's screens and the one function that shows a screen.

The files are drawn from the design in `frontend/src/goods`: `npm run build:pictures`.
"""

from __future__ import annotations

import logging
from datetime import datetime
from functools import cache
from pathlib import Path
from zoneinfo import ZoneInfo

from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest
from aiogram.types import FSInputFile, InlineKeyboardMarkup, InputMediaPhoto, Message

from app.bot.screens import Screen
from app.kv import KeyValueStore

logger = logging.getLogger(__name__)
FOLDER = Path(__file__).parent / "pictures"
REMEMBER = 30 * 86_400


def is_snow_season(now: datetime) -> bool:
    """It snows from 1 December to 14 January."""
    return now.month == 12 or (now.month == 1 and now.day <= 14)


@cache
def _find(names: tuple[str, ...], folder: str) -> Path:
    for name in names:
        # Slugs come from suppliers: never let one of them walk out of the folder.
        path = FOLDER / folder / f"{Path(name or 'home').name}.jpg"
        if path.is_file():
            return path
    return FOLDER / folder / "home.jpg"


class Pictures:
    def __init__(self, bot: Bot, kv: KeyValueStore, timezone: str) -> None:
        self._bot = bot
        self._kv = kv
        self._timezone = ZoneInfo(timezone)

    async def show(self, chat_id: int, screen: Screen, current: Message | None = None) -> Message | None:
        """Turn the current message into the screen, or send a new one when that is impossible."""
        folder = "snow" if is_snow_season(datetime.now(self._timezone)) else "plain"
        path = _find(screen.pictures, folder)
        markup = InlineKeyboardMarkup(inline_keyboard=screen.rows)
        # Telegram keeps an uploaded file, so every picture travels only once.
        key = f"picture:{self._bot.id}:{folder}/{path.name}:{path.stat().st_size}"
        file_id = await self._kv.get(key)
        editable = current if current is not None and current.photo else None
        while True:
            media: str | FSInputFile = file_id or FSInputFile(path)
            try:
                if editable is not None:
                    photo = InputMediaPhoto(media=media, caption=screen.text)
                    sent = await editable.edit_media(photo, reply_markup=markup)
                else:
                    sent = await self._bot.send_photo(chat_id, media, caption=screen.text, reply_markup=markup)
            except TelegramBadRequest as exc:
                if "message is not modified" in exc.message:
                    return editable
                logger.info("screen was not shown: %s", exc.message)
                if file_id:
                    file_id = None
                elif editable is not None:
                    editable = None  # too old or deleted: a new message always works
                else:
                    raise
                continue
            if not isinstance(sent, Message):
                return editable
            if sent.photo and not file_id:
                await self._kv.set(key, sent.photo[-1].file_id, REMEMBER)
            return sent
