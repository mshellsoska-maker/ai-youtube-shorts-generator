"""Prices, fees and signal search. Never touches Steam itself: Steam prices
come from the public CSGO Trader price dump."""
import time
from dataclasses import dataclass
from email.utils import parsedate_to_datetime

import requests

LIS_PRICES = "https://lis-skins.com/market_export_json/csgo.json"
STEAM_PRICES = "https://prices.csgotrader.app/latest/steam.json"
SALES = "https://api.skinport.com/v1/sales/history"

LIS_STEAM = "lis_steam"  # buy on LIS for cash, sell on Steam for wallet funds
STEAM_LIS = "steam_lis"  # buy on Steam with wallet funds, sell on LIS for cash
PLACES = {STEAM_LIS: ("в Steam", "с LIS"), LIS_STEAM: ("на LIS", "со Steam")}


@dataclass(frozen=True)
class Signal:
    route: str
    name: str
    buy: float
    sell_net: float
    count: int
    url: str = ""  # LIS-SKINS page
    sales: int = 0  # real sales in 30 days

    @property
    def profit(self):
        return self.sell_net - self.buy

    @property
    def roi(self):
        return self.profit / self.buy


def split_name(name):
    """'AK-47 | Redline (Field-Tested)' -> ('AK-47', 'Redline', 'Field-Tested')"""
    name, wear = name.removeprefix("★ "), ""
    for w in ("Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"):
        if name.endswith(f" ({w})"):
            name, wear = name.removesuffix(f" ({w})"), w
    weapon, _, finish = name.partition(" | ")
    return (weapon, finish, wear) if finish else ("", name, wear)


def steam_net(price):
    """What the seller receives when the buyer pays `price`.

    Steam adds 5% + 10% on top of the seller's amount, each at least 1 cent.
    """
    buyer = round(price * 100)
    net = int(buyer / 1.15) + 2
    while net > 0 and net + max(1, net * 5 // 100) + max(1, net * 10 // 100) > buyer:
        net -= 1
    return max(net, 0) / 100


@dataclass(frozen=True)
class Prices:
    lis: dict    # name -> LIS-SKINS item
    steam: dict  # name -> {"last_24h": ..., "last_7d": ..., "last_30d": ...}
    sales: dict  # name -> (median price, sales in 30 days): real Skinport deals
    steam_age: float = 0  # hours


def lis_net(name, prices, cfg):
    """Expected payout on LIS. Sellers may ask anything, so the asking price
    is capped by what people really paid for the skin elsewhere."""
    ask = (prices.lis.get(name) or {}).get("price")
    real = prices.sales.get(name, (None, 0))[0]
    if not ask or not real:
        return None
    return round(min(ask, real) * (1 - cfg.lis_sell_fee), 2)


def current_net(route, name, prices, cfg):
    """What selling `name` would bring now; None if there is no price."""
    if route == STEAM_LIS:
        return lis_net(name, prices, cfg)
    price = (prices.steam.get(name) or {}).get("last_24h")
    return steam_net(price) if price else None


def find_signals(prices, cfg):
    result = []
    routes = cfg.routes.split(",")
    for name, item in prices.lis.items():
        history = prices.steam.get(name) or {}
        recent = [history.get(k) for k in ("last_24h", "last_7d", "last_30d")]
        sold = prices.sales.get(name, (None, 0))[1]
        count = item.get("count") or 0
        if not all(recent) or sold < cfg.min_sales or count < cfg.min_count:
            continue
        low, high = min(recent), max(recent)
        if high / low > cfg.max_volatility:
            continue
        url = item.get("url") or ""
        if not url.startswith("https://lis-skins.com/"):
            url = ""
        # Conservative on both sides: sell at the low, buy at the high.
        # Locked skins can't be delivered yet, so buy at the unlocked price.
        for route, buy, net in (
            (STEAM_LIS, high, lis_net(name, prices, cfg)),
            (LIS_STEAM, item.get("unlocked_price"), steam_net(low)),
        ):
            if route not in routes or not buy or not net:
                continue
            sig = Signal(route, name, buy, net, count, url, sold)
            # A huge spread is nearly always bad data, not a gift.
            if cfg.min_price <= buy <= cfg.max_price and cfg.min_roi <= sig.roi <= cfg.max_roi:
                result.append(sig)
    return sorted(result, key=lambda s: s.roi, reverse=True)


def _get(url, **kwargs):
    response = requests.get(url, timeout=60, **kwargs)
    response.raise_for_status()
    return response


def load_prices():
    steam = _get(STEAM_PRICES)
    try:
        age = (time.time() - parsedate_to_datetime(steam.headers["Last-Modified"]).timestamp()) / 3600
    except (KeyError, ValueError, TypeError):
        age = 0
    sales = {}
    # Skinport answers only with brotli, hence the brotli package.
    for x in _get(SALES, params={"app_id": 730, "currency": "USD"},
                  headers={"Accept-Encoding": "br"}).json():
        week, month = x["last_7_days"], x["last_30_days"]
        if not x["version"] and month["volume"]:
            median = week["median"] if week["volume"] >= 5 else month["median"]
            sales[x["market_hash_name"]] = (median, month["volume"])
    return Prices({x["name"]: x for x in _get(LIS_PRICES).json()}, steam.json(), sales, age)


class PriceCache:
    """Keeps paging consistent and the sources unburdened."""

    def __init__(self, load=load_prices, seconds=600):
        self.load, self.seconds, self.at, self.prices = load, seconds, 0, None

    def __call__(self):
        if self.prices is None or time.time() - self.at > self.seconds:
            self.prices = None  # free the old copy before loading the new one
            self.prices, self.at = self.load(), time.time()
        return self.prices
