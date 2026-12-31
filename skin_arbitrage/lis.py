"""Client for the official LIS-SKINS API (purchases only; it cannot sell)."""
import requests

BASE = "https://api.lis-skins.com/v1"


class LisError(Exception):
    """LIS-SKINS definitely rejected the request."""


class LisUnknown(Exception):
    """No clear answer: a purchase may or may not have gone through."""


class LisClient:
    def __init__(self, api_key, partner="", token=""):
        self.partner, self.token = partner, token
        self.http = requests.Session()
        self.http.headers.update(
            {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
        )

    def _call(self, method, path, **kwargs):
        try:
            r = self.http.request(method, BASE + path, timeout=30, **kwargs)
        except requests.RequestException as e:
            raise LisUnknown(type(e).__name__) from None
        if r.status_code >= 500:
            raise LisUnknown(f"HTTP {r.status_code}")
        if not r.ok:
            raise LisError(f"HTTP {r.status_code}: {r.text[:200]}")
        try:
            return r.json()["data"]
        except (ValueError, KeyError):
            raise LisUnknown("unexpected response") from None

    def balance(self):
        return self._call("GET", "/user/balance")["balance"]

    def cheapest(self, name):
        items = self._call("GET", "/market/search", params={
            "game": "csgo", "names[]": name, "only_unlocked": 1,
            "sort_by": "lowest_price",
        })
        items = [i for i in items if i["name"] == name]
        return min(items, key=lambda i: i["price"]) if items else None

    def buy(self, item_id, max_price, custom_id):
        return self._call("POST", "/market/buy", json={
            "ids": [item_id], "partner": self.partner, "token": self.token,
            "max_price": max_price, "custom_id": custom_id,
        })

    def purchase(self, custom_id):
        found = self._call("GET", "/market/info", params={"custom_ids[]": custom_id})
        return next((p for p in found if p["custom_id"] == custom_id), None)
