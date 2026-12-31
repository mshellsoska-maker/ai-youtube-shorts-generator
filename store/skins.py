"""CS2 skins without stock: sell on Playerok, buy on LIS-SKINS straight to the buyer.

LIS-SKINS API: https://lis-skins.stoplight.io/docs/lis-skins/
"""
import logging
import math
import os
import re
import time
from datetime import date

import requests

from .api import ApiError, Rejected, _json

log = logging.getLogger("store")
TRADE_LINK = re.compile(r"steamcommunity\.com/tradeoffer/new/?\?partner=(\d+)&(?:amp;)?token=([\w-]+)")
WEAR = {"Factory New": "прямо с завода", "Minimal Wear": "немного поношенное",
        "Field-Tested": "после полевых испытаний", "Well-Worn": "поношенное",
        "Battle-Scarred": "закалённое в боях"}
STUCK_HOURS = 6
MAX_TRIES = 2
DEFAULTS = {
    "game": "counter-strike-2", "category": "Скины", "obtaining": "", "data": {}, "names": [], "auto": 0,
    "min_usd": 3, "max_usd": 30, "min_count": 20, "margin": 0.1, "min_profit": 30,
    "daily_limit_usd": 50, "covers": "store/covers", "image": "", "refresh": 600,
}
ASK_LINK = ("Здравствуйте! Чтобы получить скин, пришлите сюда вашу ссылку на обмен Steam "
            "(Инвентарь → Предложения обмена → Кто может отправлять мне предложения обмена).")
DESCRIPTION = """{name}
Качество: {wear}

Отправляю обменом Steam по вашей ссылке, всё автоматически. Пришлите её в чат сразу после оплаты.
Нужны открытый инвентарь и мобильный аутентификатор Steam.
Float и наклейки у экземпляров разные, картинка для примера.
После обмена Steam на 7 дней запрещает передавать и продавать скин, играть с ним можно сразу."""


def load_skins(config):
    """Check the [skins] section and fill in the defaults; None if there is none."""
    if "skins" not in config:
        return None
    rules = DEFAULTS | config["skins"]
    if unknown := set(rules) - set(DEFAULTS) - {"usd_rub", "commission"}:
        raise ValueError(f"shop.toml: [skins]: неизвестные настройки {', '.join(sorted(unknown))}")
    for key in ("usd_rub", "commission"):
        if key not in rules:
            raise ValueError(f"shop.toml: [skins]: не указано {key}")
    if not 0 <= rules["commission"] < 1 or rules["usd_rub"] <= 0 or rules["margin"] < 0:
        raise ValueError("shop.toml: [skins]: проверьте commission (0.2 = 20%), usd_rub и margin")
    if not rules["names"] and not rules["auto"]:
        raise ValueError("shop.toml: [skins]: нужен список names или число auto")
    rules["net"] = lambda price: price * (1 - rules["commission"])
    return rules


def slug(name):
    """File name of a cover: "StatTrak™ AWP | Atheris (Field-Tested)" -> stattrak-awp-atheris-field-tested"""
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("™", "")).strip("-")


class Lis:
    name = "lis-skins"
    ROOT = "https://api.lis-skins.com/v1"
    PRICES = "https://lis-skins.com/market_export_json/csgo.json"

    def __init__(self, api_key, live=False):
        self.api_key, self.live = api_key, live

    def _call(self, method, url, **kwargs):
        what = "LIS-SKINS " + url.rsplit("/", 1)[-1]
        headers = {"Accept": "application/json", "User-Agent": "ShopBot/0.1"}
        if url.startswith(self.ROOT):
            headers["Authorization"] = f"Bearer {self.api_key}"
        try:
            r = requests.request(method, url, timeout=30, headers=headers,
                                 allow_redirects=False, **kwargs)
        except requests.RequestException as e:
            raise ApiError(f"{what}: {type(e).__name__}") from e
        body = _json(r)
        if r.status_code in (400, 422) and isinstance(body, dict):
            raise Rejected(f"{what}: {body.get('error') or body.get('message') or body}")
        if r.status_code != 200 or body is None:
            detail = body.get("error") or "" if isinstance(body, dict) else ""
            raise ApiError(f"{what}: HTTP {r.status_code} {detail}".strip())
        return body

    def balance(self):
        return float(self._call("GET", self.ROOT + "/user/balance")["data"]["balance"])

    def describe(self):
        return f"баланс ${self.balance():.2f}"

    def prices(self):
        """{name: (cheapest tradable copy in USD, copies on sale)}, public."""
        return {x["name"]: (float(x["unlocked_price"]), x["count"])
                for x in self._call("GET", self.PRICES) if x.get("unlocked_price")}

    def cheapest(self, name, limit):
        """(id, price) of the cheapest copy that can be sent right now, or None."""
        data = self._call("GET", self.ROOT + "/market/search", params={
            "game": "csgo", "names[]": name, "only_unlocked": 1, "sort_by": "lowest_price"})["data"]
        fit = [(float(x["price"]), x["id"]) for x in data
               if x["name"] == name and not x.get("unlock_at") and float(x["price"]) <= limit]
        return min(fit)[::-1] if fit else None

    def find(self, custom_id):
        """The purchased skin by our own purchase number, or None."""
        data = self._call("GET", self.ROOT + "/market/info", params={"custom_ids[]": custom_id})["data"]
        for purchase in data:
            if purchase["custom_id"] == custom_id:
                return purchase["skins"][0]
        return None

    def buy(self, lot, limit, link, custom_id):
        # custom_id makes LIS-SKINS refuse a repeated purchase for the same order.
        return self._call("POST", self.ROOT + "/market/buy", json={
            "ids": [lot], "partner": link[0], "token": link[1], "max_price": limit,
            "custom_id": custom_id})["data"]["skins"][0]


def delivered(skin):
    return skin["status"] == "accepted" or bool(
        skin.get("steam_trade_offer_finished_at") and not skin.get("return_reason")
        and not skin.get("error") and skin["status"] not in ("return", "processing", "wait_accept"))


class Skins:
    PER_PASS = 3  # new listings per refresh, not to look like a spammer

    def __init__(self, db, lis, rules, notify):
        self.db, self.lis, self.rules, self.notify = db, lis, rules, notify
        self.next_sync = 0
        self.told = {}

    def once(self, text):
        """The same trouble comes up on every pass, one message a day is enough."""
        if time.time() - self.told.get(text, 0) > 86400:
            self.told[text] = time.time()
            self.notify(text)

    # --- what to sell

    def price(self, cost):
        rub = cost * self.rules["usd_rub"]
        profit = max(self.rules["min_profit"], rub * self.rules["margin"])
        return math.ceil((rub + profit) / (1 - self.rules["commission"]))

    def plan(self, balance=math.inf):
        """{name: (cost in USD, price in RUB)} of the skins we want on sale."""
        r, prices = self.rules, self.lis.prices()
        limit = min(balance, r["daily_limit_usd"])
        for name in r["names"]:
            if name not in prices:
                self.once(f"❓ На LIS-SKINS сейчас нет: {name}")
        chosen = [n for n in r["names"] if n in prices and prices[n][0] <= limit]
        if r["auto"]:
            # Ordinary weapon skins only: Doppler phases, souvenirs and the like differ in price.
            fit = [n for n, (cost, count) in prices.items()
                   if r["min_usd"] <= cost <= min(r["max_usd"], limit) and count >= r["min_count"]
                   and re.search(r" \| .+\((%s)\)$" % "|".join(WEAR), n)
                   and not re.search("Souvenir|Doppler|★", n)]
            # What is already on sale goes first, or the listings would change on every refresh.
            listed = {row[0] for row in self.db.con.execute(
                "SELECT name FROM listings WHERE state IN('draft','live')")}
            chosen += sorted(set(fit) - set(chosen),
                             key=lambda n: (n not in listed, -prices[n][1], n))[:r["auto"]]
        return {n: (prices[n][0], self.price(prices[n][0])) for n in chosen}

    @staticmethod
    def describe(name):
        wear = re.search(r"\(([^()]*)\)$", name)
        wear = WEAR.get(wear[1], "") if wear else ""
        title = f"{name} | {wear}" if wear else name
        return title, DESCRIPTION.format(name=name, wear=wear or "нет")

    def tick(self, client):
        """Periodic work; its troubles must not stop the deliveries."""
        if time.time() < self.next_sync:
            return
        self.next_sync = time.time() + self.rules["refresh"]
        for job in (self.sync, self.watch_refunds, self.report):
            try:
                job(client)
            except (ApiError, OSError) as e:
                log.warning("%s", e)
                self.once(f"⚠️ Скины: {e}")

    def sync(self, client):
        """Keep the listings in line with the current LIS-SKINS prices."""
        balance = self.lis.balance()
        plan = self.plan(balance)
        if not plan:
            self.once(f"💰 Скины: нечего выставить, на балансе LIS-SKINS ${balance:.2f}")
        if not client.live:
            return self.once(f"Выставил бы {len(plan)} скинов:\n" + "\n".join(
                f"{n}: {price} ₽" for n, (_, price) in list(plan.items())[:30]))
        taken = set()
        for row in self.db.con.execute("SELECT * FROM listings WHERE state<>'gone'").fetchall():
            try:
                if self.refresh(client, row, plan.get(row["name"])):
                    taken.add(row["name"])
            except Rejected as e:  # the other listings can still be updated
                taken.add(row["name"])
                self.once(f"⚠️ {row['name']}: {e}")
        missing = [n for n in plan if n not in taken][:self.PER_PASS]
        if missing:
            category = self.category(client)
        for name in missing:
            title, text = self.describe(name)
            price = plan[name][1]
            item = client.create(category | {"name": title, "description": text, "price": price},
                                 self.image(name))
            self.db.con.execute("INSERT INTO listings VALUES(?,?,?,?,'draft')", (item, name, title, price))
            self.publish(client, item, price)
            self.notify(f"🆕 Выставлен: {name}\n{price} ₽, закупка сейчас ${plan[name][0]:.2f}")

    def image(self, name):
        """The cover of this very skin from the `covers` folder, or the common picture."""
        path = os.path.join(self.rules["covers"], slug(name) + ".jpg")
        if not os.path.exists(path):
            path = self.rules["image"]
        if not path:
            raise Rejected(f"нет обложки для {name}: добавьте её в covers или укажите общую image")
        with open(path, "rb") as f:
            kind = "png" if path.lower().endswith("png") else "jpeg"
            return os.path.basename(path), f.read(), "image/" + kind

    def mark(self, item, **values):
        for key, value in values.items():
            self.db.con.execute(f"UPDATE listings SET {key}=? WHERE item_id=?", (value, item))

    def publish(self, client, item, price):
        client.publish(item, price)
        self.mark(item, state="live", price=price)

    def refresh(self, client, row, target):
        """Update one listing. True if the skin needs no new one."""
        item = row["item_id"]
        now = client.item(item)
        status = now["status"] if now else "REMOVED"
        if status in ("SOLD", "REMOVED", "EXPIRED", "DISCONTINUED"):
            self.mark(item, state="gone")
            return False
        if status in ("DECLINED", "BLOCKED"):
            if row["state"] != "blocked":
                self.mark(item, state="blocked")
                self.notify(f"🚫 Playerok отклонил объявление: {row['title']}")
            return True  # don't push the same thing again
        if target is None:
            client.remove(item)
            self.mark(item, state="gone")
            return True
        price = target[1]
        if status == "APPROVED" and now["price"] < price * 0.98:
            client.remove(item)  # a published price can only go down: list the skin anew
            self.mark(item, state="gone")
            return False
        if status in ("APPROVED", "DRAFT") and not price * 0.98 <= now["price"] <= price * 1.03:
            client.reprice(item, price)
            self.mark(item, price=price)
        if status == "DRAFT":
            self.publish(client, item, price)
        return True

    def category(self, client):
        r = self.rules
        category, types, fields = client.category(r["game"], r["category"])
        fit = [t for t in types if r["obtaining"] in ("", t["name"])]
        if len(fit) != 1 and types:
            raise Rejected("укажите в [skins] obtaining, способ получения. Есть: "
                           + ", ".join(t["name"] for t in types))
        kind = fit[0]["id"] if fit else None
        data = []
        for f in fields:
            if f["type"] != "ITEM_DATA" or f.get("obtainingTypeId") not in (None, kind):
                continue
            if f["label"] in r["data"]:
                data.append({"fieldId": f["id"], "value": r["data"][f["label"]]})
            elif f["required"]:
                raise Rejected(f"раздел требует поле «{f['label']}», впишите его в [skins.data]")
        found = {"gameCategoryId": category["id"]}
        return found | ({"obtainingTypeId": kind} if kind else {}) | ({"dataFields": data} if data else {})

    # --- a paid deal

    def match(self, order):
        row = self.db.con.execute("SELECT name FROM listings WHERE item_id=? OR title=? LIMIT 1",
                                  (order.item_id, order.title)).fetchone()
        return row and row["name"]

    def deliver(self, client, row, order, name):
        """One step towards the delivery; the order stays `waiting` until the skin is accepted."""
        key = row["key"]
        buys = self.db.con.execute("SELECT * FROM buys WHERE order_key=? ORDER BY created", (key,)).fetchall()
        head = f"{name}\nСделка {order.id}, {order.price}, покупатель {order.buyer}"
        if order.problem:
            self.once(f"✋ Покупатель открыл спор: {head}")
            if not buys:  # buy nothing until it is settled
                return self.later(key, 60)
        if order.bulk:
            self.db.update(key, state="manual")
            return self.notify(f"✋ Нужна ручная выдача (несколько штук): {head}")
        try:
            buy = buys[-1] if buys else None
            if buy is None or buy["state"] == "returned":
                if len(buys) >= MAX_TRIES:
                    self.db.update(key, state="manual")
                    return self.notify(f"✋ Обмен дважды не состоялся, решите с покупателем: {head}")
                return self.purchase(client, key, order, name, len(buys) + 1, head)
            self.follow(client, key, order, buy, head)
        except Rejected:
            raise
        except ApiError as e:
            raise Rejected(str(e)) from e  # one skin's trouble: the other deals go on

    def later(self, key, seconds):
        self.db.update(key, state="waiting", errors=0, next_try=time.time() + seconds)

    def link(self, client, key, order):
        """The buyer's trade link, or None after asking for it."""
        asked = self.db.get(f"asked:{key}")  # links up to this message are no good
        texts = []
        if asked is None:
            try:
                texts.append(client.buyer_data(order.id))
            except Rejected as e:
                log.info("%s: данные покупателя недоступны: %s", key, e)
        texts += [text for at, text in client.messages(order.chat) if at > (asked or "")]
        for text in reversed(texts):
            if found := TRADE_LINK.search(text):
                return found.groups()
        if asked is None:
            self.ask(client, key, order, ASK_LINK)
        return None

    def ask(self, client, key, order, text):
        seen = client.messages(order.chat)
        client.send(order.chat, text)
        self.db.set(f"asked:{key}", seen[-1][0] if seen else "")

    def purchase(self, client, key, order, name, attempt, head):
        r = self.rules
        revenue = order.amount - max(order.fee, order.amount * r["commission"])
        limit = math.floor(revenue / r["usd_rub"] * 100) / 100  # never buy at a loss
        if not self.lis.live:
            self.db.update(key, state="done")
            return self.notify(f"🛒 Купил бы не дороже ${limit}: {head}")
        link = self.link(client, key, order)
        if not link:
            return self.later(key, 20)
        lot = self.lis.cheapest(name, limit)
        if not lot:
            self.once(f"📭 На LIS-SKINS нет этого скина до ${limit}, жду. "
                      f"Можно отменить сделку: {head}")
            return self.later(key, 120)
        spent = self.db.con.execute("SELECT COALESCE(SUM(cost),0) FROM buys WHERE created>? AND "
                                    "state<>'returned'", (time.time() - 86400,)).fetchone()[0]
        if spent + lot[1] > r["daily_limit_usd"]:
            self.once(f"🛑 Дневной лимит закупок ${r['daily_limit_usd']}, жду: {head}")
            return self.later(key, 600)
        if lot[1] > (balance := self.lis.balance()):
            self.once(f"💰 Пополните LIS-SKINS: нужно ${lot[1]}, есть ${balance:.2f}. {head}")
            return self.later(key, 120)
        # Recorded before buying: a lost reply is then looked up, not bought again.
        custom_id = f"{order.id}-{attempt}"
        self.db.con.execute("INSERT INTO buys(custom_id,order_key,name,state,cost,revenue,created) "
                            "VALUES(?,?,?,'buying',?,?,?)",
                            (custom_id, key, name, limit, revenue, time.time()))
        self.db.update(key, attempts=attempt)
        try:
            skin = self.lis.buy(lot[0], limit, link, custom_id)
        except Rejected as e:
            if self.lis.find(custom_id) is None:  # a plain refusal: nothing was bought
                self.forget(custom_id)
                self.once(f"⚠️ {e}. {head}")
                if re.search("trade|token|partner|steam", str(e), re.I):
                    self.ask(client, key, order, "Steam не принял ссылку на обмен. Проверьте, что "
                             "инвентарь открыт, и пришлите ссылку ещё раз.")
                return self.later(key, 60)
        else:
            self.bought(custom_id, skin, head)
        self.later(key, 10)

    def forget(self, custom_id):
        self.db.con.execute("DELETE FROM buys WHERE custom_id=?", (custom_id,))

    def save(self, custom_id, **values):
        for key, value in values.items():
            self.db.con.execute(f"UPDATE buys SET {key}=? WHERE custom_id=?", (value, custom_id))

    def bought(self, custom_id, skin, head):
        self.save(custom_id, cost=float(skin["price"]), state="bought")
        self.notify(f"🛍 Куплено за ${skin['price']}, LIS-SKINS отправляет покупателю: {head}")

    def follow(self, client, key, order, buy, head):
        """Watch a purchase until the buyer has the skin."""
        custom_id, age = buy["custom_id"], time.time() - buy["created"]
        skin = self.lis.find(custom_id)
        if skin is None:
            if buy["state"] == "buying" and age > 120:  # our request never got there
                self.forget(custom_id)
            return self.later(key, 30)
        if buy["state"] == "buying":
            self.bought(custom_id, skin, head)
        cost = float(skin["price"])
        if skin["status"] == "return":
            fine = float(skin.get("return_charged_commission") or 0)
            self.save(custom_id, state="returned", cost=fine, done=time.time())
            self.notify(f"↩️ Обмен не состоялся ({skin.get('return_reason')}), деньги вернулись на "
                        f"LIS-SKINS: {head}")
            self.ask(client, key, order, "Обмен не был принят. Проверьте, что инвентарь открыт, "
                     "и пришлите ссылку на обмен ещё раз.")
            return self.later(key, 20)
        if delivered(skin):
            self.save(custom_id, state="delivered", cost=cost, done=time.time())
            self.db.update(key, state="sent", errors=0)
            rub = cost * self.rules["usd_rub"]
            self.notify(f"✅ Скин у покупателя: {head}\nЗакупка ${cost:.2f} ({rub:.0f} ₽), комиссия "
                        f"{order.amount - buy['revenue']:.0f} ₽, прибыль {buy['revenue'] - rub:.0f} ₽")
            client.mark_sent(order.id)
            return self.db.update(key, state="done")
        if skin["status"] == "wait_accept" and not buy["notified"]:
            client.send(order.chat, "Скин отправлен! Примите предложение обмена в Steam: "
                        "https://steamcommunity.com/my/tradeoffers\nСкин в обмене: "
                        f"{skin['name']}. Если в обмене что-то другое, не принимайте его.")
            self.save(custom_id, notified=1)
        if skin.get("error"):
            self.once(f"⚠️ LIS-SKINS: {skin['error']}. {head}")
        elif age > STUCK_HOURS * 3600:
            self.once(f"⏳ Обмен висит дольше {STUCK_HOURS} ч (статус {skin['status']}): {head}")
        self.later(key, 30)

    # --- results

    def watch_refunds(self, client):
        for order in client.sales("ROLLED_BACK", pages=1):
            changed = self.db.con.execute(
                "UPDATE buys SET state='refunded' WHERE order_key=? AND state IN('buying','bought',"
                "'delivered')", (f"playerok:{order.id}",)).rowcount
            if changed:
                self.notify(f"🔴 Playerok вернул деньги покупателю, а скин уже куплен: {order.title}\n"
                            f"Сделка {order.id}, покупатель {order.buyer}. Обратитесь в поддержку.")

    def report(self, client):
        """Once a day: what the previous day has brought."""
        today, last = date.today().isoformat(), self.db.get("report_day")
        if last == today:
            return
        self.db.set("report_day", today)
        if last is None:
            return
        midnight = time.mktime(date.today().timetuple())
        start = time.mktime(date.fromisoformat(last).timetuple())
        rows = self.db.con.execute("SELECT state, cost, revenue FROM buys WHERE done>=? AND done<?",
                                   (start, midnight)).fetchall()
        sold = [b for b in rows if b["state"] == "delivered"]
        income = sum(b["revenue"] for b in sold)
        spent = sum(b["cost"] for b in rows) * self.rules["usd_rub"]
        self.notify(f"📊 Итоги за {last}: продано {len(sold)}, выручка после комиссии {income:.0f} ₽, "
                    f"закупка {spent:.0f} ₽, прибыль {income - spent:.0f} ₽.\n"
                    f"Возвратов: {sum(b['state'] == 'refunded' for b in rows)}. "
                    f"Баланс LIS-SKINS ${self.lis.balance():.2f}")
