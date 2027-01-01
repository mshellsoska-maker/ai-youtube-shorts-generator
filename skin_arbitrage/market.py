"""Prices, fees and signal search. Never touches Steam itself: Steam prices
come from the public CSGO Trader price dump."""
import json
import re
import time
from collections import defaultdict
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from urllib.parse import quote

import requests

MARKET_PRICES = "https://market.csgo.com/api/v2/prices/USD.json"
MARKET_SALES = "https://market.csgo.com/api/v2/prices/class_instance/USD.json"
STEAM_PRICES = "https://prices.csgotrader.app/latest/steam.json"
SALES = "https://api.skinport.com/v1/sales/history"

MARKET_STEAM = "market_steam"  # buy on Market.CSGO for cash, sell on Steam for wallet funds
STEAM_MARKET = "steam_market"  # buy on Steam with wallet funds, sell on Market.CSGO for cash
PLACES = {STEAM_MARKET: ("в Steam", "с Market.CSGO"), MARKET_STEAM: ("на Market.CSGO", "со Steam")}


@dataclass(frozen=True)
class Signal:
    route: str
    name: str
    buy: float
    sell_net: float
    count: int
    sales: int = 0  # real sales on Market.CSGO in 7 days

    @property
    def profit(self):
        return self.sell_net - self.buy

    @property
    def roi(self):
        return self.profit / self.buy


    @property
    def max_qty(self):
        """More than a fifth of the weekly sales would be slow to sell."""
        return max(1, self.sales // 5)


@dataclass(frozen=True)
class Lot:
    signal: Signal
    qty: int

    @property
    def cost(self):
        return self.signal.buy * self.qty

    @property
    def income(self):
        return self.signal.sell_net * self.qty


@dataclass(frozen=True)
class Plan:
    """What to buy with all the money: first in Steam, then on Market.CSGO."""
    steam: float  # free money on each side before the start
    market: float
    out: tuple = ()
    back: tuple = ()

    @property
    def start(self):
        return self.steam + self.market

    @property
    def cash(self):
        """Money on Market.CSGO after the first step."""
        return self.market + sum(x.income for x in self.out)

    @property
    def end(self):
        return (self.steam - sum(x.cost for x in self.out) + sum(x.income for x in self.back)
                + self.cash - sum(x.cost for x in self.back))

    @property
    def profit(self):
        return self.end - self.start


def pick(signals, money, lots, worth=1):
    """The most profitable set of purchases for `money`, as a tuple of lots.

    Tries a greedy set from every starting skin. `worth` is the value of a
    dollar of income compared with a dollar left unspent."""
    best, best_gain = (), 0
    # Two thirds at most in one skin; if nothing fits, without this rule.
    for cap in (money * 2 / 3, money):
        for first in signals[:25]:
            chosen, left = [], money
            for s in [first] + [s for s in signals if s is not first]:
                qty = min(int((min(left, cap) + 1e-9) / s.buy), s.max_qty)
                if qty and s.sell_net * worth > s.buy:
                    chosen.append(Lot(s, qty))
                    left -= s.buy * qty
                    if len(chosen) == lots:
                        break
            gain = sum(x.income * worth - x.cost for x in chosen)
            if gain > best_gain:
                best, best_gain = tuple(chosen), gain
        if best:
            break
    return best


def market_url(name):
    return "https://market.csgo.com/ru/?search=" + quote(name)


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
    market: dict  # name -> (lowest asking price, number of offers) on Market.CSGO
    steam: dict  # name -> {"last_24h": ..., "last_7d": ..., "last_30d": ...}
    sales: dict  # name -> (price people really paid, sales in 7 days)
    steam_age: float = 0  # hours


def market_net(name, prices, cfg):
    """Expected payout on Market.CSGO. Sellers may ask anything, so the asking
    price is capped by what people really pay for the skin."""
    ask = prices.market.get(name, (None, 0))[0]
    real = prices.sales.get(name, (None, 0))[0]
    if not ask or not real:
        return None
    return round(min(ask, real) * (1 - cfg.market_fee), 2)


def current_net(route, name, prices, cfg):
    """What selling `name` would bring now; None if there is no price."""
    if route == STEAM_MARKET:
        return market_net(name, prices, cfg)
    price = (prices.steam.get(name) or {}).get("last_24h")
    return steam_net(price) if price else None


def find_signals(prices, cfg):
    result = []
    routes = cfg.routes.split(",")
    for name, (ask, count) in prices.market.items():
        history = prices.steam.get(name) or {}
        recent = [history.get(k) for k in ("last_24h", "last_7d", "last_30d")]
        sold = prices.sales.get(name, (None, 0))[1]
        if "Doppler" in name:  # phases share a name but cost differently
            continue
        if not all(recent) or sold < cfg.min_sales or count < cfg.min_count:
            continue
        low, high = min(recent), max(recent)
        if high / low > cfg.max_volatility:
            continue
        # Conservative on both sides: sell at the low, buy at the high.
        for route, buy, net in (
            (STEAM_MARKET, high, market_net(name, prices, cfg)),
            (MARKET_STEAM, ask, steam_net(low)),
        ):
            if route not in routes or not buy or not net:
                continue
            sig = Signal(route, name, buy, net, count, sold)
            # A huge spread is nearly always bad data, not a gift.
            if cfg.min_price <= buy <= cfg.max_price and cfg.min_roi <= sig.roi <= cfg.max_roi:
                result.append(sig)
    return sorted(result, key=lambda s: s.roi, reverse=True)


def _get(url, **kwargs):
    response = requests.get(url, timeout=60, **kwargs)
    response.raise_for_status()
    return response


SALE = re.compile(rb'"avg_price":"([\d.]+)","popularity_7d":"?(\d+)"?,'
                  rb'"market_hash_name":("(?:[^"\\]|\\.)*")')


def parse_sales(chunks):
    """name -> (average price, sales in 7 days).

    The file is ~170 MB, too much for a small server, so it is read in pieces."""
    paid, sold, tail = defaultdict(float), defaultdict(int), b""
    for chunk in chunks:
        done, brace, tail = (tail + chunk).rpartition(b"}")
        for price, count, name in SALE.findall(done):
            name, count = json.loads(name), int(count)
            paid[name] += float(price) * count
            sold[name] += count
    return {n: (paid[n] / sold[n], sold[n]) for n in sold if sold[n]}


def load_prices():
    steam = _get(STEAM_PRICES)
    try:
        age = (time.time() - parsedate_to_datetime(steam.headers["Last-Modified"]).timestamp()) / 3600
    except (KeyError, ValueError, TypeError):
        age = 0
    medians = {}
    # Skinport answers only with brotli, hence the brotli package.
    for x in _get(SALES, params={"app_id": 730, "currency": "USD"},
                  headers={"Accept-Encoding": "br"}).json():
        week, month = x["last_7_days"], x["last_30_days"]
        if not x["version"] and month["volume"]:
            medians[x["market_hash_name"]] = week["median"] if week["volume"] >= 5 else month["median"]
    with _get(MARKET_SALES, stream=True) as response:
        sold = parse_sales(response.iter_content(1 << 20))
    if not sold:
        raise requests.RequestException("no sales in the Market.CSGO file")
    # Rare patterns and stickers push the average up, so the lower of two sources counts.
    sales = {n: (min(price, medians[n]), count)
             for n, (price, count) in sold.items() if medians.get(n)}
    market = {x["market_hash_name"]: (float(x["price"]), int(x["volume"]))
              for x in _get(MARKET_PRICES).json()["items"]}
    return Prices(market, steam.json(), sales, age)


class PriceCache:
    """Keeps paging consistent and the sources unburdened."""

    def __init__(self, load=load_prices, seconds=600):
        self.load, self.seconds, self.at, self.prices = load, seconds, 0, None

    def __call__(self):
        if self.prices is None or time.time() - self.at > self.seconds:
            self.prices = None  # free the old copy before loading the new one
            self.prices, self.at = self.load(), time.time()
        return self.prices
