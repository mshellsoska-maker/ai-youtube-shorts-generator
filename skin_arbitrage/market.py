"""Prices, fees and signal search. Never touches Steam itself: Steam prices
come from the public CSGO Trader price dump."""
import re
from dataclasses import dataclass

import requests

LIS_PRICES = "https://lis-skins.com/market_export_json/csgo.json"
STEAM_PRICES = "https://prices.csgotrader.app/latest/steam.json"

LIS_STEAM = "lis_steam"  # buy on LIS for cash, sell on Steam for wallet funds
STEAM_LIS = "steam_lis"  # buy on Steam with wallet funds, sell on LIS for cash
PLACES = {STEAM_LIS: ("в Steam", "с LIS"), LIS_STEAM: ("на LIS", "со Steam")}

# Seller asks on these are often fantasy numbers nobody pays.
ILLIQUID = re.compile(r"Graffiti|Charm|Sticker|Souvenir|Patch|Music Kit")


@dataclass(frozen=True)
class Signal:
    route: str
    name: str
    buy: float
    sell_net: float
    count: int
    url: str = ""  # LIS-SKINS page

    @property
    def profit(self):
        return self.sell_net - self.buy

    @property
    def roi(self):
        return self.profit / self.buy


def split_name(name):
    """'AK-47 | Redline (Field-Tested)' -> ('AK-47', 'Redline', 'Field-Tested')"""
    rest, _, wear = name.removeprefix("★ ").partition(" (")
    weapon, _, finish = rest.partition(" | ")
    return (weapon, finish, wear.rstrip(")")) if finish else ("", weapon, wear.rstrip(")"))


def steam_net(price):
    """What the seller receives when the buyer pays `price`.

    Steam adds 5% + 10% on top of the seller's amount, each at least 1 cent.
    """
    buyer = round(price * 100)
    net = int(buyer / 1.15) + 2
    while net > 0 and net + max(1, net * 5 // 100) + max(1, net * 10 // 100) > buyer:
        net -= 1
    return max(net, 0) / 100


def find_signals(lis, steam, cfg):
    result = []
    for item in lis:
        name, price, count = item["name"], item.get("price"), item.get("count") or 0
        history = steam.get(name) or {}
        prices = [history.get(k) for k in ("last_24h", "last_7d", "last_30d")]
        if not price or not all(prices) or ILLIQUID.search(name):
            continue
        if not cfg.min_price <= price <= cfg.max_price or count < cfg.min_count:
            continue
        low, high = min(prices), max(prices)
        # Locked skins can't be delivered yet, so buy at the unlocked price.
        unlocked = item.get("unlocked_price", price)
        url = item.get("url") or ""
        if not url.startswith("https://lis-skins.com/"):
            url = ""
        if high / low > cfg.max_volatility:
            continue
        # Conservative on both sides: sell at the low, buy at the high.
        both = [
            Signal(STEAM_LIS, name, high, round(price * (1 - cfg.lis_sell_fee), 2), count,
                   url)]
        if unlocked:
            both.append(Signal(LIS_STEAM, name, unlocked, steam_net(low), count, url))
        for sig in both:
            # A huge spread is nearly always bad data, not a gift.
            if (sig.route in cfg.routes.split(",") and sig.buy <= cfg.max_price
                    and cfg.min_roi <= sig.roi <= cfg.max_roi):
                result.append(sig)
    return sorted(result, key=lambda s: s.roi, reverse=True)


def load_prices():
    def load(url):
        response = requests.get(url, timeout=60)
        response.raise_for_status()
        return response.json()

    return load(LIS_PRICES), load(STEAM_PRICES)


def scan(cfg):
    return find_signals(*load_prices(), cfg)


def current_net(route, name, lis, steam, cfg):
    """What selling `name` on this route would bring now; None if no price."""
    if route == STEAM_LIS:
        price = (lis.get(name) or {}).get("price")
        return round(price * (1 - cfg.lis_sell_fee), 2) if price else None
    price = (steam.get(name) or {}).get("last_24h")
    return steam_net(price) if price else None
