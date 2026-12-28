from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_HALF_UP, ROUND_UP, Decimal
from typing import Any

import httpx

from app.config import Settings
from app.kv import KeyValueStore

logger = logging.getLogger(__name__)

CENT = Decimal("0.01")
_ASSET_STEP = {"USDT": CENT, "TON": Decimal("0.0001"), "BTC": Decimal("0.00000001")}


@dataclass(frozen=True, slots=True)
class Rates:
    """USD price of one unit of each asset, plus the USD/RUB rate."""

    usd_rub: Decimal
    crypto_usd: dict[str, Decimal]
    is_live: bool

    def dump(self) -> str:
        crypto = {k: str(v) for k, v in self.crypto_usd.items()}
        return json.dumps({"usd_rub": str(self.usd_rub), "crypto_usd": crypto})

    @classmethod
    def load(cls, raw: str) -> Rates:
        data = json.loads(raw)
        return cls(Decimal(data["usd_rub"]), {k: Decimal(v) for k, v in data["crypto_usd"].items()}, True)


@dataclass(frozen=True, slots=True)
class Quote:
    amount: Decimal
    currency: str
    stars: int
    rub: Decimal
    crypto: dict[str, Decimal]


class RatesService:
    """Rates with a cache and graceful degradation: live source -> last good value -> .env fallback.

    Crypto amounts are for display only: Crypto Pay invoices are issued in fiat and Crypto Pay converts
    them itself at payment time, so a stale rate here can never cause an underpayment.
    """

    _KEY = "rates:current"
    _LAST_GOOD = "rates:last_good"

    def __init__(self, settings: Settings, kv: KeyValueStore, http: httpx.AsyncClient) -> None:
        self._settings = settings
        self._kv = kv
        self._http = http
        self._refresh_lock = asyncio.Lock()

    async def get(self) -> Rates:
        if cached := await self._kv.get(self._KEY):
            return Rates.load(cached)
        async with self._refresh_lock:
            if cached := await self._kv.get(self._KEY):
                return Rates.load(cached)
            return await self._refresh()

    async def _refresh(self) -> Rates:
        sources = [self._from_coingecko]
        if self._settings.crypto_pay_token:
            sources.insert(0, self._from_crypto_pay)
        for source in sources:
            try:
                rates = await source()
            except (httpx.HTTPError, KeyError, ValueError, ArithmeticError) as exc:
                logger.warning("rates source %s failed: %r", source.__name__, exc)
                continue
            await self._kv.set(self._KEY, rates.dump(), self._settings.rates_ttl_seconds)
            await self._kv.set(self._LAST_GOOD, rates.dump(), 7 * 86_400)
            return rates
        if last_good := await self._kv.get(self._LAST_GOOD):
            rates = Rates.load(last_good)
        else:
            rates = Rates(self._settings.fallback_usd_rub, {"USDT": Decimal(1)}, False)
        # Cache the degraded value briefly so that an outage does not slow down every request.
        await self._kv.set(self._KEY, rates.dump(), 60)
        return rates

    async def _from_crypto_pay(self) -> Rates:
        response = await self._http.get(
            f"{self._settings.crypto_pay_api_url}/api/getExchangeRates",
            headers={"Crypto-Pay-API-Token": self._settings.crypto_pay_token or ""},
        )
        response.raise_for_status()
        table = {
            (item["source"], item["target"]): Decimal(str(item["rate"]))
            for item in response.json()["result"]
            if item.get("is_valid")
        }
        crypto = {asset: table[asset, "USD"] for asset in _ASSET_STEP}
        return self._checked(table["USDT", "RUB"] / table["USDT", "USD"], crypto)

    async def _from_coingecko(self) -> Rates:
        response = await self._http.get(
            "https://api.coingecko.com/api/v3/simple/price",
            params={"ids": "tether,the-open-network,bitcoin", "vs_currencies": "usd,rub"},
        )
        response.raise_for_status()
        data: dict[str, Any] = response.json()
        usd = {name: Decimal(str(data[name]["usd"])) for name in ("tether", "the-open-network", "bitcoin")}
        rub = Decimal(str(data["tether"]["rub"]))
        crypto = {"USDT": usd["tether"], "TON": usd["the-open-network"], "BTC": usd["bitcoin"]}
        return self._checked(rub / usd["tether"], crypto)

    @staticmethod
    def _checked(usd_rub: Decimal, crypto: dict[str, Decimal]) -> Rates:
        if usd_rub <= 0 or any(value <= 0 for value in crypto.values()):
            raise ValueError("non-positive rate")
        return Rates(usd_rub, crypto, True)

    def to_usd(self, amount: Decimal, rates: Rates) -> Decimal:
        return amount if self._settings.base_currency == "USD" else amount / rates.usd_rub

    def from_usd(self, amount_usd: Decimal, rates: Rates) -> Decimal:
        value = amount_usd if self._settings.base_currency == "USD" else amount_usd * rates.usd_rub
        return value.quantize(Decimal("0.0001"), ROUND_HALF_UP)

    def quote(self, amount: Decimal, rates: Rates) -> Quote:
        usd = self.to_usd(amount, rates)
        stars = int((usd / self._settings.star_usd_rate).to_integral_value(ROUND_CEILING))
        rub = amount if self._settings.base_currency == "RUB" else usd * rates.usd_rub
        return Quote(
            amount=amount,
            currency=self._settings.base_currency,
            stars=max(stars, 1),
            rub=rub.quantize(CENT, ROUND_HALF_UP),
            crypto={a: (usd / r).quantize(_ASSET_STEP[a], ROUND_UP) for a, r in rates.crypto_usd.items()},
        )


def apply_markup(cost: Decimal, markup_percent: Decimal) -> Decimal:
    return (cost * (100 + markup_percent) / 100).quantize(CENT, ROUND_UP)
