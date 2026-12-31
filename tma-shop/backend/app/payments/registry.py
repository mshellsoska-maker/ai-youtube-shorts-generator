from __future__ import annotations

import httpx
from aiogram import Bot

from app.config import Settings
from app.errors import DomainError
from app.payments.balance import BalanceGateway
from app.payments.base import GatewayStatus, PaymentGateway
from app.payments.crypto_pay import CryptoPayGateway
from app.payments.dry_run import DryRunGateway
from app.payments.placeholders import SbpGateway, TonConnectGateway
from app.payments.stars import StarsGateway
from app.services.rates import RatesService


class GatewayRegistry:
    def __init__(self, settings: Settings, bot: Bot, http: httpx.AsyncClient, rates: RatesService) -> None:
        self.crypto = CryptoPayGateway(settings, http, rates)
        gateways: list[PaymentGateway] = [
            StarsGateway(bot, rates),
            self.crypto,
            BalanceGateway(),
            SbpGateway(settings.enable_sbp),
            TonConnectGateway(settings.enable_ton_connect),
            DryRunGateway(),
        ]
        self._gateways = {gateway.code: gateway for gateway in gateways}

    def visible(self) -> list[PaymentGateway]:
        return [g for g in self._gateways.values() if g.status is not GatewayStatus.HIDDEN]

    def get(self, code: str) -> PaymentGateway:
        """Any known gateway, even a disabled one: old payments still have to be checked and refunded."""
        return self._gateways[code]

    def get_available(self, code: str, admin: bool = False) -> PaymentGateway:
        gateway = self._gateways.get(code)
        if gateway is not None and admin and isinstance(gateway, DryRunGateway):
            return gateway
        if gateway is None or gateway.status is not GatewayStatus.AVAILABLE:
            raise DomainError("Способ оплаты недоступен", "gateway_unavailable")
        return gateway
