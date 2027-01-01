"""Client for the official Market.CSGO API: buying and listing for sale.

All prices here are in USD; an account in another currency is converted.

Handing the sold skin over happens in Steam and stays manual."""
import statistics
import time

import requests

BASE = "https://market.csgo.com/api/v2/"
UNITS = {"RUB": 100, "USD": 1000, "EUR": 1000}  # the API wants whole numbers
PAUSE = 0.5  # the site deletes keys that send more than 5 requests per second


class MarketError(Exception):
    """Market.CSGO definitely rejected the request."""


class MarketUnknown(Exception):
    """No clear answer: the action may or may not have gone through."""


class MarketClient:
    def __init__(self, api_key):
        self.key, self.last, self.rates = api_key, 0, {}
        self.http = requests.Session()

    def _call(self, method, **params):
        time.sleep(max(0, self.last + PAUSE - time.time()))
        self.last = time.time()
        # The URL holds the key, so exception texts must not be passed on.
        try:
            r = self.http.get(BASE + method, params={"key": self.key, **params}, timeout=30)
            data = r.json()
        except (requests.RequestException, ValueError) as e:
            raise MarketUnknown(type(e).__name__) from None
        if r.status_code >= 500 or not isinstance(data, dict):
            raise MarketUnknown(f"HTTP {r.status_code}")
        if not data.get("success"):
            error = data.get("error") or data.get("message") or f"HTTP {r.status_code}"
            if error == "Bad KEY":
                error = "ключ не подходит, проверь MARKET_API_KEY в Railway"
            # Code 2 of `buy` is the site's own "unknown error".
            kind = MarketUnknown if data.get("code") == 2 else MarketError
            raise kind(str(error).replace(self.key, "***")[:200])
        return data

    def rate(self, currency):
        """How much one USD costs, taken from the site's own price lists."""
        if currency == "USD":
            return 1
        at, rate = self.rates.get(currency, (0, 0))
        if time.time() - at > 3600:
            try:
                local, usd = ({x["market_hash_name"]: float(x["price"]) for x in self.http.get(
                    f"{BASE}prices/{c}.json", timeout=30).json()["items"]} for c in (currency, "USD"))
                # Cheap skins are rounded too much to be useful here.
                rate = statistics.median(local[n] / usd[n] for n in usd if usd[n] > 5 and n in local)
            except (requests.RequestException, ValueError, KeyError) as e:
                raise MarketUnknown(f"курс {currency}: {type(e).__name__}") from None
            self.rates[currency] = time.time(), rate
        return rate

    def balance(self):
        """(available, held until trades settle) in USD, and the currency."""
        data = self._call("get-money")
        currency = data["currency"]
        if currency not in UNITS:
            raise MarketError(f"неизвестная валюта {currency}")
        rate = self.rate(currency)
        return data["money"] / rate, (data.get("money_settlement") or 0) / rate, currency

    def amount(self, price):
        """USD -> (whole number for the API, currency). The currency is asked
        every time: it can be switched on the site at any moment."""
        currency = self.balance()[2]
        units = round(price * self.rate(currency) * UNITS[currency])
        if units <= 0:  # zero would take the skin off sale
            raise ValueError
        return units, currency

    def cheapest(self, name):
        """Lowest asking price, or None."""
        data = self._call("search-item-by-hash-name", hash_name=name)
        currency = data["currency"]
        found = [i["price"] for i in data["data"] if i["market_hash_name"] == name]
        return min(found) / UNITS[currency] / self.rate(currency) if found else None

    def buy(self, name, max_price, custom_id):
        """Buys the cheapest one, never above max_price."""
        self._call("buy", hash_name=name, price=self.amount(max_price)[0], custom_id=custom_id)

    def purchase(self, custom_id):
        return self._call("get-buy-info-by-custom-id", custom_id=custom_id)["data"]

    def inventory(self, name):
        """Asset ids of tradable skins that are not listed yet."""
        items = self._call("my-inventory").get("items") or []
        return [i["id"] for i in items if i["market_hash_name"] == name and i.get("tradable")]

    def update_inventory(self):
        self._call("update-inventory")

    def sell(self, asset_id, price):
        price, currency = self.amount(price)
        self._call("add-to-sale", id=asset_id, price=price, cur=currency)

    def set_price(self, item_id, price):
        price, currency = self.amount(price)
        self._call("set-price", item_id=item_id, price=price, cur=currency)

    def listed(self):
        """Status "1" is on sale, "2" is sold and waits for the trade."""
        items = self._call("items").get("items") or []
        return [{**i, "price": i["price"] / self.rate(i["currency"])} for i in items]

    def health(self):
        return self._call("test").get("status") or {}
