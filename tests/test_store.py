"""End-to-end tests against local fake FunPay and Playerok servers."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import pytest

from store.api import FunPay, Playerok
from store.bot import Bot, load_products
from store.db import DB

DEAL = "00000000-0000-4000-8000-00000000000"


class Fake:
    """State of both marketplaces."""

    def __init__(self):
        self.orders, self.events, self.deals = {}, [], {}
        self.messages, self.cookies = [], []
        self.fail_send = None  # "reject" | "lost" (accepted, but the reply is broken)

    def sell(self, uid, **over):
        type_data = {"offer_id": 77, "amount": "1", "auto_delivery": False, "secrets": []}
        type_data |= over.pop("type_data", {})
        self.orders[uid] = {
            "order_uid": uid, "game": {"game_id": 1, "name": "Game"}, "description": "Key",
            "section": {"type_id": "lot", "local_id": 1}, "buyer": {"user_id": 2, "name": "Bob"},
            "seller": {"user_id": 1}, "currency": "RUB", "amount": "100.00", "status": "paid",
            "chat": {"node_name": "users-1-2"}, "review": None, "type_data": type_data} | over
        self.event("order.paid", uid)

    def event(self, kind, uid, role="seller"):
        self.events.append({"cursor": str(len(self.events) + 1), "type": kind,
                            "order": {"order_uid": uid, "role": role}})

    def deal(self, n, status="PAID", **over):
        self.deals[DEAL + str(n)] = {
            "id": DEAL + str(n), "status": status, "hasProblem": False, "quantity": None,
            "chat": {"id": f"chat{n}"}, "item": {"id": "it", "name": "Key", "price": 5},
            "user": {"id": "u", "username": "Eve"}, "testimonial": None} | over

    def message(self, chat, text):
        if self.fail_send == "reject":
            return False
        self.messages.append((chat, text))
        return True

    def handle(self, path, query, headers, raw):
        if path == "/gql":
            assert headers["Authorization"] == "Bearer pk"
            body = json.loads(raw)
            op, v = body["operationName"], body["variables"]
            if op == "viewer":
                return 200, {"data": {"viewer": {"id": "me", "username": "S", "balance": None}}}
            if op == "Deals":
                assert v["f"]["userId"] == "me" and v["f"]["direction"] == "OUT"
                nodes = [d for d in self.deals.values() if d["status"] in v["f"]["status"]]
                start = int(v["p"].get("after", 0))
                end = start + 1  # one deal per page, to exercise paging
                return 200, {"data": {"deals": {
                    "edges": [{"node": d} for d in nodes[start:end]],
                    "pageInfo": {"hasNextPage": end < len(nodes), "endCursor": str(end)}}}}
            if op == "Deal":
                return 200, {"data": {"deal": self.deals.get(v["id"])}}
            if op == "CreateChatMessage":
                if self.message(v["i"]["chatId"], v["i"]["text"]):
                    return (502, None) if self.fail_send == "lost" else (
                        200, {"data": {"createChatMessage": {"id": "m"}}})
                return 500, {"errors": [{"message": "no"}]}
            assert op == "UpdateDeal"
            self.deals[v["i"]["id"]]["status"] = v["i"]["status"]
            return 200, {"data": {"updateDeal": v["i"]}}

        assert headers["FunPay-Client"] and "ShopBot" not in headers["User-Agent"]
        self.cookies.append(headers["Cookie"])
        ok = lambda data: (200, {"status": "SUCCESS", "data": data})
        if path == "/api/account/get":
            return ok({"user_id": 1, "username": "S", "banned": False, "ban": None,
                       "balances": {}, "session": {"csrf_token": "csrf"}})
        if path == "/api/events/get":
            last = str(len(self.events))
            if "after" not in query:
                return ok({"events": [], "next_cursor": last, "has_more": False,
                           "cursor_expired": False})
            start = int(query["after"][0])
            page = self.events[start:start + 1]
            end = start + len(page)
            return ok({"events": page, "next_cursor": str(end), "cursor_expired": False,
                       "has_more": end < len(self.events)})
        if path == "/api/orders/get":
            uids = json.loads(raw)["order_uids"]
            return ok({u: self.orders[u] for u in uids if u in self.orders} or [])
        assert path == "/runner/" and headers["X-Requested-With"] == "XMLHttpRequest"
        form = parse_qs(raw.decode())
        reply, objects = False, []
        if "request" in form:
            assert form["csrf_token"] == ["csrf"]
            data = json.loads(form["request"][0])["data"]
            accepted = self.message(data["node"], data["content"])
            if self.fail_send == "lost":
                return 502, None
            reply = {"error": None if accepted else "no"}
        tag = f"t{len(self.events)}"
        for o in json.loads(form["objects"][0]):
            if o["tag"] != tag:
                objects.append({"type": "events", "id": "1", "tag": tag, "data": True})
        return 200, {"objects": objects, "response": reply}


@pytest.fixture
def shop(monkeypatch):
    fake = Fake()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlparse(self.path)
            raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            code, body = fake.handle(url.path, parse_qs(url.query), self.headers, raw)
            data = b"<html>" if body is None else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Set-Cookie", "PHPSESSID=s1; path=/")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_POST = do_GET

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setattr(FunPay, "ROOT", base)
    monkeypatch.setattr(Playerok, "URL", base + "/gql")
    fake.db = DB(":memory:")
    fake.notes = []
    fake.products = load_products({"product": [{
        "id": "key", "funpay_ids": [77], "playerok_names": ["Key"],
        "message": "Order {order}: {goods}"}]})
    fake.fp = FunPay("gk", live=True, load=lambda: fake.db.get("c"),
                     save=lambda v: fake.db.set("c", v))
    fake.pk = Playerok("pk", live=True)
    fake.bot = Bot(fake.db, [fake.fp, fake.pk], fake.products, fake.notes.append,
                   low_stock=0, pause=0)
    yield fake
    server.shutdown()
    server.server_close()


def tick(shop, client):
    """One pass with all per-order pauses expired; returns the platform failure count."""
    shop.db.con.execute("UPDATE orders SET next_try=0")
    shop.bot.step(client)
    return shop.bot.fails[client.name]


def state(shop, key):
    return shop.db.order(key)["state"]


def test_shared_stock_is_delivered_once_on_both_platforms(shop):
    shop.sell("OLD")
    shop.deal(0)
    assert tick(shop, shop.fp) == tick(shop, shop.pk) == 0
    assert shop.messages == []  # paid before the first launch: left to the owner
    shop.db.add_stock("key", ["A", "B", "C"])
    shop.sell("F1")
    shop.sell("F2")
    shop.deal(1)
    for _ in range(3):
        assert tick(shop, shop.fp) == tick(shop, shop.pk) == 0
    assert shop.messages == [("users-1-2", "Order F1: A"), ("users-1-2", "Order F2: B"),
                             ("chat1", f"Order {DEAL}1: C")]
    assert shop.deals[DEAL + "1"]["status"] == "SENT"
    assert shop.deals[DEAL + "0"]["status"] == "PAID"
    shop.event("order.paid", "F1")  # events can repeat
    tick(shop, shop.fp)
    assert len(shop.messages) == 3
    assert "PHPSESSID=s1" in shop.cookies[-1] and "golden_key=gk" in shop.cookies[-1]


@pytest.mark.parametrize("platform", ["fp", "pk"])
def test_lost_reply_resends_the_same_goods(shop, platform):
    client = getattr(shop, platform)
    tick(shop, client)
    shop.db.add_stock("key", ["A", "B"])
    shop.sell("F1") if platform == "fp" else shop.deal(1)
    shop.fail_send = "lost"
    assert tick(shop, client) == 1
    shop.fail_send = None
    assert tick(shop, client) == 0
    assert len(shop.messages) == 2 and len(set(shop.messages)) == 1
    assert shop.db.left("key") == 1


@pytest.mark.parametrize("platform", ["fp", "pk"])
def test_rejected_order_does_not_stop_the_platform(shop, platform):
    client = getattr(shop, platform)
    tick(shop, client)
    shop.db.add_stock("key", ["A"])
    shop.sell("F1") if platform == "fp" else shop.deal(1)
    shop.fail_send = "reject"
    for _ in range(3):
        assert tick(shop, client) == 0
    assert any("выдача не проходит" in n for n in shop.notes)
    shop.fail_send = None
    tick(shop, client)
    assert len(shop.messages) == 1


def test_out_of_stock_waits_and_orders_are_not_split(shop):
    tick(shop, shop.fp)
    shop.db.add_stock("key", ["A"])
    shop.sell("F1", type_data={"amount": "2"})
    tick(shop, shop.fp)
    tick(shop, shop.fp)
    assert shop.messages == [] and shop.db.left("key") == 1
    assert sum("не хватает" in n for n in shop.notes) == 1
    shop.db.add_stock("key", ["B"])
    tick(shop, shop.fp)
    assert shop.messages == [("users-1-2", "Order F1: A\nB")]


def test_refund_before_delivery(shop):
    tick(shop, shop.fp)
    shop.sell("F1")
    tick(shop, shop.fp)
    shop.orders["F1"]["status"] = "refunded"
    shop.event("order.refunded", "F1")
    shop.db.add_stock("key", ["A"])
    tick(shop, shop.fp)
    assert shop.messages == [] and shop.db.left("key") == 1
    assert state(shop, "funpay:F1") == "cancelled"


def test_refund_after_uncertain_send_keeps_goods_off_the_shelf(shop):
    tick(shop, shop.fp)
    shop.db.add_stock("key", ["A"])
    shop.sell("F1")
    shop.fail_send = "lost"
    tick(shop, shop.fp)
    shop.orders["F1"]["status"] = "refunded"
    tick(shop, shop.fp)
    assert shop.db.left("key") == 0


def test_cases_left_to_the_owner(shop):
    tick(shop, shop.fp), tick(shop, shop.pk)
    shop.db.add_stock("key", ["A"])
    shop.sell("OTHER", type_data={"offer_id": 5})
    shop.sell("AUTO", type_data={"auto_delivery": True})
    shop.sell("HALF", type_data={"amount": "1.5"})
    shop.event("order.paid", "BOUGHT", role="buyer")
    shop.event("order.something_new", "OTHER")
    shop.deal(1, hasProblem=True)
    shop.deal(2, quantity={"quantity": 1000, "unitName": "gold"})
    assert tick(shop, shop.fp) == tick(shop, shop.pk) == 0
    assert shop.messages == [] and shop.db.left("key") == 1
    assert [state(shop, k) for k in ("funpay:OTHER", "funpay:AUTO", "funpay:HALF")] == [
        "manual", "done", "manual"]
    assert shop.db.order("funpay:BOUGHT") is None


def test_reviews_are_reported_once(shop):
    shop.deal(5, "CONFIRMED", testimonial={"id": "t", "rating": 4, "text": "old"})
    tick(shop, shop.fp), tick(shop, shop.pk)
    shop.sell("F1", review={"rating": 5, "text": "nice", "reply": None, "hidden": False})
    shop.deal(6, "CONFIRMED", testimonial={"id": "t2", "rating": 5, "text": "new"})
    for _ in range(2):
        shop.bot.reviews_at = dict.fromkeys(shop.bot.reviews_at, 0)
        tick(shop, shop.fp), tick(shop, shop.pk)
    reviews = [n for n in shop.notes if "Отзыв" in n]
    assert len(reviews) == 2 and "nice" in reviews[0] and "new" in reviews[1]


def test_dry_run_sends_nothing_and_leaves_the_file_alone(shop, tmp_path):
    path = str(tmp_path / "shop.db")
    DB(path).add_stock("key", ["A"])
    scratch = DB(path, scratch=True)
    shop.fp.live = shop.pk.live = False
    shop.bot.db = shop.db = scratch
    tick(shop, shop.fp), tick(shop, shop.pk)
    shop.sell("F1")
    shop.deal(1)
    tick(shop, shop.fp)
    assert any("Выдано" in n for n in shop.notes)
    assert shop.messages == [] and shop.deals[DEAL + "1"]["status"] == "PAID"
    assert DB(path).left("key") == 1 and DB(path).order("funpay:F1") is None


def test_cookies_survive_restart_but_not_a_new_key(shop):
    shop.fp.account()
    stored = {"load": lambda: shop.db.get("c")}
    assert FunPay("gk", **stored).cookies["PHPSESSID"] == "s1"
    assert FunPay("new", **stored).cookies == {"golden_key": "new"}


def test_config_errors_are_caught():
    for product in ({"id": "a", "message": "no goods"}, {"id": "a", "mode": "x"}, {}):
        with pytest.raises(ValueError):
            load_products({"product": [product]})


def test_listing_image_is_sent_as_graphql_multipart(shop, monkeypatch):
    seen = {}

    def handle(path, query, headers, raw):
        seen.update(type=headers["Content-Type"], raw=raw)
        return 200, {"data": {"createItem": {"id": "new"}}}

    monkeypatch.setattr(shop, "handle", handle)
    assert shop.pk.create({"name": "Скин"}, ("a.png", b"PNG", "image/png")) == "new"
    raw = seen["raw"]
    assert seen["type"].startswith("multipart/form-data")
    assert raw.index(b'name="operations"') < raw.index(b'name="map"') < raw.index(b'filename="a.png"')
    assert b'"files": [null]' in raw and b'{"0": ["variables.files.0"]}' in raw
