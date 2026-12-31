from __future__ import annotations

from decimal import Decimal
from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore", env_ignore_empty=True)

    # --- Telegram ---
    bot_token: str
    bot_username: str | None = None
    bot_mode: Literal["polling", "webhook", "off"] = "polling"
    telegram_webhook_secret: str | None = None
    telegram_api_base: str = "https://api.telegram.org"
    admin_ids: Annotated[list[int], NoDecode] = Field(default_factory=list)
    admin_chat_id: int | None = None
    support_contact: str = ""
    terms_url: str = ""

    # --- URLs ---
    public_url: str = "http://localhost:8000"
    webapp_url: str = "http://localhost:5173"
    mini_app_short_name: str | None = None
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # --- Storage ---
    database_url: str = "sqlite+aiosqlite:///./shop.db"
    redis_url: str | None = None

    # --- Security ---
    init_data_ttl_seconds: int = 86_400

    # --- Pricing ---
    base_currency: Literal["USD", "RUB"] = "USD"
    markup_percent: Decimal = Field(default=Decimal("20"), ge=0)
    star_usd_rate: Decimal = Field(default=Decimal("0.013"), gt=0)
    fallback_usd_rub: Decimal = Field(default=Decimal("90"), gt=0)
    rates_ttl_seconds: int = 600

    # --- Payments ---
    crypto_pay_token: str | None = None
    crypto_pay_api_url: str = "https://pay.crypt.bot"
    crypto_pay_assets: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["USDT", "TON", "BTC"])
    enable_ton_connect: bool = False
    enable_sbp: bool = False
    order_ttl_minutes: int = Field(default=30, ge=5)

    # --- Referral ---
    referral_percent: Decimal = Field(default=Decimal("5"), ge=0, le=100)

    # --- Fulfillment: which provider feeds each catalog section ---
    provider_esim: str = "mock"
    provider_subscriptions: str = "mock"
    provider_giftcards: str = "mock"
    provider_otp: str = "mock"
    mock_manual_autocomplete_seconds: int = Field(default=0, ge=0)
    # MockProvider issues fake codes, so customers cannot buy them. Admins can, to try the shop out.
    allow_mock_sales: bool = False

    # --- Misc ---
    seed_on_start: bool = True
    run_worker: bool = True
    enable_docs: bool = False
    report_timezone: str = "Europe/Moscow"
    log_level: str = "INFO"

    @field_validator("admin_ids", mode="before")
    @classmethod
    def _split_ids(cls, value: object) -> object:
        if isinstance(value, str):
            return [int(part) for part in value.replace(";", ",").split(",") if part.strip()]
        return value

    @field_validator("bot_token", "crypto_pay_token", "support_contact")
    @classmethod
    def _strip_spaces(cls, value: str | None) -> str | None:
        return value.strip() if value else value  # pasted from a phone with a space or a line break

    @field_validator("cors_origins", "crypto_pay_assets", mode="before")
    @classmethod
    def _split_list(cls, value: object) -> object:
        if isinstance(value, str):
            return [part.strip() for part in value.split(",") if part.strip()]
        return value

    @field_validator("public_url", "webapp_url", "crypto_pay_api_url", "telegram_api_base")
    @classmethod
    def _strip_slash(cls, value: str) -> str:
        return value.rstrip("/")

    @model_validator(mode="after")
    def _check_webhook(self) -> Settings:
        if self.bot_mode == "webhook" and not self.telegram_webhook_secret:
            raise ValueError("TELEGRAM_WEBHOOK_SECRET is required when BOT_MODE=webhook")
        return self

    @property
    def section_providers(self) -> dict[str, str]:
        return {
            "esim": self.provider_esim,
            "subscriptions": self.provider_subscriptions,
            "giftcards": self.provider_giftcards,
            "otp": self.provider_otp,
        }


@lru_cache
def get_settings() -> Settings:
    return Settings()
