from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.api import admin, shop, webhooks
from app.bot.factory import create_bot, create_dispatcher, setup_bot
from app.config import Settings, get_settings
from app.context import AppContext
from app.errors import DomainError
from app.worker import run_worker

logger = logging.getLogger(__name__)


def _log_crash(job: asyncio.Task[None]) -> None:
    if not job.cancelled() and (error := job.exception()):
        logger.critical("%s stopped", job.get_name(), exc_info=error)


def create_app(settings: Settings | None = None, ctx: AppContext | None = None) -> FastAPI:
    config = settings or get_settings()
    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # httpx logs full URLs at INFO; with the Bot API those contain the token.
    logging.getLogger("httpx").setLevel(logging.WARNING)

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        context = ctx or AppContext(config, create_bot(config))
        dispatcher = create_dispatcher(context)
        app.state.ctx, app.state.dispatcher = context, dispatcher
        jobs: list[asyncio.Task[None]] = []
        try:
            if config.seed_on_start:
                await context.catalog.seed_if_empty()
            if config.bot_mode != "off":
                await setup_bot(context, dispatcher)
            if config.bot_mode == "polling":
                polling = dispatcher.start_polling(context.bot, handle_signals=False, close_bot_session=False)
                jobs.append(asyncio.create_task(polling, name="bot polling"))
            if config.run_worker:
                jobs.append(asyncio.create_task(run_worker(context), name="worker"))
            for job in jobs:
                job.add_done_callback(_log_crash)
            yield
        finally:
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            await context.close()

    app = FastAPI(
        title="TMA Shop API",
        lifespan=lifespan,
        docs_url="/docs" if config.enable_docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if config.enable_docs else None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[config.webapp_url, *config.cors_origins],
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.exception_handler(DomainError)
    async def domain_error(_: Request, exc: DomainError) -> JSONResponse:
        return JSONResponse({"detail": exc.message, "code": exc.code}, status_code=exc.status_code)

    @app.get("/health", tags=["system"])
    async def health() -> dict[str, str]:
        async with app.state.ctx.sessions() as session:
            await session.execute(text("SELECT 1"))
        return {"status": "ok"}

    app.include_router(shop.router)
    app.include_router(admin.router)
    app.include_router(webhooks.router)
    return app
