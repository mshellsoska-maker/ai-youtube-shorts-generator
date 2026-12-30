"""Clients for the FunPay and Playerok seller APIs.

FunPay:   spec at https://funpay.com/api/openapi
Playerok: GraphQL at https://public-api.playerok.com/v2/graphql
"""
import hashlib
import json
from dataclasses import dataclass

import requests

TIMEOUT = 20


class ApiError(Exception):
    """The platform is unreachable or refused us: back off from it entirely."""


class Rejected(ApiError):
    """One particular request was refused: other orders can still go on."""


@dataclass
class Order:
    id: str
    status: str  # paid | sent | closed | refunded | anything else = unknown
    title: str
    chat: str
    buyer: str = ""
    price: str = ""
    item_id: str = ""
    quantity: str = "1"
    bulk: bool = False  # sold by an amount of units (currency), not by pieces
    self_delivered: bool = False  # the platform has already handed over the goods
    problem: bool = False
    review: tuple | None = None  # (rating, text)


def _json(response):
    try:
        return response.json()
    except ValueError:
        return None


class FunPay:
    name = "funpay"
    ROOT = "https://funpay.com"

    def __init__(self, golden_key, user_agent="", load=None, save=None, live=False):
        self.live = live
        self.headers = {
            "FunPay-Client": "ShopBot/0.1",
            "User-Agent": user_agent or "Mozilla/5.0 (X11; Linux x86_64)",
            "Accept-Language": "ru",
        }
        # The API wants every cookie it sets sent back, so they outlive restarts.
        # `seed` drops them once the owner puts a new golden_key into .env.
        self._save = save or (lambda value: None)
        self._seed = hashlib.sha256(golden_key.encode()).hexdigest()
        stored = json.loads((load and load()) or "{}")
        self.cookies = stored["cookies"] if stored.get("seed") == self._seed else {}
        self.cookies.setdefault("golden_key", golden_key)
        self.user_id = self.csrf = None
        self.tag = ""

    def _call(self, method, path, headers=None, **kwargs):
        cookie = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        try:
            r = requests.request(
                method, self.ROOT + path, timeout=TIMEOUT, allow_redirects=False,
                headers={**self.headers, **(headers or {}), "Cookie": cookie}, **kwargs)
        except requests.RequestException as e:
            raise ApiError(f"FunPay {path}: {type(e).__name__}") from e
        fresh = {c.name: c.value for c in r.cookies if c.value}
        if any(self.cookies.get(k) != v for k, v in fresh.items()):
            self.cookies.update(fresh)
            self._save(json.dumps({"seed": self._seed, "cookies": self.cookies}))
        body = _json(r)
        if r.status_code != 200 or not isinstance(body, dict):
            message = body.get("msg") if isinstance(body, dict) else ""
            raise ApiError(f"FunPay {path}: HTTP {r.status_code} {message or ''}".strip())
        return body

    def _api(self, method, path, **kwargs):
        body = self._call(method, "/api" + path, **kwargs)
        if body.get("status") != "SUCCESS":
            raise ApiError(f"FunPay {path}: {body.get('msg') or 'не SUCCESS'}")
        return body["data"]

    def account(self):
        data = self._api("GET", "/account/get")
        if data["banned"]:
            raise ApiError(f"FunPay: аккаунт заблокирован ({data['ban']['reason']})")
        self.user_id, self.csrf = data["user_id"], data["session"]["csrf_token"]
        return data

    def describe(self):
        data = self.account()
        money = ", ".join(f"{v['amount']} {k}" for k, v in data["balances"].items())
        return f"{data['username']}, баланс: {money}"

    def _runner(self, objects, request=None):
        form = {"objects": json.dumps(objects)}
        if request:
            form |= {"request": json.dumps(request, ensure_ascii=False), "csrf_token": self.csrf}
        return self._call("POST", "/runner/", data=form,
                          headers={"X-Requested-With": "XMLHttpRequest"})

    def changed(self):
        """New `events` tag if the feed has updates, else None.

        Assign it to `self.tag` only once the whole feed has been processed.
        """
        if self.user_id is None:
            self.account()
        reply = self._runner([{"type": "events", "id": self.user_id, "tag": self.tag}])
        for obj in reply.get("objects") or []:
            if obj.get("type") == "events" and str(obj.get("id")) == str(self.user_id):
                if obj.get("data") is False:
                    self.user_id, self.tag = None, ""
                    raise ApiError("FunPay: лента событий недоступна, перепроверяю сессию")
                return obj["tag"]
        return None

    def events(self, cursor=None):
        return self._api("GET", "/events/get", params={"after": cursor} if cursor else None)

    def orders(self, ids):
        data = self._api("POST", "/orders/get", json={
            "order_uids": list(ids), "include": ["details", "users", "review"]})
        # PHP-style backends encode an empty map as [].
        return {uid: self._order(o) for uid, o in (data or {}).items()} if data else {}

    def order(self, uid):
        found = self.orders([uid]).get(uid)
        if not found:
            raise Rejected(f"FunPay: заказ {uid} не найден")
        return found

    @staticmethod
    def _order(o):
        t = o.get("type_data") or {}
        review = o.get("review")
        return Order(
            id=o["order_uid"], chat=o["chat"]["node_name"],
            # An open order is closed by a partial refund as well.
            status={"partially_refunded": "refunded"}.get(o["status"], o["status"]),
            title=", ".join(filter(None, [o["game"].get("name"), o.get("description")])),
            buyer=o["buyer"].get("name", ""), price=f"{o['amount']} {o['currency']}",
            item_id=str(t.get("offer_id") or ""), quantity=str(t.get("amount") or "1"),
            bulk="chip" in t, self_delivered=bool(t.get("auto_delivery")),
            review=(review["rating"], review["text"] or "") if review else None)

    def send(self, chat, text):
        if not self.live:
            return
        if self.csrf is None:
            self.account()
        # The spec leaves the action format out; this is what the site itself sends.
        reply = self._runner([], {"action": "chat_message", "data": {
            "node": chat, "last_message": -1, "content": text}}).get("response")
        if not isinstance(reply, dict) or reply.get("error"):
            self.csrf = None  # may be a stale token: take a fresh one next time
            detail = reply.get("error") if isinstance(reply, dict) else "нет ответа"
            raise Rejected(f"FunPay не принял сообщение: {detail}")

    def mark_sent(self, uid):
        """FunPay orders have no "sent" step: the buyer confirms them."""


class Playerok:
    name = "playerok"
    URL = "https://public-api.playerok.com/v2/graphql"
    DEAL = ("id status hasProblem quantity{quantity unitName} chat{id} item{id name price} "
            "user{id username} testimonial{id rating text}")
    STATUS = {"PAID": "paid", "SENT": "sent", "CONFIRMED": "closed",
              "ROLLED_BACK": "refunded", "FAILED": "refunded"}

    def __init__(self, api_key, live=False):
        self.live = live
        self.api_key = api_key
        self.user_id = None

    def _gql(self, op, query, **variables):
        try:
            r = requests.post(
                self.URL, timeout=TIMEOUT, allow_redirects=False,
                json={"operationName": op, "query": query, "variables": variables},
                headers={"Authorization": f"Bearer {self.api_key}", "User-Agent": "ShopBot/0.1",
                         "apollo-require-preflight": "true"})
        except requests.RequestException as e:
            raise ApiError(f"Playerok {op}: {type(e).__name__}") from e
        body = _json(r)
        body = body if isinstance(body, dict) else {}
        if body.get("errors"):  # may come with HTTP 200 as well as 4xx/5xx
            raise Rejected(f"Playerok {op}: {body['errors'][0].get('message')}")
        if r.status_code != 200 or not body.get("data"):
            raise ApiError(f"Playerok {op}: HTTP {r.status_code} {body.get('message', '')}".strip())
        return body["data"]

    def account(self):
        me = self._gql("viewer", "query viewer{viewer{id username balance{available}}}")["viewer"]
        if not me:
            raise ApiError("Playerok: ключ не принят")
        self.user_id = me["id"]
        return me

    def describe(self):
        me = self.account()
        return f"{me['username']}, доступно: {(me.get('balance') or {}).get('available')} ₽"

    def sales(self, status, pages=10):
        if self.user_id is None:
            self.account()
        query = ("query Deals($p:Pagination,$f:ItemDealFilter!){deals(pagination:$p,filter:$f)"
                 "{edges{node{%s}} pageInfo{hasNextPage endCursor}}}" % self.DEAL)
        found, page = [], {"first": 24}
        for _ in range(pages):
            data = self._gql("Deals", query, p=page, f={
                "userId": self.user_id, "direction": "OUT", "status": [status]})["deals"]
            found += [self._order(e["node"]) for e in data["edges"]]
            if not data["pageInfo"]["hasNextPage"]:
                break
            page = {"first": 24, "after": data["pageInfo"]["endCursor"]}
        return found

    def order(self, deal_id):
        deal = self._gql("Deal", "query Deal($id:UUID!){deal(id:$id){%s}}" % self.DEAL,
                         id=deal_id)["deal"]
        if not deal:
            raise Rejected(f"Playerok: сделка {deal_id} не найдена")
        return self._order(deal)

    def _order(self, d):
        item, review, bulk = d.get("item") or {}, d.get("testimonial"), d.get("quantity")
        return Order(
            id=d["id"], status=self.STATUS.get(d["status"], d["status"]),
            title=item.get("name") or "", chat=(d.get("chat") or {}).get("id") or "",
            buyer=(d.get("user") or {}).get("username") or "", price=f"{item.get('price')} ₽",
            item_id=item.get("id") or "", bulk=bool(bulk),
            quantity=str(bulk["quantity"]) if bulk else "1", problem=bool(d.get("hasProblem")),
            review=(review["rating"], review["text"] or "") if review else None)

    def send(self, chat, text):
        if self.live:
            self._gql("CreateChatMessage", "mutation CreateChatMessage($i:CreateChatMessageInput!)"
                      "{createChatMessage(input:$i){id}}", i={"chatId": chat, "text": text})

    def mark_sent(self, deal_id):
        if self.live:
            self._gql("UpdateDeal", "mutation UpdateDeal($i:UpdateItemDealInput!)"
                      "{updateDeal(input:$i){id status}}", i={"id": deal_id, "status": "SENT"})
