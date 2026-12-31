"""Skins from sale to delivery, with in-memory stand-ins for both platforms."""
import time

import pytest

from store.api import ApiError, Order, Rejected
from store.bot import Bot
from store.db import DB
from store.skins import Lis, Skins, load_skins

AK = "AK-47 | Redline (Field-Tested)"
M4 = "M4A4 | Evil Daimyo (Field-Tested)"
LINK = "https://steamcommunity.com/tradeoffer/new/?partner=123&token=AbC-_123"


class FakeLis:
    live = True
    api_key = "k"

    def __init__(self):
        self.money, self.table = 100.0, {AK: (10.0, 50), M4: (5.0, 90)}
        self.purchases, self.buys, self.fail = {}, [], None

    def balance(self):
        return self.money

    def prices(self):
        return self.table

    def cheapest(self, name, limit):
        cost = self.table[name][0]
        return (1, cost) if cost <= limit else None

    def find(self, custom_id):
        return self.purchases.get(custom_id)

    def buy(self, lot, limit, link, custom_id):
        if self.fail == "refused":
            raise Rejected("LIS-SKINS buy: skins_unavailable")
        if self.fail == "link":
            raise Rejected("LIS-SKINS buy: invalid_trade_url")
        if self.fail == "down":
            raise ApiError("LIS-SKINS buy: ConnectTimeout")
        assert custom_id not in self.purchases
        self.buys.append((lot, limit, link, custom_id))
        skin = self.purchases[custom_id] = {"name": AK, "price": 10.0, "status": "processing"}
        if self.fail == "lost":
            raise ApiError("LIS-SKINS buy: ReadTimeout")
        return skin


class FakePlayerok:
    name = "playerok"
    live = True

    def __init__(self):
        self.deals, self.items, self.sent, self.chat = {}, {}, [], []
        self.data, self.published = "{}", []

    def sales(self, status, pages=10):
        want = {"PAID": "paid", "CONFIRMED": "closed", "ROLLED_BACK": "refunded"}[status]
        return [d for d in self.deals.values() if d.status == want]

    def order(self, id):
        return self.deals[id]

    def send(self, chat, text):
        self.sent.append(text)

    def mark_sent(self, id):
        self.deals[id].status = "sent"

    def buyer_data(self, id):
        return self.data

    def messages(self, chat):
        return sorted(self.chat)

    def category(self, game, name):
        return {"id": "c"}, [{"id": "t", "name": "Обмен"}], [
            {"id": "f", "label": "x", "type": "OBTAINING_DATA", "required": True}]

    def item(self, id):
        return self.items.get(id)

    def create(self, fields, image):
        id = f"i{len(self.items)}"
        self.items[id] = {"status": "DRAFT", **fields}
        return id

    def publish(self, id, price):
        self.items[id]["status"] = "APPROVED"

    def reprice(self, id, price):
        self.items[id]["price"] = price

    def remove(self, id):
        self.items[id]["status"] = "REMOVED"


@pytest.fixture
def shop(tmp_path):
    (tmp_path / "a.png").write_bytes(b"x")

    class Shop:
        lis, pk, notes, db = FakeLis(), FakePlayerok(), [], DB(":memory:")
        rules = load_skins({"skins": {"usd_rub": 100, "commission": 0.2, "names": [AK],
                                      "image": str(tmp_path / "a.png")}})
        skins = Skins(db, lis, rules, notes.append)
        bot = Bot(db, [pk], [], notes.append, pause=0, skins=skins)

        def tick(self, sync=False):
            self.db.con.execute("UPDATE orders SET next_try=0")
            if sync:
                self.skins.next_sync = 0
            self.bot.step(self.pk)
            assert self.bot.fails["playerok"] == 0

        def sell(self, id="d1", **over):
            values = {"status": "paid", "title": "t", "chat": "c", "buyer": "Bob", "amount": 1375,
                      "price": "1375 ₽", "item_id": "i0"} | over
            self.pk.deals[id] = Order(id=id, **values)

        def said(self, text):
            return sum(text in n for n in self.notes)

        def buys(self):
            return [b["state"] for b in self.db.con.execute("SELECT state FROM buys ORDER BY created")]

    s = Shop()
    s.tick()
    return s


def test_listing_follows_the_supplier(shop):
    item = shop.pk.items["i0"]
    assert item["price"] == 1375 and item["status"] == "APPROVED"  # (1000 + 100) / 0.8
    shop.lis.table[AK] = (12.0, 50)
    shop.tick(sync=True)
    # a published price can't be raised, so the listing is replaced
    assert item["status"] == "REMOVED" and shop.pk.items["i1"]["price"] == 1650
    shop.lis.table[AK] = (10.0, 50)
    shop.tick(sync=True)
    assert shop.pk.items["i1"]["price"] == 1375 and len(shop.pk.items) == 2
    shop.pk.items["i1"]["status"] = "SOLD"
    shop.tick(sync=True)
    assert shop.pk.items["i2"]["status"] == "APPROVED"
    shop.lis.money = 1  # can't be bought any more
    shop.tick(sync=True)
    assert shop.pk.items["i2"]["status"] == "REMOVED"
    shop.lis.money = 100
    shop.tick(sync=True)
    shop.pk.items["i3"]["status"] = "DECLINED"
    shop.tick(sync=True), shop.tick(sync=True)
    assert len(shop.pk.items) == 4 and shop.said("отклонил") == 1


def test_auto_keeps_what_is_already_on_sale(shop):
    shop.rules |= {"names": [], "auto": 1}
    assert list(shop.skins.plan()) == [AK]  # M4 has more copies, but AK is listed
    shop.db.con.execute("UPDATE listings SET state='gone'")
    assert list(shop.skins.plan()) == [M4]


def test_sale_to_delivery(shop):
    shop.pk.data = '{"obtainingFields": [{"value": "%s"}]}' % LINK
    shop.sell()
    shop.tick()
    # 1375 less 20% is 1100 roubles: never pay more than $11
    assert shop.lis.buys == [(1, 11.0, ("123", "AbC-_123"), "d1-1")]
    skin = shop.lis.purchases["d1-1"]
    skin["status"] = "wait_accept"
    shop.tick(), shop.tick()
    assert len(shop.pk.sent) == 1 and shop.pk.deals["d1"].status == "paid"
    skin["status"] = "accepted"
    shop.tick(), shop.tick()
    assert shop.pk.deals["d1"].status == "sent" and shop.db.order("playerok:d1")["state"] == "done"
    assert len(shop.lis.buys) == 1 and shop.said("прибыль 100 ₽") == 1
    shop.pk.deals["d1"].status = "refunded"
    shop.tick(sync=True), shop.tick(sync=True)
    assert shop.said("вернул деньги") == 1


def test_link_is_asked_for_in_the_chat(shop):
    shop.sell()
    shop.tick(), shop.tick()
    assert len(shop.pk.sent) == 1 and not shop.lis.buys
    shop.pk.chat.append(("2026-01-01T00:00:00Z", f"вот {LINK} спасибо"))
    shop.tick()
    assert len(shop.lis.buys) == 1


@pytest.mark.parametrize("fail,bought", [("lost", 1), ("down", 0)])
def test_unclear_purchase_is_never_repeated(shop, fail, bought):
    shop.pk.data = LINK
    shop.sell()
    shop.lis.fail = fail
    shop.tick()
    shop.lis.fail = None
    shop.tick()
    assert len(shop.lis.buys) == bought and len(shop.buys()) == 1
    shop.db.con.execute("UPDATE buys SET created=created-200")
    shop.tick(), shop.tick()
    assert len(shop.lis.buys) == 1 and shop.buys() == ["bought"]


def test_refused_purchase_is_retried(shop):
    shop.pk.data = LINK
    shop.sell()
    shop.lis.fail = "refused"
    shop.tick(), shop.tick()
    assert shop.buys() == [] and shop.said("skins_unavailable") == 1 and not shop.pk.sent
    shop.lis.fail = "link"
    shop.tick()
    shop.lis.fail = None
    shop.tick()
    assert len(shop.pk.sent) == 1 and not shop.lis.buys  # waits for another link
    shop.pk.chat.append(("2026-01-01T00:00:00Z", LINK))
    shop.tick()
    assert len(shop.lis.buys) == 1


def test_missed_trade_is_repeated_once(shop):
    shop.pk.chat.append(("2026-01-01T00:00:00Z", LINK))
    shop.sell()
    for n in (1, 2):
        shop.tick()
        assert len(shop.lis.buys) == n
        shop.lis.purchases[f"d1-{n}"] |= {"status": "return", "return_reason": "trade_timeout",
                                          "steam_trade_offer_finished_at": "x"}
        shop.tick(), shop.tick()
        assert len(shop.lis.buys) == n  # the old link doesn't count
        shop.pk.chat.append((f"2026-01-01T00:0{n}:00Z", LINK))
    shop.tick()
    assert len(shop.lis.buys) == 2 and shop.db.order("playerok:d1")["state"] == "manual"


@pytest.mark.parametrize("change,note", [
    (lambda s: s.lis.table.update({AK: (11.5, 9)}), "нет этого скина"),
    (lambda s: setattr(s.lis, "money", 3), "Пополните"),
    (lambda s: s.rules.update(daily_limit_usd=9), "Дневной лимит"),
    (lambda s: setattr(s.pk.deals["d1"], "problem", True), "спор"),
    (lambda s: setattr(s.pk.deals["d1"], "fee", 500), "нет этого скина"),
])
def test_does_not_buy(shop, change, note):
    shop.pk.data = LINK
    shop.sell()
    change(shop)
    shop.tick(), shop.tick()
    assert not shop.lis.buys and shop.said(note) == 1


def test_refund_before_purchase(shop):
    shop.sell()
    shop.tick()
    shop.pk.deals["d1"].status = "refunded"
    shop.pk.chat.append(("2026-01-01T00:00:00Z", LINK))
    shop.tick()
    assert not shop.lis.buys and shop.db.order("playerok:d1")["state"] == "cancelled"


def test_dry_run_only_talks(shop):
    shop.lis.live = shop.pk.live = False
    shop.pk.items.clear()
    shop.pk.data = LINK
    shop.sell()
    shop.tick(sync=True)
    assert not shop.lis.buys and not shop.pk.items and not shop.pk.sent
    assert shop.said("Выставил бы") == shop.said("Купил бы") == 1


def test_daily_report(shop):
    shop.db.set("report_day", "2020-01-01")
    shop.db.con.execute("INSERT INTO buys VALUES('a','k',?,'delivered',10,1100,0,1,?)",
                        (AK, time.time() - 90000))
    shop.tick(sync=True), shop.tick(sync=True)
    assert shop.said("продано 1") == shop.said("прибыль 100 ₽") == 1


def test_lis_replies(monkeypatch):
    calls = []

    class Reply:
        status_code = 200
        body = {"data": [{"id": 1, "name": AK, "price": 9, "unlock_at": "2026-01-01"},
                         {"id": 2, "name": AK, "price": 11, "unlock_at": None},
                         {"id": 3, "name": AK, "price": 10, "unlock_at": None},
                         {"id": 4, "name": "StatTrak™ " + AK, "price": 1, "unlock_at": None}]}

        def json(self):
            return self.body

    def request(method, url, **kwargs):
        calls.append((url, kwargs["headers"].get("Authorization")))
        return Reply()

    monkeypatch.setattr("store.skins.requests.request", request)
    lis = Lis("key", live=True)
    assert lis.cheapest(AK, 20) == (3, 10) and lis.cheapest(AK, 9.5) is None
    Reply.body = [{"name": AK, "unlocked_price": 5, "count": 2}, {"name": M4, "unlocked_price": None}]
    assert lis.prices() == {AK: (5, 2)}
    assert calls[0][1] == "Bearer key" and calls[-1][1] is None  # the key goes only to the API
    Reply.status_code, Reply.body = 422, {"message": "bad"}
    with pytest.raises(Rejected, match="bad"):
        lis.buy(1, 2, ("1", "t"), "x")
    Reply.status_code = 403
    with pytest.raises(ApiError) as e:
        lis.balance()
    assert not isinstance(e.value, Rejected)


@pytest.mark.parametrize("skins", [{}, {"usd_rub": 90, "commission": 20, "image": "a", "auto": 1},
                                   {"usd_rub": 90, "commission": 0.2, "image": "a"},
                                   {"usd_rub": 90, "commission": 0.2, "image": "a", "atuo": 1}])
def test_config_errors(skins):
    with pytest.raises(ValueError):
        load_skins({"skins": skins})


def test_cover_of_the_skin_is_preferred(shop, tmp_path):
    shop.rules["covers"] = str(tmp_path)
    assert shop.skins.image(AK) == ("a.png", b"x", "image/png")
    shop.rules["image"] = ""
    with pytest.raises(Rejected):
        shop.skins.image(AK)
    (tmp_path / "ak-47-redline-field-tested.jpg").write_bytes(b"y")
    assert shop.skins.image(AK) == ("ak-47-redline-field-tested.jpg", b"y", "image/jpeg")
