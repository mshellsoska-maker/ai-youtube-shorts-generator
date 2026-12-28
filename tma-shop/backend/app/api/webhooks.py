from __future__ import annotations

import hmac
import logging
from typing import Annotated

from aiogram import Dispatcher
from aiogram.types import Update
from fastapi import APIRouter, Header, HTTPException, Request

from app.api.deps import Ctx
from app.kv import LockBusyError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/webhooks", tags=["webhooks"])


@router.post("/telegram")
async def telegram(
    request: Request, ctx: Ctx, x_telegram_bot_api_secret_token: Annotated[str, Header()] = ""
) -> dict[str, bool]:
    secret = ctx.settings.telegram_webhook_secret
    if not secret or not hmac.compare_digest(secret.encode(), x_telegram_bot_api_secret_token.encode()):
        raise HTTPException(403)
    dispatcher: Dispatcher = request.app.state.dispatcher
    update = Update.model_validate(await request.json(), context={"bot": ctx.bot})
    try:
        await dispatcher.feed_update(ctx.bot, update)
    except Exception as exc:
        logger.exception("update %s failed", update.update_id)
        if update.message and update.message.successful_payment:
            raise HTTPException(500) from exc  # money must not be lost: let Telegram redeliver
    return {"ok": True}


@router.post("/crypto-pay")
async def crypto_pay(
    request: Request, ctx: Ctx, crypto_pay_api_signature: Annotated[str, Header()] = ""
) -> dict[str, bool]:
    body = await request.body()
    if not ctx.gateways.crypto.verify_signature(body, crypto_pay_api_signature):
        raise HTTPException(403)
    confirmation = ctx.gateways.crypto.parse_webhook(body)
    if confirmation is not None:
        try:
            await ctx.orders.confirm_payment("crypto", confirmation)
        except LockBusyError as exc:
            raise HTTPException(409, "already in progress, retry later") from exc
    return {"ok": True}
