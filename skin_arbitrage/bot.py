"""Telegram bot. Run from the repository root: python -m skin_arbitrage.bot"""
import json
import os
import re
import time
from dataclasses import dataclass, replace
from html import escape
from urllib.parse import quote

import requests
from dotenv import load_dotenv

from .card import render
from .journal import Journal
from .lis import LisClient, LisError, LisUnknown
from .market import LIS_STEAM, PLACES, STEAM_LIS, current_net, load_prices, scan, split_name

TITLES = {
    LIS_STEAM: "LIS → Steam · плюс на кошелёк Steam",
    STEAM_LIS: "Steam → LIS · плюс деньгами",
}
COMMANDS = {
    "steam_lis": "Купить в Steam, продать на LIS",
    "lis_steam": "Купить на LIS, продать в Steam",
    "deals": "Открытые сделки",
    "stats": "Моя прибыль",
    "report": "Проверить старые сигналы без денег",
    "balance": "Баланс LIS-SKINS",
    "help": "Все команды",
}
PAGE = 5  # cards per search
PANEL = {  # buttons at the bottom of the chat
    "🟡 Steam → LIS": "/steam_lis",
    "🔵 LIS → Steam": "/lis_steam",
    "📂 Мои сделки": "/deals",
    "📊 Прибыль": "/stats",
    "🧪 Проверка": "/report",
}
HELP = """<b>Всё управление – кнопками внизу</b>

🟡 <b>Steam → LIS</b> – купить в Steam, продать на LIS за деньги
🔵 <b>LIS → Steam</b> – купить на LIS, продать в Steam на баланс
📂 <b>Мои сделки</b> – что куплено, там же кнопка «Продал»
📊 <b>Прибыль</b> – сколько заработано
🧪 <b>Проверка</b> – были бы старые сигналы в плюсе

Купил скин? Нажми «Купил» под его карточкой."""


def numbers(text):
    """'3 1.63', '3 шт по 1,63', '3 x $1.63' -> [3.0, 1.63]"""
    return [float(n.replace(",", ".")) for n in re.findall(r"\d+(?:[.,]\d+)?", text)]


def qty_and_price(text):
    qty, price = numbers(text)
    if qty != int(qty) or not 1 <= qty <= 1000 or price >= 1e6:
        raise ValueError
    return int(qty), price


def money(value):
    return f"{'+' if value >= 0 else '−'}${abs(value):.2f}"


def percent(value):
    return f"{'+' if value >= 0 else '−'}{abs(value):.1%}"


@dataclass
class Config:
    lis_sell_fee: float = 0.20
    min_roi: float = 0.05
    max_roi: float = 0.60
    min_price: float = 2
    max_price: float = 50
    min_count: int = 20
    max_volatility: float = 1.15
    daily_limit: float = 50
    routes: str = STEAM_LIS  # comma-separated
    live_buy: bool = False

    @classmethod
    def from_env(cls):
        env = os.environ
        values = {
            k: type(default)(env[k.upper()])
            for k, default in vars(cls()).items()
            if k != "live_buy" and env.get(k.upper())
        }
        return cls(**values, live_buy=env.get("LIVE_BUY") == "1")


class Bot:
    def __init__(self, cfg, journal, lis, token, chat_id, scanner=scan, prices=load_prices):
        self.cfg, self.journal, self.lis = cfg, journal, lis
        self.waiting = None  # ("took", signal id) or ("sold", deal id)
        self.scanner, self.prices = scanner, prices
        self.api, self.chat_id = f"https://api.telegram.org/bot{token}/", str(chat_id)

    def tg(self, method, files=None, **params):
        # Exceptions from requests contain the URL, and so the token: hide them.
        try:
            body = {"data": params, "files": files} if files else {"json": params}
            r = requests.post(self.api + method, timeout=70, **body)
            data = r.json()
        except (requests.RequestException, ValueError) as e:
            raise ConnectionError(f"Telegram: {type(e).__name__}") from None
        if not data.get("ok"):
            raise ConnectionError(f"Telegram: {data.get('description')}")
        return data["result"]

    def send(self, text, buttons=None):
        params = {"chat_id": self.chat_id, "text": text, "parse_mode": "HTML"}
        params["reply_markup"] = {"inline_keyboard": buttons} if buttons else {
            "keyboard": [list(PANEL)[:2], list(PANEL)[2:]],
            "resize_keyboard": True, "is_persistent": True}
        self.tg("sendMessage", **params)

    def caption(self, s):
        # Above this price the deal drops below MIN_ROI.
        limit = s.sell_net / (1 + self.cfg.min_roi)
        buy_at, sell_at = PLACES[s.route]
        weapon, finish, wear = split_name(s.name)
        title = f"{weapon} | {finish}" if weapon else finish
        parts = [
            f"<b>{escape(title)}</b>" + (f"\n{escape(wear)}" if wear else ""),
            f"🛒 Купить {buy_at}:  <b>${s.buy:.2f}</b>\n"
            f"💵 На руки {sell_at}:  <b>${s.sell_net:.2f}</b>\n"
            f"📈 Плюс по расчёту:  <b>{money(s.profit)}</b>  ({percent(s.roi)})",
            f"<blockquote>✅ До <b>${limit:.2f}</b> – можно брать\n"
            f"⛔️ Дороже – пропусти</blockquote>",
        ]
        return "\n\n".join(parts)

    def send_card(self, signal, buttons):
        self.tg("sendPhoto", files={"photo": ("deal.png", render(signal), "image/png")},
                chat_id=self.chat_id, caption=self.caption(signal), parse_mode="HTML",
                reply_markup=json.dumps({"inline_keyboard": buttons}))

    def setup(self):
        """Command menu and profile texts; cosmetic, so failures are ignored."""
        try:
            self.tg("setMyCommands", commands=[
                {"command": c, "description": t} for c, t in COMMANDS.items()])
            self.tg("setMyShortDescription",
                    short_description="Сделки со скинами CS2 между Steam и LIS-SKINS")
            self.tg("setMyDescription", description=(
                "Сравниваю цены скинов CS2 в Steam и на LIS-SKINS, считаю комиссии "
                "и присылаю сделки, где по расчёту остаётся плюс."))
        except ConnectionError as e:
            print("setup:", e, flush=True)

    def send_signal(self, s):
        signal_id = self.journal.add_signal(s)
        links = [{"text": "Открыть в Steam", "url":
                  "https://steamcommunity.com/market/listings/730/" + quote(s.name)}]
        if s.url:
            links.append({"text": "Открыть на LIS", "url": s.url})
        if s.route == LIS_STEAM:
            links.reverse()  # the place to buy comes first
        actions = [{"text": "✅ Купил", "callback_data": f"took:{signal_id}"}]
        if s.route == LIS_STEAM and self.lis:
            actions = [{"text": f"Купить ≤ ${s.buy:.2f}", "callback_data": f"buy:{signal_id}"}]
        self.send_card(s, [links, actions])

    def notify(self):
        """Periodic scan of cfg.routes: only deals not shown in the last day."""
        fresh = [s for s in self.scanner(self.cfg) if not self.journal.recently_sent(s)]
        for s in fresh[:PAGE]:
            self.send_signal(s)

    def search(self, route, offset=0):
        found = self.scanner(replace(self.cfg, routes=route))
        page = found[offset:offset + PAGE]
        if not page:
            return f"<b>{TITLES[route]}</b>\n\n" + (
                "Больше сделок нет." if offset else "Подходящих сделок сейчас нет.")
        for s in page:
            self.send_signal(s)
        end = offset + len(page)
        text = (f"<b>{TITLES[route]}</b>\n\nПоказаны {offset + 1}–{end} из {len(found)}, "
                "сначала самые выгодные.")
        if route == LIS_STEAM:
            text += "\nДеньги от продажи останутся на балансе Steam, вывести их нельзя."
        more = [[{"text": "➡️ Ещё", "callback_data": f"more:{end}:{route}"}]]
        return text, more if end < len(found) else []

    def buy(self, signal_id):
        s = self.journal.signal(signal_id)
        if not s or s.route != LIS_STEAM or not self.lis:
            return "Сигнал не найден."
        item = self.lis.cheapest(s.name)
        if not item or item["price"] > s.buy:
            return f"{escape(s.name)}: по ${s.buy:.2f} уже нет."
        price = item["price"]
        if price > self.cfg.max_price:
            return "Цена выше MAX_PRICE."
        if self.journal.spent_today() + price > self.cfg.daily_limit:
            return f"Дневной лимит ${self.cfg.daily_limit:.2f} исчерпан."
        if not self.cfg.live_buy:
            return f"ТЕСТ: купил бы {escape(s.name)} за ${price:.2f}. Для реальных покупок LIVE_BUY=1."

        # Written down before paying, so a crash or double tap can't buy twice.
        custom_id = f"arb-{signal_id}"
        deal = self.journal.add_deal(s.route, s.name, price, "pending", custom_id)
        if deal is None:
            return "По этому сигналу покупка уже была."
        try:
            self.lis.buy(item["id"], price, custom_id)
        except LisError as e:
            self.journal.set_status(deal, "cancelled")
            return f"LIS отказал: {escape(str(e))}"
        except LisUnknown as e:
            return (f"Сделка №{deal}: ответ не получен ({e}). Повторно не покупаю, "
                    "проверь через /deals.")
        self.journal.set_status(deal, "open")
        return (f"Сделка №{deal}: куплено {escape(s.name)} за ${price:.2f}. Прими обмен в Steam; "
                "продать можно после 7 дней защиты обмена.")

    def deals(self):
        lines = []
        for d in self.journal.active():
            note = ""
            if d["custom_id"] and self.lis:
                try:
                    purchase = self.lis.purchase(d["custom_id"])
                except (LisError, LisUnknown):
                    note = "\n    статус LIS недоступен"
                else:
                    if purchase is None:
                        note = "\n    LIS не видит покупку, проверь в профиле"
                    else:
                        skin = purchase["skins"][0]
                        returned = skin.get("return_reason")
                        self.journal.set_status(d["id"], "cancelled" if returned else "open")
                        status = "возврат: " + returned if returned else skin["status"]
                        note = f"\n    {escape(status)}"
            where = PLACES[d["route"]][0]
            lines.append(f"<b>№{d['id']}  {escape(d['name'])}</b>\n"
                         f"    {d['qty']} шт. по ${d['buy']:.2f} {where}, "
                         f"всего ${d['qty'] * d['buy']:.2f}{note}")
        if not lines:
            return "Открытых сделок нет."
        return "<b>Открытые сделки</b>\n\n" + "\n\n".join(lines)

    def stats(self):
        rows = self.journal.stats()
        return "\n\n".join(
            f"<b>{TITLES[r['route']]}</b>\n\n"
            f"<b>{money(r['sell'] - r['buy'])}</b>  ({percent(r['sell'] / r['buy'] - 1)})\n"
            f"Продано: {r['n']} шт.\nПотрачено: ${r['buy']:.2f}\nПолучено: ${r['sell']:.2f}"
            for r in rows) or "Закрытых сделок ещё нет."

    def report(self, days):
        """Paper trading: value past signals at today's prices."""
        rows = self.journal.old_signals(days)
        if not rows:
            return f"Сигналов старше {days} дн. пока нет."
        lis, steam = self.prices()
        lis = {i["name"]: i for i in lis}
        parts = []
        for route, title in TITLES.items():
            group = [r for r in rows if r["route"] == route]
            values = [(r, current_net(route, r["name"], lis, steam, self.cfg)) for r in group]
            priced = [(r["buy"], net) for r, net in values if net is not None]
            if not group:
                continue
            text = f"<b>{title}</b>\n\nСигналов старше {days} дн.: {len(group)}"
            if priced:
                buy, net = (sum(x) for x in zip(*priced))
                wins = sum(n > b for b, n in priced)
                text += (f"\nВ плюсе сейчас: {wins} из {len(priced)}\n"
                         f"Итог, если купить все: <b>{money(net - buy)}</b> "
                         f"({percent(net / buy - 1)})")
            if len(priced) < len(group):
                text += f"\nБез цены сейчас: {len(group) - len(priced)}"
            parts.append(text)
        return "\n\n".join(parts) + "\n\n<i>Это расчёт по ценам, не реальные продажи.</i>"

    def sell(self, deal_id, text):
        """`text` is 'quantity price', or only the price for a single item."""
        d = self.journal.open_deal(deal_id)
        if not d:
            return "Нет такой открытой сделки."
        if d["qty"] == 1 and len(numbers(text)) == 1:
            text = "1 " + text
        qty, net = qty_and_price(text)
        if qty > d["qty"]:
            return f"В сделке №{deal_id} только {d['qty']} шт. Ничего не записал."
        self.journal.sell(deal_id, qty, net)
        profit, left = (net - d["buy"]) * qty, d["qty"] - qty
        return (f"<b>Продано по сделке №{deal_id}</b>\n{escape(d['name'])}\n\n"
                f"{qty} шт.: куплено по ${d['buy']:.2f}, продано по ${net:.2f}\n"
                f"Получено всего: ${net * qty:.2f}\n"
                f"Итог: <b>{money(profit)}</b> ({percent(net / d['buy'] - 1)})"
                + (f"\n\nОсталось продать: <b>{left} шт.</b>" if left else ""))

    def add(self, route, name, qty, price):
        if route not in TITLES or price <= 0:
            raise ValueError
        deal = self.journal.add_deal(route, name, price, qty=qty)
        return (f"<b>Сделка №{deal} записана</b>\n{escape(name)}\n\n"
                f"{qty} шт. по ${price:.2f}\nВсего потрачено: <b>${qty * price:.2f}</b>\n\n"
                "Когда продашь, открой «Мои сделки» и нажми «Продал».",
                [[{"text": "↩️ Ошибся, убрать запись", "callback_data": f"undo:{deal}"}]])

    def answer(self, text):
        """The numbers the bot has just asked for."""
        action, target = self.waiting
        if action == "sold":
            reply = self.sell(target, text)
        else:
            s = self.journal.signal(target)
            reply = self.add(s.route, s.name, *qty_and_price(text))
        self.waiting = None
        return reply

    def press(self, data):
        """Inline button. Returns text, or (text, button rows)."""
        action, _, arg = data.partition(":")
        arg, _, qty = arg.partition(":")
        target = int(arg)
        if action == "more" and qty in TITLES:
            return self.search(qty, target)
        if action == "buy":
            return self.buy(target)
        if action == "report":
            return self.report(target)
        if action == "took":
            s = self.journal.signal(target)
            if not s:
                return "Сигнал не найден. Запусти поиск ещё раз."
            self.waiting = ("took", target)
            return (f"<b>{escape(s.name)}</b>\n\n"
                    "Отправь <b>количество и цену за штуку</b> через пробел:\n"
                    f"<code>3 {s.buy:.2f}</code>\n\n"
                    f"Если взял по ${s.buy:.2f}, просто выбери количество:",
                    [[{"text": f"{n} шт.", "callback_data": f"same:{target}:{n}"}
                      for n in (1, 2, 3, 5, 10)]])
        if action == "same":
            # Only while the question is open, so a second tap can't add a duplicate.
            if self.waiting != ("took", target):
                return "Уже записано. Смотри «Мои сделки»."
            return self.answer(f"{qty or 1} {self.journal.signal(target).buy}")
        if action == "sold":
            d = self.journal.open_deal(target)
            if not d:
                return "Эта сделка уже закрыта."
            self.waiting = ("sold", target)
            head = f"<b>Сделка №{target}</b>\n{escape(d['name'])}\n\n"
            if d["qty"] == 1:
                return head + "Сколько пришло на руки? Отправь число, например 4.20"
            return (head + f"В наличии: {d['qty']} шт.\n"
                    "Отправь <b>сколько продал и сколько пришло за штуку</b> через пробел:\n"
                    f"<code>{d['qty']} 4.20</code>")
        if action == "undo":
            if not self.journal.open_deal(target):
                return "Эта сделка уже закрыта."
            self.journal.set_status(target, "cancelled")
            return f"Запись №{target} убрана."
        return HELP

    def command(self, text):
        """Text message. Returns text, or (text, button rows)."""
        text = text.strip()
        if self.waiting and not text.startswith("/") and text not in PANEL:
            try:
                return self.answer(text)
            except ValueError:
                return ("Не понял. Отправь количество и цену за штуку через пробел, "
                        "например <code>3 1.63</code>")
        self.waiting = None
        cmd, _, rest = PANEL.get(text, text).partition(" ")
        cmd = cmd.split("@")[0]
        try:
            if cmd in ("/steam_lis", "/lis_steam"):
                return self.search(cmd[1:])
            if cmd == "/report":
                if not rest:
                    return ("За какой срок проверить сигналы?", [[
                        {"text": label, "callback_data": f"report:{days}"}
                        for label, days in (("1 день", 1), ("3 дня", 3), ("7 дней", 7))]])
                days = int(rest)
                if not 0 <= days <= 3650:
                    raise ValueError
                return self.report(days)
            if cmd == "/deals":
                listing = self.deals()
                return listing, [
                    [{"text": f"💵 Продал №{d['id']}", "callback_data": f"sold:{d['id']}"}]
                    for d in self.journal.active() if d["status"] == "open"]
            if cmd == "/stats":
                return self.stats()
            if cmd == "/balance":
                return f"${self.lis.balance():.2f}" if self.lis else "LIS_API_KEY не задан."
            if cmd == "/add":
                route, price, name = rest.split(maxsplit=2)
                return self.add(route, name, 1, numbers(price)[0])
            if cmd == "/sold":
                deal_id, text = rest.split(maxsplit=1)
                return self.sell(int(deal_id), text)
        except (ValueError, IndexError):
            return "Не понял команду.\n\n" + HELP
        except (LisError, LisUnknown) as e:
            return f"Ошибка LIS: {escape(str(e))}"
        return HELP

    def handle(self, update):
        query = update.get("callback_query")
        message = query.get("message") if query else update.get("message")
        sender = (query or message or {}).get("from", {}).get("id")
        if not self.chat_id:  # first launch: tell the owner which id to configure
            if message and message["chat"]["type"] == "private":
                self.tg("sendMessage", chat_id=sender, text=f"Твой TELEGRAM_CHAT_ID: {sender}")
            return
        # Only the owner, in the private chat with the bot.
        if not message or {str(message["chat"]["id"]), str(sender)} != {self.chat_id}:
            return
        if query:
            self.tg("answerCallbackQuery", callback_query_id=query["id"])
            try:
                reply = self.press(query["data"])
            except (LisError, LisUnknown) as e:
                reply = f"Ошибка LIS: {escape(str(e))}"
        else:
            reply = self.command(message.get("text", ""))
        if isinstance(reply, tuple):
            self.send(*reply)
        elif reply:
            self.send(reply)

    def run(self, interval):
        self.setup()
        offset, next_scan = 0, 0
        while True:
            try:
                if self.chat_id and time.time() >= next_scan:
                    next_scan = time.time() + interval
                    self.notify()
                for update in self.tg("getUpdates", offset=offset, timeout=50):
                    offset = update["update_id"] + 1
                    self.handle(update)
            except (ConnectionError, requests.RequestException, ValueError) as e:
                print("error:", e, flush=True)
                time.sleep(5)


def main():
    load_dotenv()
    env = os.environ
    key = env.get("LIS_API_KEY")
    lis = key and LisClient(key, env.get("STEAM_PARTNER", ""), env.get("STEAM_TRADE_TOKEN", ""))
    # Railway sets RAILWAY_VOLUME_MOUNT_PATH when a volume is attached.
    db = env.get("ARB_DB") or os.path.join(
        env.get("RAILWAY_VOLUME_MOUNT_PATH", ""), "skin_arbitrage.db")
    Bot(Config.from_env(), Journal(db), lis,
        env["TELEGRAM_BOT_TOKEN"].strip(), env.get("TELEGRAM_CHAT_ID", "").strip(),
        ).run(int(env.get("SCAN_INTERVAL", 1800)))


if __name__ == "__main__":
    main()
