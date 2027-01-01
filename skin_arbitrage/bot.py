"""Telegram bot. Run from the repository root: python -m skin_arbitrage.bot"""
import json
import math
import os
import re
import time
from dataclasses import dataclass, replace
from html import escape
from pathlib import Path
from urllib.parse import quote

import requests
from dotenv import load_dotenv

from .card import (GOLD, MUTED, RED, WHITE, plural, render, render_plan, render_sold,
                   render_total)
from .journal import Journal
from .marketplace import MarketClient, MarketError, MarketUnknown
from .market import (MARKET_STEAM, PLACES, STEAM_MARKET, Lot, Plan, PriceCache, current_net,
                     find_signals, market_url, pick, split_name)

TITLES = {
    MARKET_STEAM: "Market.CSGO → Steam · плюс на кошелёк Steam",
    STEAM_MARKET: "Steam → Market.CSGO · плюс деньгами",
}
COMMANDS = {
    "plan": "Что купить на весь баланс",
    "circle": "Лучшие пары туда и обратно",
    "steam_market": "Купить в Steam, продать на Market.CSGO",
    "market_steam": "Купить на Market.CSGO, продать в Steam",
    "deals": "Мои деньги и открытые сделки",
    "selling": "Что выставлено на Market.CSGO",
    "stats": "Моя прибыль",
    "report": "Проверить старые сигналы без денег",
    "settings": "Баланс, комиссия, уведомления",
    "help": "Как всем пользоваться",
}
PAGE = 10  # cards per search, circles per message
PUSH = 3  # deals sent without asking, per scan
PLAN_ROI = 0.03  # profit of a whole circle worth a message without asking
LOTS = 3, 4  # different skins in the two steps of a plan: more is too much manual work
LOCK_DAYS = 8  # 7 days, rounded up by Steam to its daily reset
STALE_HOURS = 24
SALES_CHECK = 120  # seconds between looks for sold skins
SITE = "https://market.csgo.com/ru/"
COVER = Path(__file__).parent / "assets" / "cover.jpg"
NO_KEY = ("Для этого нужен ключ Market.CSGO.\n\nСоздай его на market.csgo.com в разделе API и "
          "впиши в Railway → Variables → <code>MARKET_API_KEY</code>. В чат ключ не отправляй.")
PANEL = {  # buttons at the bottom of the chat
    "💎 План": "/plan",
    "🔄 Полный круг": "/circle",
    "🟡 Steam → Market": "/steam_market",
    "🔵 Market → Steam": "/market_steam",
    "📂 Мои сделки": "/deals",
    "🏷 На продаже": "/selling",
    "📊 Прибыль": "/stats",
    "⚙️ Настройки": "/settings",
}
OLD = {  # buttons and commands that may still be in the chat
    "🟡 Steam → LIS": "/steam_market", "/steam_lis": "/steam_market",
    "🔵 LIS → Steam": "/market_steam", "/lis_steam": "/market_steam",
    "🧪 Проверка": "/report",
}
QUESTIONS = {
    "steam": "Сколько денег свободно в Steam? Отправь сумму в долларах, например <code>35</code>",
    "market": ("Сколько денег свободно на Market.CSGO? Отправь сумму в долларах, "
               "например <code>0</code>"),
    "fee": ("<b>Комиссия Market.CSGO</b>\n\nСколько процентов площадка берёт с продажи? "
            "Отправь число, например <code>5</code>"),
    "roi": "С какого плюса показывать сделки? Отправь процент, например <code>5</code>",
}
HELP = """<b>Как пользоваться</b>

1. Нажми <b>💎 План</b>: покажу, что и сколько купить на твой баланс
2. Купи скин в Steam и нажми под планом <b>«Купил»</b>
3. Через неделю напишу, что скин можно продавать
4. Когда деньги придут, покажу, что купить на обратный путь

<b>Остальные кнопки</b>

🔄 Полный круг: лучшие пары «туда и обратно»
🟡 🔵 Поиск сделок в одну сторону
📂 Мои сделки: сколько денег и где они
🏷 На продаже: что выставлено и не дешевле ли у других
📊 Прибыль: сколько заработано
⚙️ Настройки: баланс, комиссия, уведомления"""


def numbers(text):
    """'3 1.63', '3 шт по 1,63', '3 x $1.63' -> [3.0, 1.63]"""
    return [float(n.replace(",", ".")) for n in re.findall(r"\d+(?:[.,]\d+)?", text)]


def qty_and_price(text):
    qty, price = numbers(text)
    if qty != int(qty) or not 1 <= qty <= 1000 or price >= 1e6:
        raise ValueError
    return int(qty), price


def steam_url(name):
    return "https://steamcommunity.com/market/listings/730/" + quote(name)


def link(url, text):
    return f'<a href="{escape(url)}">{escape(text)}</a>' if url else escape(text)


def money(value):
    return f"{'+' if value >= 0 else '−'}${abs(value):.2f}"


def percent(value):
    return f"{'+' if value >= 0 else '−'}{abs(value):.1%}"


@dataclass
class Config:
    market_fee: float = 0.05
    min_roi: float = 0.05
    max_roi: float = 0.60
    min_price: float = 1.0
    max_price: float = 50.0  # replaced by the free money, see Bot.find
    steam_money: float = 35.0  # free money; deals written down later change it
    market_money: float = 0.0
    min_count: int = 5
    min_sales: int = 8  # real sales per week
    max_volatility: float = 1.15
    daily_limit: float = 50.0
    routes: str = STEAM_MARKET  # comma-separated
    live_buy: bool = False

    @classmethod
    def from_env(cls):
        env = os.environ
        values = {
            k: type(default)(env[k.upper()])
            for k, default in vars(cls()).items()
            if k != "live_buy" and env.get(k.upper())
        }
        # Names from before Market.CSGO replaced LIS-SKINS.
        if "routes" in values:
            values["routes"] = values["routes"].replace("lis", "market")
        return cls(**values, live_buy=env.get("LIVE_BUY") == "1")


class Bot:
    def __init__(self, cfg, journal, market, token, chat_id, prices=None):
        self.cfg, self.journal, self.market = cfg, journal, market
        self.waiting = None  # ("took", signal id), ("sold" or "list", deal id), or a key of QUESTIONS
        self.prices = prices or PriceCache()
        self.load_settings()
        self.api, self.chat_id = f"https://api.telegram.org/bot{token}/", str(chat_id)

    def tg(self, method, files=None, **params):
        # Exceptions from requests contain the URL, and so the token: hide them.
        try:
            body = {"data": params, "files": files} if files else {"json": params}
            r = requests.post(self.api + method, timeout=70, **body)
            data = r.json()
        except (requests.RequestException, ValueError) as e:
            raise ConnectionError(f"Telegram: {type(e).__name__}") from None
        wait = (data.get("parameters") or {}).get("retry_after", 0)
        if 0 < wait <= 60:  # too many messages at once
            time.sleep(wait)
            return self.tg(method, files, **params)
        if not data.get("ok"):
            raise ConnectionError(f"Telegram: {data.get('description')}")
        return data["result"]

    def send(self, text, buttons=None):
        params = {"chat_id": self.chat_id, "text": text, "parse_mode": "HTML",
                  "link_preview_options": {"is_disabled": True}}
        params["reply_markup"] = {"inline_keyboard": buttons} if buttons else self.panel()
        self.tg("sendMessage", **params)

    @staticmethod
    def panel():
        keys = list(PANEL)
        return {"keyboard": [keys[i:i + 2] for i in range(0, len(keys), 2)],
                "resize_keyboard": True, "is_persistent": True}

    def money(self):
        """Free money in Steam and on Market.CSGO, by the written down deals."""
        saved = self.journal.settings()
        return (self.journal.money(self.cfg.steam_money, saved.get("steam_money_at", ""),
                                   STEAM_MARKET, MARKET_STEAM),
                self.journal.money(self.cfg.market_money, saved.get("market_money_at", ""),
                                   MARKET_STEAM, STEAM_MARKET))

    def capital(self):
        return sum(self.money()) + sum(d["qty"] * d["buy"] for d in self.journal.active())

    def caption(self, s):
        # Above this price the deal drops below MIN_ROI, or the circle stops paying.
        other = self.gain() if s.route == STEAM_MARKET else 1
        floor = 0 if other > 1 else self.cfg.min_roi
        limit = s.sell_net * other / (1 + floor)
        weapon, finish, wear = split_name(s.name)
        title = f"{weapon} | {finish}" if weapon else finish
        free = self.money()[0 if s.route == STEAM_MARKET else 1]
        qty = min(int(free / s.buy), s.max_qty)
        advice = f"✅ Бери, если цена до <b>${limit:.2f}</b>\n" + (
            f"📦 Количество: до <b>{qty} шт.</b>" if qty else
            "💤 Свободных денег на этой стороне пока нет")
        if s.route == STEAM_MARKET and s.roi < 0:
            advice += (f"\n🔄 Здесь {percent(s.roi)}, но обратная сделка даёт "
                       f"≈ {percent(other - 1)}")
        return (f"<b>{escape(title)}</b>" + (f"\n{escape(wear)}" if wear else "")
                + f"\n\n<blockquote>{advice}</blockquote>")

    def send_card(self, signal, buttons):
        circle = (1 + signal.roi) * self.gain() - 1
        self.send_photo(render(signal, circle), self.caption(signal), buttons)

    def send_photo(self, image, caption, buttons):
        if len(re.sub("<[^>]+>", "", caption)) > 1000:  # Telegram allows 1024 characters
            self.send_photo(image, "", [])
            return self.send(caption, buttons)
        markup = {"inline_keyboard": buttons} if buttons else self.panel()
        self.tg("sendPhoto", files={"photo": ("card.jpg", image, "image/jpeg")},
                chat_id=self.chat_id, caption=caption, parse_mode="HTML",
                reply_markup=json.dumps(markup))

    def setup(self):
        """Command menu and profile texts; cosmetic, so failures are ignored."""
        try:
            self.tg("setMyCommands", commands=[
                {"command": c, "description": t} for c, t in COMMANDS.items()])
            self.tg("setMyShortDescription",
                    short_description="Сделки со скинами CS2 между Steam и Market.CSGO")
            self.tg("setMyDescription", description=(
                "Сравниваю цены скинов CS2 в Steam и на Market.CSGO, считаю комиссии "
                "и присылаю сделки, где по расчёту остаётся плюс."))
        except ConnectionError as e:
            print("setup:", e, flush=True)

    def send_signal(self, s):
        signal_id = self.journal.add_signal(s)
        links = [{"text": "Steam", "url": steam_url(s.name)},
                 {"text": "Market.CSGO", "url": market_url(s.name)}]
        if s.route == MARKET_STEAM:
            links.reverse()  # the place to buy comes first
        actions = [{"text": "✅ Купил", "callback_data": f"took:{signal_id}"}]
        if s.route == MARKET_STEAM and self.market and self.cfg.live_buy:
            actions = [{"text": f"Купить ≤ ${s.buy:.2f}", "callback_data": f"buy:{signal_id}"}]
        actions.append({"text": "🙈 Скрыть", "callback_data": f"hide:{signal_id}"})
        self.send_card(s, [links, actions])

    def find(self, route, min_roi=None, limit=None):
        """Deals one way that the money is enough for, best first."""
        cfg = replace(self.cfg, routes=route, max_price=self.capital() if limit is None else limit,
                      min_roi=self.cfg.min_roi if min_roi is None else min_roi)
        hidden = self.journal.hidden()
        return [s for s in find_signals(self.prices(), cfg) if s.name not in hidden]

    def gain(self):
        """What a dollar on Market.CSGO turns into after the way back, if all
        the money goes there: the best deals alone would promise too much."""
        capital = self.capital()
        lots = pick(self.find(MARKET_STEAM), capital, LOTS[1])
        return 1 + sum(x.income - x.cost for x in lots) / capital if lots else 1

    def outward(self, floor=0):
        """Deals Steam -> Market.CSGO for the free money. This step usually
        loses a little, which is fine as long as the whole circle pays."""
        gain = self.gain()
        return [s for s in self.find(STEAM_MARKET, -0.9, self.money()[0])
                if s.roi >= self.cfg.min_roi or (1 + s.roi) * gain - 1 > floor]

    def plan(self):
        """The best use of all free money."""
        steam, market = self.money()
        out = pick(self.outward(), steam, LOTS[0], self.gain())
        cash = market + sum(x.income for x in out)
        plan = Plan(steam, market, out, pick(self.find(MARKET_STEAM, limit=cash), cash, LOTS[1]))
        # Steps that end in a loss are not offered.
        return plan if plan.profit > 0 else Plan(steam, market, (), pick(
            self.find(MARKET_STEAM, limit=market), market, LOTS[1]))

    def lot_line(self, lot, url):
        s = lot.signal
        return f"{lot.qty} × {link(url(s.name), s.name)} по ${s.buy:.2f}"

    def send_plan(self):
        """Sends the plan; returns a text instead if there is nothing to buy."""
        self.tg("sendChatAction", chat_id=self.chat_id, action="upload_photo")
        plan = self.plan()
        if not plan.out and not plan.back:
            return self.nothing_to_buy(plan)
        now, where, url = ((plan.out, "Steam", steam_url) if plan.out else
                           (plan.back, "Market.CSGO", market_url))
        text = f"<b>Купи сейчас · {where}</b>\n" + "\n".join(self.lot_line(x, url) for x in now)
        if plan.out and plan.back:
            text += ("\n\n<b>Потом · Market.CSGO</b>\n"
                     + "\n".join(self.lot_line(x, market_url) for x in plan.back)
                     + "\n<i>Цены изменятся, этот шаг пересчитаю, когда придут деньги.</i>")
        text += (f"\n\n<blockquote>${plan.start:.2f} → ≈ ${plan.end:.2f}, плюс "
                 f"<b>${plan.profit:.2f}</b>")
        if plan.out:
            text += ("\n⏳ Весь круг: около 3–4 недель\n💵 Можно остановиться после шага 1: "
                     f"на Market.CSGO будет ≈ ${plan.cash:.2f}, "
                     "их можно вывести за вычетом комиссии за вывод")
        text += "</blockquote>"
        rows = []
        for lot in now:
            signal_id = self.journal.add_signal(lot.signal)
            finish = split_name(lot.signal.name)[1][:22]
            rows.append([{"text": f"🛒 {finish}", "url": url(lot.signal.name)},
                         {"text": f"✅ Купил {lot.qty} шт.", "callback_data": f"took:{signal_id}:{lot.qty}"}])
        rows.append([{"text": "✏️ Изменить баланс", "callback_data": "set:steam"}])
        self.send_photo(render_plan(plan, "План на баланс"), text, rows)
        return self.stale_note()

    def nothing_to_buy(self, plan):
        text = ("<b>Сейчас покупать нечего</b>\n\n"
                f"Свободно в Steam: <b>${plan.steam:.2f}</b>\n"
                f"Свободно на Market.CSGO: <b>${plan.market:.2f}</b>")
        locked = [d for d in self.journal.active() if d["age"] < LOCK_DAYS]
        if locked:
            days = math.ceil(min(LOCK_DAYS - d["age"] for d in locked))
            text += f"\n\n🔒 Ближайший скин разблокируется примерно через {days} дн."
        elif plan.start >= self.cfg.min_price:
            text += "\n\nВыгодных сделок на эту сумму нет. Напишу, когда появятся."
        return text, [[{"text": "✏️ Баланс Steam", "callback_data": "set:steam"},
                       {"text": "✏️ Баланс Market", "callback_data": "set:market"}]]

    def stale_note(self):
        age = self.prices().steam_age
        return (f"⚠️ Цены Steam устарели на {age:.0f} ч. Обязательно сверяй перед покупкой."
                if age > STALE_HOURS else None)

    def circles(self):
        """Pairs that end in profit, best first, every skin at most once."""
        steam, options = self.money()[0], []
        back = self.find(MARKET_STEAM)[:30]
        for a in self.find(STEAM_MARKET, -0.9, steam)[:30]:
            first = Lot(a, min(int(steam / a.buy), a.max_qty))
            for b in back:
                qty = min(int(first.income / b.buy), b.max_qty)
                if qty:
                    options.append(Plan(first.cost, 0, (first,), (Lot(b, qty),)))
        best, used = [], set()
        for c in sorted(options, key=lambda c: c.profit, reverse=True):
            names = {c.out[0].signal.name, c.back[0].signal.name}
            if c.profit >= 0.01 and not names & used:
                best.append(c)
                used |= names
        return best[:PAGE]

    def send_circle(self, c):
        a, b = c.out[0], c.back[0]
        text = (f"<b>Круг на ${c.start:.2f}: плюс ${c.profit:.2f}</b>\n\n"
                f"<b>1.</b> Купить в Steam, продать на Market.CSGO\n{self.lot_line(a, steam_url)}\n\n"
                f"<b>2.</b> Купить на Market.CSGO, продать в Steam\n{self.lot_line(b, market_url)}\n\n"
                f"<blockquote>Ещё в плюсе, если шаг 1 не дороже "
                f"<b>${a.signal.buy + c.profit / a.qty:.2f}</b> за штуку</blockquote>")
        first, second = self.journal.add_signal(a.signal), self.journal.add_signal(b.signal)
        self.send_photo(render_plan(c, "Полный круг"), text, [
            [{"text": "🛒 Шаг 1: Steam", "url": steam_url(a.signal.name)},
             {"text": "🛒 Шаг 2: Market", "url": market_url(b.signal.name)}],
            [{"text": "✅ Купил шаг 1", "callback_data": f"took:{first}:{a.qty}"},
             {"text": "✅ Купил шаг 2", "callback_data": f"took:{second}:{b.qty}"}]])

    def circle(self):
        """Sends a card for every paying circle and returns the summary."""
        self.tg("sendChatAction", chat_id=self.chat_id, action="upload_photo")
        circles = self.circles()
        for c in circles:
            self.send_circle(c)
        if not circles:
            return ("<b>Кругов в плюс сейчас нет</b>\n\n"
                    f"Свободно в Steam: ${self.money()[0]:.2f}. Напишу, когда появятся.")
        text = (f"<b>{plural(len(circles), 'круг', 'круга', 'кругов')} в плюс</b>\n\n"
                "Каждый рассчитан отдельно на твой свободный баланс. Чтобы разложить деньги "
                "сразу на несколько скинов, нажми «💎 План».")
        return text + ("\n\n" + self.stale_note() if self.stale_note() else "")

    def once_a_day(self, key):
        last = float(self.journal.settings().get(key, 0))
        if time.time() - last < 24 * 3600:
            return False
        self.journal.set_setting(key, time.time())
        return True

    def notify_plan(self):
        """Once a day, if free money can work with enough profit."""
        plan = self.plan()
        used = sum(x.cost for x in plan.out or plan.back)
        if (used and plan.profit / used >= PLAN_ROI
                and self.prices().steam_age <= STALE_HOURS and self.once_a_day("plan_sent_at")):
            self.send_plan()

    def notify_undercut(self):
        """Once a day, if somebody sells the same skins cheaper."""
        if self.market:
            text, rows = self.selling()
            if rows and self.once_a_day("undercut_sent_at"):
                self.send(text, rows)

    def notify(self):
        """Periodic scan of cfg.routes: only deals not shown in the last day."""
        if self.prices().steam_age > STALE_HOURS:
            return
        found = []
        if STEAM_MARKET in self.cfg.routes:
            found += self.outward(PLAN_ROI)
        if MARKET_STEAM in self.cfg.routes:
            found += self.find(MARKET_STEAM, limit=self.money()[1])
        for s in [s for s in found if not self.journal.recently_sent(s)][:PUSH]:
            self.send_signal(s)

    def search(self, route, offset=0):
        self.tg("sendChatAction", chat_id=self.chat_id, action="upload_photo")
        steam, market = self.money()
        found = self.outward() if route == STEAM_MARKET else self.find(route)
        page = found[offset:offset + PAGE]
        free = (f"Свободно в Steam: ${steam:.2f}" if route == STEAM_MARKET else
                f"Свободно на Market.CSGO: ${market:.2f}")
        if not page:
            return f"<b>{TITLES[route]}</b>\n\n" + (
                "Больше сделок нет." if offset else f"Сделок в плюс сейчас нет.\n{free}")
        for s in page:
            self.send_signal(s)
        end = offset + len(page)
        text = f"<b>{TITLES[route]}</b>\n\nПоказаны {offset + 1}–{end} из {len(found)}.\n{free}"
        if route == MARKET_STEAM:
            text += "\n\nДеньги от продажи останутся на балансе Steam, вывести их нельзя."
        text += "\n\n" + self.stale_note() if self.stale_note() else ""
        more = [[{"text": "➡️ Ещё", "callback_data": f"more:{end}:{route}"}]]
        return text, more if end < len(found) else []

    def buy(self, signal_id):
        s = self.journal.signal(signal_id)
        if not s or s.route != MARKET_STEAM or not self.market:
            return "Сигнал не найден."
        price = self.market.cheapest(s.name)
        if not price or price > s.buy:
            return f"{escape(s.name)}: по ${s.buy:.2f} уже нет."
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
            self.market.buy(s.name, price, custom_id)
        except MarketError as e:
            self.journal.set_status(deal, "cancelled")
            return f"Market.CSGO отказал: {escape(str(e))}"
        except MarketUnknown as e:
            return (f"Сделка №{deal}: ответ не получен ({e}). Повторно не покупаю, "
                    "проверь через /deals.")
        self.journal.set_status(deal, "open")
        return (f"Сделка №{deal}: куплено {escape(s.name)} за ${price:.2f}. Прими обмен в Steam, "
                "продать можно после 7 дней защиты обмена.")

    def deals(self):
        lines, worth = [], 0
        try:
            prices = self.prices()
        except (requests.RequestException, ValueError):
            prices = None
        for d in self.journal.active():
            net = prices and current_net(d["route"], d["name"], prices, self.cfg)
            worth += d["qty"] * (net or d["buy"])
            days = math.ceil(LOCK_DAYS - d["age"])
            note = f"\n    🔒 ещё примерно {days} дн." if days > 0 else "\n    🔓 можно продавать"
            if prices:
                note += "\n    " + self.value(d, prices).replace("\n", "\n    ")
            if d["custom_id"] and self.market:
                try:
                    purchase = self.market.purchase(d["custom_id"])
                except (MarketError, MarketUnknown) as e:
                    note += f"\n    статус покупки неизвестен: {escape(str(e))}"
                else:
                    failed = str(purchase["stage"]) == "5"
                    self.journal.set_status(d["id"], "cancelled" if failed else "open")
                    note += "\n    " + {"1": "ждём обмен от продавца", "2": "скин передан",
                                        "5": "покупка отменена, деньги вернутся на Market.CSGO",
                                        }.get(str(purchase["stage"]), "статус неизвестен")
            where = PLACES[d["route"]][0]
            lines.append(f"<b>№{d['id']}  {escape(d['name'])}</b>\n"
                         f"    {d['qty']} шт. по ${d['buy']:.2f} {where}, "
                         f"всего ${d['qty'] * d['buy']:.2f}{note}")
        steam, market = self.money()
        names = [d["name"] for d in self.journal.active()]
        self.send_photo(render_total(
            "Мои деньги", f"${steam + market + worth:.2f}",
            "скины посчитаны по сегодняшним ценам" if lines else "всё свободно, скинов пока нет",
            (("Свободно в Steam", f"${steam:.2f}", WHITE),
             ("Свободно на Market.CSGO", f"${market:.2f}", WHITE),
             ("В скинах", f"${worth:.2f}", GOLD if worth else MUTED)), names), "", [])
        if not lines:
            return "Открытых сделок нет. Нажми «💎 План», покажу, что купить."
        text = "<b>Открытые сделки</b>\n\n"
        for n, line in enumerate(lines):
            if len(text) + len(line) > 3800:  # Telegram allows 4096 characters
                return text + f"…и ещё {len(lines) - n}"
            text += line + "\n\n"
        return text.rstrip()

    def stats(self):
        check = [[{"text": "🧪 Проверить старые сигналы", "callback_data": "report:7"}]]
        rows = self.journal.stats()
        if not rows:
            return ("<b>Закрытых сделок ещё нет</b>\n\nПока можно проверить, были бы в плюсе мои "
                    "старые сигналы.", check)
        profit = sum(r["sell"] - r["buy"] for r in rows)
        spent = sum(r["buy"] for r in rows)
        lines = [("Steam → Market" if r["route"] == STEAM_MARKET else "Market → Steam",
                  money(r["sell"] - r["buy"]), GOLD if r["sell"] >= r["buy"] else RED) for r in rows]
        lines += [("Потрачено", f"${spent:.2f}", WHITE),
                  ("Получено", f"${spent + profit:.2f}", WHITE)]
        sold = plural(sum(r["n"] for r in rows), "скин продан", "скина продано", "скинов продано")
        self.send_photo(render_total("Прибыль", money(profit), f"{percent(profit / spent)}, {sold}",
                                     lines, good=profit >= 0), "", [])
        return "Учтены только закрытые сделки.", check

    def report(self, days):
        """Paper trading: value past signals at today's prices."""
        rows = self.journal.old_signals(days)
        if not rows:
            return f"Сигналов старше {days} дн. пока нет."
        prices = self.prices()
        parts = []
        for route, title in TITLES.items():
            group = [r for r in rows if r["route"] == route]
            values = [(r["buy"], current_net(route, r["name"], prices, self.cfg)) for r in group]
            priced = [(buy, net) for buy, net in values if net is not None]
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

    def value(self, d, prices):
        """What the items of a deal would bring now."""
        net = current_net(d["route"], d["name"], prices, self.cfg)
        if net is None:
            return "Сейчас цены нет"
        text = (f"Сейчас {PLACES[d['route']][1]} ≈ ${net:.2f} за шт. "
                f"({money((net - d['buy']) * d['qty'])})")
        back = current_net(MARKET_STEAM, d["name"], prices, self.cfg)
        if d["route"] == STEAM_MARKET and back and back > net:
            text += f"\nОбратно в Steam ≈ ${back:.2f} за шт. на баланс"
        return text

    def remind(self):
        for d in self.journal.unlocked(LOCK_DAYS):
            self.send(f"🔓 <b>Пора продавать: сделка №{d['id']}</b>\n{escape(d['name'])}\n"
                      f"{d['qty']} шт., куплено по ${d['buy']:.2f}\n\n"
                      f"{self.value(d, self.prices())}\n\n"
                      "Блокировка должна была закончиться, проверь инвентарь Steam.",
                      [self.deal_buttons(d)])
            self.journal.set_reminded(d["id"])

    def deal_buttons(self, d):
        row = [{"text": f"💵 Продал №{d['id']}", "callback_data": f"sold:{d['id']}"}]
        if self.market and d["route"] == STEAM_MARKET:
            row.insert(0, {"text": f"🏷 Выставить №{d['id']}", "callback_data": f"list:{d['id']}"})
        return row

    def propose(self, deal_id):
        """Suggests a price for listing the skins of a deal."""
        d = self.journal.open_deal(deal_id)
        if not d:
            return "Эта сделка уже закрыта."
        if not self.market:
            return NO_KEY
        ready = self.market.inventory(d["name"])
        if not ready:
            self.market.update_inventory()
            return ("Market.CSGO пока не видит этот скин в инвентаре. Я попросил его обновить, "
                    "нажми ещё раз через минуту.\n\nЕсли не поможет: скин ещё под блокировкой, "
                    "уже выставлен или инвентарь Steam скрыт.")
        ask = self.market.cheapest(d["name"])
        if not ask:
            return "Сейчас этот скин никто не продаёт, сравнить цену не с чем. Выставь его на сайте."
        price = max(round(ask - 0.01, 2), 0.01)
        net = price * (1 - self.cfg.market_fee)
        self.waiting = ("list", deal_id)
        return (f"<b>{escape(d['name'])}</b>\n\nВыставлю: {min(len(ready), d['qty'])} шт.\n"
                f"Самый дешёвый сейчас: ${ask:.2f}\n"
                f"Предлагаю цену: <b>${price:.2f}</b>\n"
                f"На руки ≈ ${net:.2f} за шт. ({money(net - d['buy'])})\n\n"
                "Нажми кнопку или отправь свою цену числом.",
                [[{"text": f"Выставить по ${price:.2f}",
                   "callback_data": f"put:{deal_id}:{round(price * 1000)}"}]])

    def put_on_sale(self, deal_id, price):
        d = self.journal.open_deal(deal_id)
        if not d:
            return "Эта сделка уже закрыта."
        ask = self.market.cheapest(d["name"])
        if price <= 0 or ask and price < ask * 0.7:
            return (f"Не выставил: ${price:.2f} намного дешевле рынка (${ask or 0:.2f}). "
                    "Похоже на опечатку.")
        done, problem = 0, ""
        for asset in self.market.inventory(d["name"])[:d["qty"]]:
            try:
                self.market.sell(asset, price)
                done += 1
            except (MarketError, MarketUnknown) as e:
                problem = f"\n\n⚠️ Не всё получилось: {escape(str(e))}. Проверь «На продаже»."
                break
        return (f"<b>Выставлено: {done} шт. по ${price:.2f}</b>\n{escape(d['name'])}{problem}\n\n"
                "Покупатели видят скин, пока продажи на Market.CSGO включены. "
                "Когда его купят, я напишу.")

    def selling(self):
        """Skins on sale, with a button where somebody asks less."""
        if not self.market:
            return NO_KEY
        items, health = self.market.listed(), self.market.health()
        asks, lines, rows = self.prices().market, [], []
        mine, paid = {}, {d["name"]: d["buy"] for d in self.journal.active()}
        for item in items:  # never undercut yourself
            name = item["market_hash_name"]
            mine[name] = min(item["price"], mine.get(name, item["price"]))
        for item in items:
            name, price = item["market_hash_name"], item["price"]
            if str(item["status"]) == "2":
                lines.insert(0, f"⚡️ <b>{escape(name)}</b>\n    " + (
                    "передан, деньги придут после проверки" if item.get("settlement")
                    else "продан, отправь обмен"))
            elif str(item["status"]) == "1":
                line = f"<b>{escape(name)}</b>\n    ${price:.2f}"
                ask = asks.get(name, (None, 0))[0]
                if ask and ask < mine[name] - 0.001 and len(rows) < 10:
                    new = max(round(ask - 0.01, 2), 0.01)
                    line += f"\n    есть дешевле: ${ask:.2f}"
                    if name in paid:
                        net = new * (1 - self.cfg.market_fee)
                        line += f"\n    за ${new:.2f} получишь ${net:.2f}, покупал по ${paid[name]:.2f}"
                    rows.append([{"text": f"${price:.2f} → ${new:.2f}  {split_name(name)[1]}"[:60],
                                  "callback_data": f"cut:{item['item_id']}:{round(new * 1000)}"}])
                lines.append(line)
        text = "<b>На продаже</b>\n\n" + ("\n\n".join(lines[:30]) or "Пока ничего не выставлено.")
        for key, warning in (
            ("site_online", "Продажи выключены, покупатели не видят твои скины. "
                            "Включи их на сайте или в приложении Market.CSGO."),
            ("user_token", "На Market.CSGO не указана ссылка на обмен."),
            ("site_notmpban", "Market.CSGO временно отключил продажи: был непереданный скин."),
        ):
            if health.get(key) is False:
                text += f"\n\n⚠️ {warning}"
        return text, rows

    def check_sales(self):
        """Tells about sold skins; the trade has to be sent in time."""
        if not self.market:
            return
        for item in self.market.listed():
            if str(item["status"]) != "2" or item.get("settlement"):
                continue  # not sold, or the buyer already has the skin
            left, event = item.get("left"), f"sold:{item['item_id']}"
            late = isinstance(left, (int, float)) and 0 < left < 1800
            if late:
                event = f"late:{item['item_id']}"
            if self.journal.told(event):
                continue
            deal = next((d for d in self.journal.active() if d["status"] == "open"
                         and d["route"] == STEAM_MARKET and d["name"] == item["market_hash_name"]), None)
            net = item["price"] * (1 - self.cfg.market_fee)
            rows = [[{"text": "📤 Открыть Market.CSGO", "url": SITE}]]
            if deal:
                rows.append([{"text": "✅ Обмен прошёл, записать продажу", "callback_data":
                              f"done:{deal['id']}:{round(net * 1000)}:{item['item_id']}"}])
            text = ("⏰ <b>Скоро отменят! Отправь обмен</b>" if late else
                    "⚡️ <b>Скин купили, отправь обмен</b>") + f"\n{escape(item['market_hash_name'])}\n\n"
            if left:
                text += f"Осталось: <b>{left / 60:.0f} мин.</b>\n"
            text += ("Открой Market.CSGO, передай скин покупателю и подтверди обмен в приложении "
                     "Steam.\n\n<blockquote>Не успеешь – продажу отменят и начислят штраф.\n"
                     "Перед подтверждением сверь, что отдаёшь только этот скин.</blockquote>")
            self.send_photo(render_sold(item["market_hash_name"], item["price"], net,
                                        deal and deal["buy"]), text, rows)
            self.journal.set_told(event)

    def settings(self):
        steam, market = self.money()
        rows = [[{"text": "💰 Баланс Steam", "callback_data": "set:steam"},
                 {"text": "💰 Баланс Market", "callback_data": "set:market"}],
                [{"text": "💸 Комиссия", "callback_data": "set:fee"},
                 {"text": "📈 Мин. плюс", "callback_data": "set:roi"}]]
        rows.append([{"text": f"{'🔔' if route in self.cfg.routes else '🔕'} {label}",
                      "callback_data": f"set:{route}"} for route, label in (
            (STEAM_MARKET, "Steam → Market"), (MARKET_STEAM, "Market → Steam"))])
        hidden = len(self.journal.hidden())
        if hidden:
            rows.append([{"text": f"👁 Вернуть скрытые ({hidden})", "callback_data": "set:unhide"}])
        return (f"<b>Настройки</b>\n\nСвободно в Steam: <b>${steam:.2f}</b>\n"
                f"Свободно на Market.CSGO: <b>${market:.2f}</b>\n"
                f"Комиссия Market.CSGO: <b>{self.cfg.market_fee:.1%}</b>\n"
                f"Минимальный плюс: <b>{self.cfg.min_roi:.0%}</b>\n\n"
                "Баланс сам меняется, когда ты нажимаешь «Купил» и «Продал».\n"
                "🔔 – новые сделки приходят сами, 🔕 – только по кнопке.", rows)

    def change(self, key):
        if key in QUESTIONS:
            self.waiting = (key, 0)
            return QUESTIONS[key]
        if key == "unhide":
            self.journal.unhide_all()
        elif key in TITLES:
            on = {r for r in self.cfg.routes.split(",") if r} ^ {key}
            self.save("routes", ",".join(r for r in TITLES if r in on))
        return self.settings()

    def save(self, key, value):
        self.journal.set_setting(key, value)
        self.load_settings()

    def load_settings(self):
        """Values set in the chat win over environment variables."""
        saved = self.journal.settings()
        for key, value in saved.items():
            if hasattr(self.cfg, key):
                setattr(self.cfg, key, type(getattr(self.cfg, key))(value))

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
        elif action in QUESTIONS:
            number, = numbers(text)
            low, high = {"fee": (0, 49), "roi": (0.1, 50)}.get(action, (0, 100000))
            if not low <= number <= high:
                raise ValueError
            key = {"fee": "market_fee", "roi": "min_roi"}.get(action)
            if key:
                self.save(key, number / 100)
            else:
                self.journal.set_setting(f"{action}_money_at", self.journal.now())
                self.save(f"{action}_money", number)
            reply = self.settings()
        elif action == "list":
            price, = numbers(text)
            reply = self.put_on_sale(target, price)
        else:
            s = self.journal.signal(target)
            reply = self.add(s.route, s.name, *qty_and_price(text))
        self.waiting = None
        return reply

    def press(self, data):
        """Inline button. Returns text, or (text, button rows)."""
        action, _, arg = data.partition(":")
        if action == "set":
            return self.change(arg)
        arg, _, qty = arg.partition(":")
        target = int(arg)
        if action == "more" and qty in TITLES:
            return self.search(qty, target)
        if action == "buy":
            return self.buy(target)
        if action == "hide":
            s = self.journal.signal(target)
            if s:
                self.journal.hide(s.name)
            return "Скрыл, больше не покажу. Вернуть можно в «Настройках»."
        if action == "report":
            return self.report(target)
        if action == "took":
            s = self.journal.signal(target)
            if not s or s.route not in TITLES:
                return "Это старая карточка. Запусти поиск ещё раз."
            self.waiting = ("took", target)
            return (f"<b>{escape(s.name)}</b>\n\n"
                    "Отправь <b>количество и цену за штуку</b> через пробел:\n"
                    f"<code>{qty or 1} {s.buy:.2f}</code>\n\n"
                    f"Если взял по ${s.buy:.2f}, просто выбери количество:",
                    [[{"text": f"{n} шт.", "callback_data": f"same:{target}:{n}"}
                      for n in sorted({1, 2, 3, 5, int(qty or 1)})]])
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
        if action == "list":
            return self.propose(target)
        if action == "put":
            # Only while the question is open, so a second tap can't list more skins.
            if self.waiting != ("list", target):
                return "Уже выставлено или предложение устарело. Смотри «На продаже»."
            return self.answer(str(int(qty) / 1000))
        if action == "done":
            net, _, item_id = qty.partition(":")
            if self.journal.told(f"done:{item_id}"):
                return "Эта продажа уже записана."
            reply = self.sell(target, f"1 {int(net) / 1000:.2f}")
            self.journal.set_told(f"done:{item_id}")
            return reply
        if action == "cut":
            if not self.market:
                return NO_KEY
            self.market.set_price(target, int(qty) / 1000)
            return f"Новая цена: <b>${int(qty) / 1000:.2f}</b>"
        if action == "undo":
            if not self.journal.open_deal(target):
                return "Эта сделка уже закрыта."
            self.journal.set_status(target, "cancelled")
            return f"Запись №{target} убрана."
        return HELP

    def command(self, text):
        """Text message. Returns text, or (text, button rows)."""
        text = text.strip()
        if self.waiting and not text.startswith("/") and text not in PANEL | OLD:
            try:
                return self.answer(text)
            except ValueError:
                if self.waiting[0] in QUESTIONS:
                    return "Не понял.\n\n" + QUESTIONS[self.waiting[0]]
                if self.waiting[0] == "list":
                    return "Не понял. Отправь одну цену числом, например <code>4.20</code>"
                return ("Не понял. Отправь количество и цену за штуку через пробел, "
                        "например <code>3 1.63</code>")
        self.waiting = None
        text = PANEL.get(text) or OLD.get(text, text)
        cmd, _, rest = text.partition(" ")
        cmd = cmd.split("@")[0]
        try:
            if cmd == "/plan":
                return self.send_plan()
            if cmd == "/start" and COVER.exists():
                self.send_photo(COVER.read_bytes(), HELP, [])
                return None
            if cmd in ("/steam_market", "/market_steam"):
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
                    self.deal_buttons(d) for d in self.journal.active() if d["status"] == "open"]
            if cmd == "/circle":
                return self.circle()
            if cmd == "/settings":
                return self.settings()
            if cmd == "/stats":
                return self.stats()
            if cmd == "/balance":
                if not self.market:
                    return NO_KEY
                money_now, held, currency = self.market.balance()
                return (f"<b>Market.CSGO</b>\n\nДоступно: <b>${money_now:.2f}</b>\n"
                        f"Ждёт завершения обменов: ${held:.2f}\nВалюта на сайте: {currency}")
            if cmd == "/selling":
                return self.selling()
            if cmd == "/add":
                route, price, name = rest.split(maxsplit=2)
                return self.add(route, name, 1, numbers(price)[0])
            if cmd == "/sold":
                deal_id, text = rest.split(maxsplit=1)
                return self.sell(int(deal_id), text)
        except (ValueError, IndexError):
            return "Не понял команду.\n\n" + HELP
        except (MarketError, MarketUnknown) as e:
            return f"Ошибка Market.CSGO: {escape(str(e))}"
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
            try:
                self.tg("answerCallbackQuery", callback_query_id=query["id"])
            except ConnectionError:
                pass  # the tap is too old to acknowledge, but still valid
        try:
            reply = self.press(query["data"]) if query else self.command(message.get("text", ""))
        except (MarketError, MarketUnknown) as e:
            reply = f"Ошибка Market.CSGO: {escape(str(e))}"
        except requests.RequestException:
            reply = "Не удалось получить цены. Попробуй через пару минут."
        except ConnectionError:
            raise
        except Exception as e:
            print("error:", type(e).__name__, e, flush=True)
            reply = "Что-то пошло не так. Попробуй ещё раз, а если повторится – пришли Claude логи."
        if isinstance(reply, tuple):
            self.send(*reply)
        elif reply:
            self.send(reply)

    @staticmethod
    def attempt(job):
        """A failed job must not stop the others; it runs again next time."""
        try:
            job()
        except Exception as e:
            print(f"{job.__name__}:", type(e).__name__, e, flush=True)

    def run(self, interval):
        self.setup()
        offset, next_scan, next_sales = 0, 0, 0
        while True:
            try:
                if self.chat_id and time.time() >= next_sales:
                    next_sales = time.time() + SALES_CHECK
                    self.attempt(self.check_sales)
                if self.chat_id and time.time() >= next_scan:
                    next_scan = time.time() + interval
                    for job in (self.remind, self.notify_plan, self.notify_undercut, self.notify):
                        self.attempt(job)
                for update in self.tg("getUpdates", offset=offset, timeout=50):
                    offset = update["update_id"] + 1
                    self.handle(update)
            except Exception as e:  # the bot must outlive any single failure
                print("error:", type(e).__name__, e, flush=True)
                time.sleep(5)


def main():
    load_dotenv()
    env = os.environ
    key = env.get("MARKET_API_KEY", "").strip()
    market = MarketClient(key) if key else None
    # Railway sets RAILWAY_VOLUME_MOUNT_PATH when a volume is attached.
    db = env.get("ARB_DB") or os.path.join(
        env.get("RAILWAY_VOLUME_MOUNT_PATH", ""), "skin_arbitrage.db")
    Bot(Config.from_env(), Journal(db), market,
        env["TELEGRAM_BOT_TOKEN"].strip(), env.get("TELEGRAM_CHAT_ID", "").strip(),
        ).run(int(env.get("SCAN_INTERVAL", 1800)))


if __name__ == "__main__":
    main()
