from __future__ import annotations

from app.config import Settings
from app.db import SessionFactory
from app.fulfillment.base import FulfillmentProvider
from app.fulfillment.mock import MockProvider
from app.fulfillment.stock import StockProvider


class ProviderRegistry:
    """Register a real adapter here, then point a section at it in .env (PROVIDER_ESIM=airalo)."""

    def __init__(self, settings: Settings, sessions: SessionFactory) -> None:
        providers: list[FulfillmentProvider] = [
            MockProvider(settings.mock_manual_autocomplete_seconds),
            StockProvider(sessions),
        ]
        self._providers = {provider.code: provider for provider in providers}
        self.sections = settings.section_providers
        unknown = set(self.sections.values()) - self._providers.keys()
        if unknown:
            raise ValueError(f"unknown fulfillment providers in PROVIDER_*: {', '.join(sorted(unknown))}")

    def get(self, code: str) -> FulfillmentProvider:
        return self._providers[code]

    @property
    def codes(self) -> list[str]:
        return list(self._providers)
