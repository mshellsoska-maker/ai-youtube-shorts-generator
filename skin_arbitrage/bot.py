"""Telegram bot. Run from the repository root: python -m skin_arbitrage.bot"""
import os
import time
from dataclasses import dataclass
from urllib.parse import quote

import requests
from dotenv import load_dotenv

from .journal import Journal
from .lis import LisClient, LisError, LisUnknown
from .market import LIS_STEAM, STEAM_LIS, current_net, load_prices, scan

TITLES = {
    LIS_STEAM: "LIS → Steam (прибыль на кошельке Steam)",
    STEAM_LIS: "Steam → LIS (прибыль деньгами)",
}
HELP = """/scan – найти сделки сейчас
/report – проверка без денег: что стало с сигналами через 7 дней
/deals – открытые сделки
/add lis_steam 12.50 Название – записать ручную покупку
/add steam_lis 12.50 Название
/sold 3 14.20 – сделка №3 продана, на руки получено 14.20
/stats – прибыль
/balance – баланс LIS-SKINS"""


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
        self.scanner, self.prices = scanner, prices
        self.api, self.chat_id = f"https://api.telegram.org/bot{token}/", str(chat_id)

    def tg(self, method, **params):
        # Exceptions from requests contain the URL, and so the token: hide them.
        try:
            r = requests.post(self.api + method, json=params, timeout=70)
            data = r.json()
        except (requests.RequestException, ValueError) as e:
            raise ConnectionError(f"Telegram: {type(e).__name__}") from None
        if not data.get("ok"):
            raise ConnectionError(f"Telegram: {data.get('description')}")
        return data["result"]

    def send(self, text, buttons=None):
        params = {"chat_id": self.chat_id, "text": text}
        if buttons:
            params["reply_markup"] = {"inline_keyboard": [buttons]}
        self.tg("sendMessage", **params)

    def send_signals(self, only_new, limit=5):
        signals = self.scanner(self.cfg)
        sent = 0
        for route in TITLES:
            fresh = [s for s in signals if s.route == route
                     and not (only_new and self.journal.recently_sent(s))]
            for s in fresh[:limit]:
                steam = {"text": "Steam", "url":
                         "https://steamcommunity.com/market/listings/730/" + quote(s.name)}
                signal_id = self.journal.add_signal(s)
                buttons = [steam]
                if route == LIS_STEAM and self.lis:
                    buttons.append({"text": f"Купить ≤ ${s.buy:.2f}",
                                    "callback_data": f"buy:{signal_id}"})
                self.send(
                    f"{TITLES[route]}\n{s.name}\nКупить: ${s.buy:.2f}\n"
                    f"На руки после комиссии: ~${s.sell_net:.2f}\n"
                    f"Плюс: ~${s.profit:.2f} ({s.roi:.1%})\nНа LIS: {s.count} шт.", buttons)
                sent += 1
        return sent

    def buy(self, signal_id):
        s = self.journal.signal(signal_id)
        if not s or s.route != LIS_STEAM or not self.lis:
            return "Сигнал не найден."
        item = self.lis.cheapest(s.name)
        if not item or item["price"] > s.buy:
            return f"{s.name}: по ${s.buy:.2f} уже нет."
        price = item["price"]
        if price > self.cfg.max_price:
            return "Цена выше MAX_PRICE."
        if self.journal.spent_today() + price > self.cfg.daily_limit:
            return f"Дневной лимит ${self.cfg.daily_limit:.2f} исчерпан."
        if not self.cfg.live_buy:
            return f"ТЕСТ: купил бы {s.name} за ${price:.2f}. Для реальных покупок LIVE_BUY=1."

        # Written down before paying, so a crash or double tap can't buy twice.
        custom_id = f"arb-{signal_id}"
        deal = self.journal.add_deal(s.route, s.name, price, "pending", custom_id)
        if deal is None:
            return "По этому сигналу покупка уже была."
        try:
            self.lis.buy(item["id"], price, custom_id)
        except LisError as e:
            self.journal.set_status(deal, "cancelled")
            return f"LIS отказал: {e}"
        except LisUnknown as e:
            return (f"Сделка №{deal}: ответ не получен ({e}). Повторно не покупаю, "
                    "проверь через /deals.")
        self.journal.set_status(deal, "open")
        return (f"Сделка №{deal}: куплено {s.name} за ${price:.2f}. Прими обмен в Steam; "
                "продать можно после 7 дней защиты обмена.")

    def deals(self):
        lines = []
        for d in self.journal.active():
            note = ""
            if d["custom_id"] and self.lis:
                try:
                    purchase = self.lis.purchase(d["custom_id"])
                except (LisError, LisUnknown):
                    note = " [статус LIS недоступен]"
                else:
                    if purchase is None:
                        note = " [LIS не видит покупку, проверь в профиле]"
                    else:
                        skin = purchase["skins"][0]
                        returned = skin.get("return_reason")
                        self.journal.set_status(d["id"], "cancelled" if returned else "open")
                        note = f" [{'возврат: ' + returned if returned else skin['status']}]"
            lines.append(f"№{d['id']} {d['name']} – ${d['buy']:.2f}, {d['route']}{note}")
        return "\n".join(lines) or "Открытых сделок нет."

    def stats(self):
        rows = self.journal.stats()
        return "\n\n".join(
            f"{TITLES[r['route']]}\nСделок: {r['n']}\nПотрачено: ${r['buy']:.2f}\n"
            f"Получено: ${r['sell']:.2f}\nИтог: ${r['sell'] - r['buy']:+.2f} "
            f"({r['sell'] / r['buy'] - 1:+.1%})" for r in rows) or "Закрытых сделок ещё нет."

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
            text = f"{title}\nСигналов старше {days} дн.: {len(group)}"
            if priced:
                buy, net = (sum(x) for x in zip(*priced))
                wins = sum(n > b for b, n in priced)
                text += (f"\nВ плюсе сейчас: {wins} из {len(priced)}\n"
                         f"Итог, если купить все: ${net - buy:+.2f} ({net / buy - 1:+.1%})")
            if len(priced) < len(group):
                text += f"\nБез цены сейчас: {len(group) - len(priced)}"
            parts.append(text)
        return "\n\n".join(parts) + "\n\nЭто расчёт по ценам, не реальные продажи."

    def command(self, text):
        cmd, _, rest = text.strip().partition(" ")
        cmd = cmd.split("@")[0]
        try:
            if cmd == "/scan":
                return None if self.send_signals(only_new=False) else "Подходящих сделок нет."
            if cmd == "/report":
                days = int(rest or 7)
                if not 0 <= days <= 3650:
                    raise ValueError
                return self.report(days)
            if cmd == "/deals":
                return self.deals()
            if cmd == "/stats":
                return self.stats()
            if cmd == "/balance":
                return f"${self.lis.balance():.2f}" if self.lis else "LIS_API_KEY не задан."
            if cmd == "/add":
                route, price, name = rest.split(maxsplit=2)
                if route not in TITLES or not 0 < float(price) < 1e6:
                    raise ValueError
                return f"Сделка №{self.journal.add_deal(route, name, float(price))} записана."
            if cmd == "/sold":
                deal_id, net = rest.split()
                if not 0 <= float(net) < 1e6:
                    raise ValueError
                d = self.journal.close(int(deal_id), float(net))
                if not d:
                    return "Нет такой открытой сделки."
                profit = d["sell_net"] - d["buy"]
                return (f"Сделка №{d['id']} закрыта: {d['name']}\n"
                        f"Итог: ${profit:+.2f} ({profit / d['buy']:+.1%})")
        except ValueError:
            return "Не понял команду.\n\n" + HELP
        except (LisError, LisUnknown) as e:
            return f"Ошибка LIS: {e}"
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
                reply = self.buy(int(query["data"].removeprefix("buy:")))
            except (LisError, LisUnknown) as e:
                reply = f"Ошибка LIS: {e}"
        else:
            reply = self.command(message.get("text", ""))
        if reply:
            self.send(reply)

    def run(self, interval):
        offset, next_scan = 0, 0
        while True:
            try:
                if self.chat_id and time.time() >= next_scan:
                    next_scan = time.time() + interval
                    self.send_signals(only_new=True)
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
