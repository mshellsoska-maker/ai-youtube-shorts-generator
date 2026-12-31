"""Main loop: collect new sales, deliver goods, notify the owner."""
import logging
import random
import time
from decimal import Decimal, InvalidOperation

import requests

from .api import ApiError, Rejected

log = logging.getLogger("store")
REVIEW_EVERY = 600
REVIEW_DAYS = 30


def load_products(config):
    products = config.get("product", [])
    seen = set()
    for p in products:
        if not p.get("id") or p["id"] in seen:
            raise ValueError(f"shop.toml: пустой или повторяющийся id товара: {p.get('id')!r}")
        seen.add(p["id"])
        mode = p.setdefault("mode", "stock")
        if mode not in ("stock", "text", "manual"):
            raise ValueError(f"shop.toml: {p['id']}: mode должен быть stock, text или manual")
        if mode == "stock" and "{goods}" not in p.setdefault("message", "{goods}"):
            raise ValueError(f"shop.toml: {p['id']}: в message нет {{goods}}, товар не уйдёт")
        if mode == "text" and not p.get("message"):
            raise ValueError(f"shop.toml: {p['id']}: для mode = \"text\" нужен message")
    return products


def telegram(token, chat_id):
    def notify(text):
        log.info("%s", text)
        if not token or not chat_id:
            return
        try:
            r = requests.post(f"https://api.telegram.org/bot{token}/sendMessage",
                              json={"chat_id": chat_id, "text": text}, timeout=10)
            if r.status_code != 200:
                log.warning("Telegram: HTTP %s", r.status_code)
        except requests.RequestException as e:
            log.warning("Telegram: %s", type(e).__name__)  # the full text contains the token
    return notify


class Bot:
    def __init__(self, db, clients, products, notify, interval=15, low_stock=3, pause=1,
                 skins=None):
        self.db, self.clients, self.products, self.notify = db, clients, products, notify
        self.interval, self.low_stock, self.pause = max(5, interval), low_stock, pause
        self.skins = skins
        self.fails = {c.name: 0 for c in clients}
        self.next_at = {c.name: 0 for c in clients}
        self.reviews_at = {c.name: 0 for c in clients}

    def run(self):
        while True:
            for client in self.clients:
                if time.time() >= self.next_at[client.name]:
                    self.next_at[client.name] = time.time() + self.step(client)
            time.sleep(max(0.5, min(self.next_at.values()) - time.time()))

    def step(self, client):
        """One pass over a platform. Returns the pause before the next one."""
        name = client.name
        try:
            getattr(self, "collect_" + name)(client)
            self.deliver_due(client)
            if self.skins and name == "playerok":
                self.skins.tick(client)
            if time.time() >= self.reviews_at[name]:
                getattr(self, "reviews_" + name)(client)
                self.reviews_at[name] = time.time() + REVIEW_EVERY
        except Exception as e:
            self.fails[name] += 1
            if isinstance(e, ApiError):
                log.warning("%s", e)
            else:  # e.g. the response format has changed
                log.exception("%s: неожиданная ошибка", name)
            if self.fails[name] == 3:
                self.notify(f"⚠️ {name}: не работает, продолжаю пробовать. {e}")
            return min(300, 5 * 2 ** min(self.fails[name] - 1, 10)) * random.uniform(1, 1.2)
        if self.fails[name] >= 3:
            self.notify(f"✅ {name}: снова работает")
        self.fails[name] = 0
        return self.interval

    # --- new sales

    def collect_funpay(self, client):
        cursor = self.db.get("funpay_cursor")
        if cursor is None:  # first launch: start from the current end of the feed
            self.db.set("funpay_cursor", client.events()["next_cursor"])
            self.notify("FunPay подключён. Заказы, оплаченные раньше, выдайте вручную.")
        tag = client.changed()
        if tag is None:
            return
        while True:
            cursor = self.db.get("funpay_cursor")
            page = client.events(cursor)
            if page["cursor_expired"]:
                self.notify("⚠️ FunPay: часть событий пропущена, проверьте заказы на сайте.")
            for event in page["events"]:
                self.funpay_event(event)
            self.db.set("funpay_cursor", page["next_cursor"])
            if not page["has_more"]:
                break
            time.sleep(self.pause)
        client.tag = tag

    def funpay_event(self, event):
        order = event.get("order") or {}
        if order.get("role") != "seller":
            return
        uid, kind = order["order_uid"], event["type"]
        key = f"funpay:{uid}"
        if kind == "order.paid":
            self.db.add_order("funpay", uid)
        elif kind in ("order.refunded", "order.partially_refunded"):
            self.db.update(key, next_try=0)  # drop it from the queue if still undelivered
            self.notify(f"↩️ FunPay: возврат по заказу {uid}")
        elif kind == "order.reopened":
            row = self.db.order(key)
            if row and row["state"] == "cancelled":
                self.db.update(key, state="manual")
            self.notify(f"🔁 FunPay: заказ {uid} снова открыт, проверьте его вручную")

    def collect_playerok(self, client):
        first = self.db.get("playerok_ready") is None
        for order in client.sales("PAID"):
            self.db.add_order("playerok", order.id, "skipped" if first else "new", order.title)
        if first:
            self.db.set("playerok_ready", "1")
            self.notify("Playerok подключён. Сделки, оплаченные раньше, выдайте вручную.")

    # --- delivery

    def deliver_due(self, client):
        for row in self.db.due(client.name):
            try:
                self.deliver(client, row)
            except Rejected as e:
                errors = row["errors"] + 1
                self.db.update(row["key"], errors=errors,
                               next_try=time.time() + min(3600, 30 * 2 ** min(errors, 10)))
                log.warning("%s: %s", row["key"], e)
                if errors == 3:
                    self.notify(f"⚠️ {row['key']}: выдача не проходит, проверьте вручную. {e}")
            time.sleep(self.pause)

    def match(self, platform, order):
        for p in self.products:
            if (order.item_id and order.item_id in map(str, p.get(platform + "_ids", []))
                    or order.title in p.get(platform + "_names", [])):
                return p
        return None

    def deliver(self, client, row):
        key = row["key"]
        order = client.order(row["id"])  # events may be stale, so look at the live state
        head = f"{client.name} {order.id}\n{order.title}\n{order.price}, покупатель {order.buyer}"
        self.db.update(key, title=order.title)

        if row["state"] == "sent":
            if order.status == "paid":
                client.mark_sent(order.id)
            self.db.update(key, state="done", errors=0)
            return
        if order.status == "refunded":
            if row["attempts"]:
                note = "Товар мог уйти покупателю, на склад не возвращаю."
            else:
                self.db.release(key)
                note = "Товар не выдавался."
            self.db.update(key, state="cancelled")
            return self.notify(f"↩️ Отменён до выдачи: {head}\n{note}")
        if order.status in ("sent", "closed"):  # the owner was faster
            if not row["attempts"]:
                self.db.release(key)
            self.db.update(key, state="done")
            return
        if order.status != "paid":
            raise Rejected(f"неизвестный статус {order.status}")

        if self.skins and client.name == "playerok" and (skin := self.skins.match(order)):
            return self.skins.deliver(client, row, order, skin)

        product = self.match(client.name, order)
        if order.self_delivered:
            self.db.update(key, state="done")
            return self.notify(f"🛒 Продажа, выдала сама площадка: {head}")
        reason = None
        if order.problem:
            reason = "покупатель сообщил о проблеме"
        elif product is None:
            reason = "товар не описан в shop.toml"
        elif product["mode"] == "manual":
            reason = "ручная выдача"
        elif product["mode"] == "stock":
            try:
                count = Decimal(order.quantity)
            except InvalidOperation:
                count = Decimal(0)
            if order.bulk or count < 1 or count != int(count):
                reason = f"количество {order.quantity} нельзя выдать со склада"
        if reason:
            self.db.update(key, state="manual")
            return self.notify(f"✋ Нужна ручная выдача ({reason}): {head}")

        text = product["message"].replace("{order}", order.id)
        if product["mode"] == "stock":
            goods = self.db.take(product["id"], int(count), key)
            if not goods:
                if row["state"] != "waiting":
                    self.notify(f"📭 На складе не хватает {product['id']} ({int(count)} шт.): {head}\n"
                                "Пополните склад, и заказ выдастся сам.")
                self.db.update(key, state="waiting", next_try=time.time() + 60)
                return
            text = text.replace("{goods}", "\n".join(goods))

        # Counted before sending: after a crash or a timeout we can't know if it went out.
        self.db.update(key, attempts=row["attempts"] + 1)
        client.send(order.chat, text)
        self.db.update(key, state="sent", errors=0)
        self.notify(f"✅ Выдано: {head}")
        if product["mode"] == "stock" and (left := self.db.left(product["id"])) <= self.low_stock:
            self.notify(f"📉 {product['id']}: на складе осталось {left}")
        client.mark_sent(order.id)
        self.db.update(key, state="done")

    # --- reviews

    def review(self, order, silent=False):
        key = f"{self.review_platform}:{order.id}"
        row = self.db.order(key)
        if order.review and row and not row["reviewed"]:
            self.db.update(key, reviewed=1)
            if not silent:
                rating, text = order.review
                self.notify(f"⭐ Отзыв {rating}/5 на {key}\n{order.title}\n{text}")

    def reviews_funpay(self, client):
        self.review_platform = "funpay"
        ids = [r["id"] for r in self.db.con.execute(
            "SELECT id FROM orders WHERE platform='funpay' AND reviewed=0 AND created>?",
            (time.time() - REVIEW_DAYS * 86400,))]
        for i in range(0, len(ids), 100):
            for order in client.orders(ids[i:i + 100]).values():
                self.review(order)
            time.sleep(self.pause)

    def reviews_playerok(self, client):
        self.review_platform = "playerok"
        first = self.db.get("playerok_reviews") is None
        for order in client.sales("CONFIRMED", pages=2):
            self.db.add_order("playerok", order.id, "skipped", order.title)
            self.review(order, silent=first)
        self.db.set("playerok_reviews", "1")
