import json
import sqlite3
import tempfile
import unittest
from unittest import mock

import requests

from skin_arbitrage.bot import Bot, Config
from skin_arbitrage import bot as bot_module, card
from skin_arbitrage.card import GOLD, render, render_plan, render_sold, render_total
from skin_arbitrage.journal import Journal
from skin_arbitrage.marketplace import MarketClient, MarketError, MarketUnknown
from skin_arbitrage.market import (MARKET_STEAM, STEAM_MARKET, Lot, Plan, Prices, Signal,
                                   find_signals, parse_sales, pick, split_name, steam_net)


def setUpModule():
    """No pictures from the network, and drawing is tested separately."""
    patches = [mock.patch.object(card, "skin_art", lambda name: (None, GOLD))] + [
        mock.patch.object(bot_module, name, lambda *a, **k: b"jpg")
        for name in ("render", "render_plan", "render_sold", "render_total")]
    for p in patches:
        p.start()
        unittest.addModuleCleanup(p.stop)


class FakeMarket:
    def __init__(self, price=10, error=None, assets=(), items=(), health=None):
        self.price, self.error, self.bought, self.info = price, error, [], None
        self.assets, self.items, self.status = list(assets), list(items), health or {}
        self.sold, self.repriced, self.refreshed = [], [], 0

    def cheapest(self, name):
        return self.price

    def buy(self, *args):
        self.bought.append(args)
        if self.error:
            raise self.error

    def purchase(self, custom_id):
        return self.info

    def inventory(self, name):
        return list(self.assets)

    def update_inventory(self):
        self.refreshed += 1

    def sell(self, asset, price):
        if self.error:
            raise self.error
        self.assets.remove(asset)
        self.sold.append((asset, price))

    def set_price(self, *args):
        self.repriced.append(args)

    def listed(self):
        return self.items

    def health(self):
        return self.status


class TestBot(Bot):
    __test__ = False

    def tg(self, method, files=None, **params):
        self.calls = getattr(self, "calls", []) + [(method, params)]

    def said(self):
        """Texts and captions sent so far; forgets them."""
        texts = [p.get("text") or p["caption"] for m, p in getattr(self, "calls", [])
                 if m in ("sendMessage", "sendPhoto") and (p.get("text") or p.get("caption"))]
        self.calls = []
        return texts


def make(lis, **cfg):
    bot = TestBot(Config(**cfg), Journal(":memory:"), lis, "t", 1,
                  prices=lambda: prices({}, {}))
    bot.journal.add_signal(Signal(MARKET_STEAM, "AK", 10, 12, 50))
    return bot


def prices(market, steam, sales=None):
    return Prices(
        {n: (p, 50) for n, p in market.items()},
        {n: dict.fromkeys(("last_24h", "last_7d", "last_30d"), p) for n, p in steam.items()},
        sales or {n: (p, 100) for n, p in market.items()})


class MarketTest(unittest.TestCase):
    def test_steam_fee(self):
        self.assertEqual(steam_net(1.15), 1.00)
        self.assertEqual(steam_net(115), 100)
        self.assertEqual(steam_net(0.03), 0.01)
        self.assertEqual(steam_net(0.02), 0)

    def test_both_routes(self):
        p = prices({n: 10 for n in "ABC"}, {"A": 13.8, "B": 8, "C": 10})
        cfg = Config(market_fee=0.10, routes="steam_market,market_steam")
        found = {(s.route, s.name): s for s in find_signals(p, cfg)}
        self.assertEqual(set(found), {(MARKET_STEAM, "A"), (STEAM_MARKET, "B")})
        self.assertAlmostEqual(found[MARKET_STEAM, "A"].profit, 2)
        self.assertAlmostEqual(found[STEAM_MARKET, "B"].profit, 1)

    def test_fantasy_asking_price_is_capped_by_real_sales(self):
        p = prices({"A": 10}, {"A": 8}, {"A": (7, 100)})
        self.assertEqual(find_signals(p, Config()), [])
        self.assertEqual(find_signals(p, Config(min_roi=-0.5))[0].sell_net, 6.65)

    def test_rarely_sold_skipped(self):
        p = prices({"A": 10}, {"A": 7}, {"A": (10, 3)})
        self.assertEqual(find_signals(p, Config()), [])

    def test_budget_and_volatility(self):
        p = prices({"A": 10}, {"A": 7})
        self.assertEqual(len(find_signals(p, Config())), 1)
        self.assertEqual(find_signals(p, Config(max_price=6)), [])
        p.steam["A"]["last_30d"] = 5
        self.assertEqual(find_signals(p, Config()), [])

    def test_sales_file_is_read_in_pieces(self):
        data = json.dumps({"items": {
            "1": {"price": "5", "avg_price": "2.0", "popularity_7d": 1, "market_hash_name": "A \"x\" ™"},
            "2": {"price": "5", "avg_price": "4.0", "popularity_7d": 3, "market_hash_name": "A \"x\" ™"},
            "3": {"price": "5", "avg_price": None, "popularity_7d": None, "market_hash_name": "B"},
        }}, separators=(",", ":")).encode()
        for size in (1, 7, 1000):
            pieces = [data[i:i + size] for i in range(0, len(data), size)]
            self.assertEqual(parse_sales(pieces), {'A "x" ™': (3.5, 4)})


class BuyTest(unittest.TestCase):
    def test_dry_run_by_default(self):
        bot = make(FakeMarket())
        self.assertIn("ТЕСТ", bot.buy(1))
        self.assertEqual(bot.market.bought, [])

    def test_double_tap_buys_once(self):
        bot = make(FakeMarket(), live_buy=True)
        bot.buy(1), bot.buy(1)
        self.assertEqual(bot.market.bought, [("AK", 10, "arb-1")])

    def test_unknown_result_is_not_retried_and_counts_to_limit(self):
        bot = make(FakeMarket(error=MarketUnknown("Timeout")), live_buy=True)
        bot.buy(1), bot.buy(1)
        self.assertEqual(len(bot.market.bought), 1)
        self.assertEqual(bot.journal.spent_today(), 10)
        bot.market.info = {"stage": "1"}
        bot.deals()
        self.assertEqual(bot.journal.active()[0]["status"], "open")

    def test_rejected_frees_limit(self):
        bot = make(FakeMarket(error=MarketError("no")), live_buy=True)
        bot.buy(1)
        self.assertEqual(bot.journal.spent_today(), 0)

    def test_limits(self):
        self.assertIn("уже нет", make(FakeMarket(price=10.01), live_buy=True).buy(1))
        bot = make(FakeMarket(), live_buy=True, daily_limit=9)
        self.assertIn("лимит", bot.buy(1))
        self.assertEqual(bot.market.bought, [])


class DesignTest(unittest.TestCase):
    def test_split_name(self):
        self.assertEqual(split_name("★ Karambit | Doppler (Factory New)"),
                         ("Karambit", "Doppler", "Factory New"))
        self.assertEqual(split_name("Sticker | Cloud9 (Glitter) | Rio 2022"),
                         ("Sticker", "Cloud9 (Glitter) | Rio 2022", ""))
        self.assertEqual(split_name("Kilowatt Case"), ("", "Kilowatt Case", ""))

    def test_cards_render_without_picture_and_with_long_name(self):
        for name in ("Kilowatt Case", "StatTrak™ Dual Berettas | " + "Long " * 30 + "(Well-Worn)",
                     "M4A4 | 龍王 (Dragon King) (Field-Tested)"):
            s = Signal(STEAM_MARKET, name, 1234.56, 1000, 30, 9)
            plan = Plan(2000, 0, (Lot(s, 1),), (Lot(s, 1), Lot(s, 2)))
            for image in (render(s, 0.1), render(s), render_plan(plan, "План"),
                        render_sold(name, 10, 9.5, 8),
                        render_total("Итог", "$1.00", "x", [("a", "$1", GOLD)], [name])):
                self.assertTrue(image.startswith(b"\xff\xd8"))
        self.assertEqual(card.title_of(name), ("Dragon King", "M4A4  ·  Field-Tested"))

    def test_plural(self):
        self.assertEqual([card.plural(n, "круг", "круга", "кругов") for n in (1, 2, 5, 11, 21)],
                         ["1 круг", "2 круга", "5 кругов", "11 кругов", "21 круг"])

    def test_caption_shows_price_limit_and_quantity(self):
        bot = make(None)
        text = bot.caption(Signal(STEAM_MARKET, "MP7 | Gunsmoke (Well-Worn)", 1.63, 2.25, 74, 30))
        self.assertIn("до <b>$2.14</b>", text)
        self.assertIn("до <b>6 шт.", text)
        text = bot.caption(Signal(MARKET_STEAM, "A", 1, 2, 74, 30))
        self.assertIn("денег на этой стороне пока нет", text)

    def test_long_caption_becomes_a_message(self):
        bot = make(None)
        bot.send_photo(b"jpg", "<b>" + "x" * 1100 + "</b>", [[{"text": "a", "url": "b"}]])
        self.assertEqual([m for m, _ in bot.calls], ["sendPhoto", "sendMessage"])
        self.assertIn("inline_keyboard", bot.calls[1][1]["reply_markup"])

    def test_start_fits_into_a_caption(self):
        self.assertLess(len(bot_module.HELP), 1024)
        self.assertTrue(bot_module.COVER.exists())

    def test_names_are_escaped(self):
        bot = make(None)
        bot.command("/add steam_market 1 <b>&")
        self.assertIn("&lt;b&gt;&amp;", bot.command("/deals")[0])


class ChatTest(unittest.TestCase):
    def test_journal_and_stats(self):
        bot = make(None)
        bot.command("/add steam_market 10 AK-47 | Redline (Field-Tested)")
        self.assertIn("<b>+$2.50</b> (+25.0%)", bot.command("/sold 1 12.5"))
        self.assertIn("Нет такой", bot.command("/sold 1 12.5"))
        self.assertIn("только закрытые", bot.command("/stats")[0])
        for bad in ("/add x 1 y", "/sold", "/add steam_market nan y"):
            self.assertIn("Не понял", bot.command(bad))

    def test_paper_report(self):
        bot = make(None)
        for name, buy in (("A", 5), ("A", 1), ("B", 10), ("Gone", 3)):
            bot.journal.add_signal(Signal(STEAM_MARKET, name, buy, 0, 50))
        self.assertIn("пока нет", bot.command("/report 7"))
        bot.journal._run("UPDATE signals SET created = datetime('now', '-8 days') WHERE route=?",
                         STEAM_MARKET)
        bot.prices = lambda: prices({"A": 10, "B": 10}, {})
        text = bot.press("report:7")
        for part in ("дн.: 3", "1 из 2", "+$4.00", "Без цены сейчас: 1"):
            self.assertIn(part, text)
        self.assertIn("Не понял", bot.command("/report x"))

    def test_whole_deal_with_buttons(self):
        bot = make(None)
        bot.press("took:1")
        self.assertIn("Не понял", bot.command("дорого"))
        self.assertIn("$19.00", bot.command("2 9,5")[0])
        text, rows = bot.command("📂 Мои сделки")
        self.assertEqual(rows[0][0]["callback_data"], "sold:1")
        bot.press("sold:1")
        self.assertIn("Не понял", bot.command("11"))
        self.assertIn("только 2", bot.command("3 11"))
        bot.press("sold:1")
        text = bot.command("1 11")
        self.assertIn("+$1.50", text)
        self.assertIn("Осталось продать: <b>1 шт.", text)
        bot.press("sold:1")
        self.assertIn("−$0.50", bot.command("9"))
        row, = bot.journal.stats()
        self.assertEqual((row["n"], row["buy"], row["sell"]), (2, 19, 20))
        self.assertEqual(bot.command("/deals")[1], [])

    def test_same_price_button_records_once(self):
        bot = make(None)
        bot.press("took:1")
        self.assertIn("записана", bot.press("same:1:5")[0])
        self.assertEqual(bot.journal.active()[0]["qty"], 5)
        self.assertIn("Уже", bot.press("same:1:5"))
        self.assertIn("убрана", bot.press("undo:1"))
        self.assertEqual(bot.journal.active(), [])

    def test_bad_quantities_rejected(self):
        bot = make(None)
        bot.press("took:1")
        for text in ("3", "0 5", "1.5 5", "3 0", "1 2 3"):
            self.assertIn("Не понял", bot.command(text))
        self.assertIn("3 шт. по $1.63", bot.command("3 шт по $1,63")[0])

    def test_old_database_gets_quantity(self):
        with tempfile.TemporaryDirectory() as folder:
            path = folder + "/old.db"
            db = sqlite3.connect(path)
            db.execute("CREATE TABLE deals (id INTEGER PRIMARY KEY, route TEXT, name TEXT, "
                       "buy REAL, sell_net REAL, status TEXT, custom_id TEXT UNIQUE, "
                       "created TEXT DEFAULT CURRENT_TIMESTAMP, closed TEXT)")
            db.execute("INSERT INTO deals (route, name, buy, status) "
                       "VALUES ('steam_lis', 'A', 2, 'open')")
            db.commit()
            db.close()
            deal = Journal(path).active()[0]
            self.assertEqual((deal["qty"], deal["route"]), (1, STEAM_MARKET))

    def test_panel_button_cancels_question(self):
        bot = make(None)
        bot.press("took:1")
        self.assertIn("Закрытых", bot.command("📊 Прибыль")[0])
        self.assertIn("Как пользоваться", bot.command("5"))
        self.assertEqual(bot.journal.active(), [])

    def test_search_each_way_with_paging(self):
        bot = make(None)
        bot.prices = lambda: prices(
            {**{f"out{i:02}": 10 for i in range(12)}, **{f"in{i:02}": 10 for i in range(12)}},
            {**{f"out{i:02}": 7 for i in range(12)}, **{f"in{i:02}": 15 for i in range(12)}})
        bot.send_card = lambda s, rows: cards.append((s.name, rows))
        cards = []
        text, rows = bot.command("🔵 Market → Steam")
        self.assertEqual([c[0] for c in cards], [f"in{i:02}" for i in range(10)])
        self.assertEqual(cards[0][1][0][0]["text"], "Market.CSGO")
        self.assertIn("1–10 из 12", text)
        text, rows = bot.press(rows[0][0]["callback_data"])
        self.assertEqual((len(cards), rows), (12, []))
        self.assertIn("из 12", bot.command("🟡 Steam → LIS")[0])  # a button of the old version
        self.assertEqual(cards[12][0], "out00")
        self.assertEqual(cards[12][1][0][0]["text"], "Steam")
        cards.clear()
        bot.notify()  # ten were shown already, Market -> Steam is not in routes
        self.assertEqual([c[0] for c in cards], ["out10", "out11"])

    def test_panel_is_sent_with_text_and_every_button_works(self):
        bot = make(None)
        bot.send("hi")
        keys = [k for row in bot.calls[0][1]["reply_markup"]["keyboard"] for k in row]
        self.assertEqual(keys, list(bot_module.PANEL))
        for key in keys:
            reply = bot.command(key)
            self.assertNotIn("Не понял", reply if isinstance(reply, str) else reply[0], key)
            self.assertNotEqual(reply, bot_module.HELP, key)

    def test_hidden_skin_disappears_until_restored(self):
        bot = make(None)
        bot.prices = lambda: prices({"A": 10}, {"A": 7})
        bot.send_card = lambda s, rows: None
        bot.search(STEAM_MARKET)
        bot.press("hide:2")
        self.assertIn("в плюс сейчас нет", bot.search(STEAM_MARKET))
        bot.press("set:unhide")
        self.assertIn("1–1 из 1", bot.search(STEAM_MARKET)[0])

    def test_loss_is_fine_when_circle_pays(self):
        bot = make(None, market_fee=0.1)
        # Out: 10 -> 9 (-10%). Back: 10 -> 14 (+40%), affordable after selling two.
        # Two of "Back" at most are bought for 35, so the way back gives 8 / 35.
        bot.prices = lambda: prices({"Out": 10, "Back": 10}, {"Out": 10, "Back": 16.1})
        circle, = bot.circles()
        self.assertEqual((circle.out[0].signal.name, circle.out[0].qty), ("Out", 3))
        self.assertEqual((circle.back[0].signal.name, circle.back[0].qty), ("Back", 2))
        self.assertAlmostEqual(circle.profit, -3 + 8)
        sent = []
        bot.send_card = lambda s, rows: sent.append((s.name, bot.caption(s)))
        bot.notify()
        self.assertEqual([n for n, _ in sent], ["Out"])
        self.assertIn("до <b>$11.06</b>", sent[0][1])
        bot.cfg.market_fee = 0.3  # the circle no longer pays
        bot.journal._run("DELETE FROM signals")
        sent.clear()
        bot.notify()
        self.assertEqual((sent, bot.circles()), ([], []))
        self.assertIn("Кругов в плюс сейчас нет", bot.circle())
        bot.said()
        bot.notify_plan()
        self.assertEqual(bot.said(), [])
        bot.cfg.market_fee = 0.05
        bot.notify_plan(), bot.notify_plan()
        self.assertEqual(len(bot.said()), 1)
        TestBot(Config(), bot.journal, None, "t", 1)  # the timestamp is not a setting

    def test_settings_from_chat_are_kept(self):
        bot = make(None)
        bot.press("set:fee")
        self.assertIn("Сколько процентов", bot.command("3 4"))
        self.assertIn("7.5%", bot.command("7,5%")[0])
        bot.press("set:steam"), bot.command("$12,5")
        bot.press("set:roi"), bot.command("8%")
        bot.press("set:market_steam"), bot.press("set:steam_market")
        again = TestBot(Config(), bot.journal, None, "t", 1)
        self.assertEqual((again.cfg.market_fee, again.cfg.steam_money, again.cfg.min_roi,
                          again.cfg.routes), (0.075, 12.5, 0.08, MARKET_STEAM))
        bot.press("set:market_steam")
        self.assertEqual(bot.cfg.routes, "")
        bot.notify()

    def test_reminds_once_when_lock_ends(self):
        bot = make(None)
        bot.prices = lambda: prices({"A": 10}, {"A": 12})
        bot.add(STEAM_MARKET, "A", 2, 7)
        bot.remind()
        self.assertEqual(bot.said(), [])
        self.assertIn("🔒 ещё примерно 8 дн.", bot.command("/deals")[0])
        bot.journal._run("UPDATE deals SET created = datetime('now', '-9 days')")
        self.assertIn("🔓", bot.command("/deals")[0])
        bot.said()
        bot.remind(), bot.remind()
        text, = bot.said()
        self.assertIn("Сейчас с Market.CSGO ≈ $9.50 за шт. (+$5.00)", text)
        self.assertIn("Обратно в Steam", text)

    def test_price_failure_gets_an_answer(self):
        bot = make(None)
        def fail():
            raise requests.ConnectionError
        bot.prices = fail
        bot.handle({"message": {"chat": {"id": 1}, "from": {"id": 1}, "text": "/steam_market"}})
        self.assertIn("Не удалось получить цены", bot.calls[-1][1]["text"])

    def test_strangers_ignored(self):
        bot = make(None)
        bot.handle({"message": {"chat": {"id": 2}, "from": {"id": 2}, "text": "/stats"}})
        bot.handle({"message": {"chat": {"id": 1}, "from": {"id": 2}, "text": "/stats"}})
        self.assertFalse(hasattr(bot, "calls"))
        bot.handle({"message": {"chat": {"id": 1}, "from": {"id": 1}, "text": "/stats"}})
        self.assertEqual(bot.calls[0][0], "sendMessage")

    def test_first_launch_only_reveals_senders_own_id(self):
        bot = make(None)
        bot.chat_id = ""
        bot.handle({"message": {"chat": {"id": 5, "type": "private"}, "from": {"id": 5},
                                "text": "/stats"}})
        self.assertEqual(len(bot.calls), 1)
        self.assertIn("5", bot.calls[0][1]["text"])


class SellTest(unittest.TestCase):
    def deal(self, market, qty=2):
        bot = make(market)
        bot.prices = lambda: prices({"AK": 10}, {"AK": 12})
        bot.add(STEAM_MARKET, "AK", qty, 7)
        return bot

    def test_lists_only_after_confirmation_and_once(self):
        bot = self.deal(FakeMarket(assets=[1, 2, 3, 4]))
        text, rows = bot.press("list:1")
        self.assertIn("$9.99", text)
        self.assertEqual(bot.market.sold, [])
        bot.press(rows[0][0]["callback_data"])
        self.assertIn("устарело", bot.press(rows[0][0]["callback_data"]))
        self.assertEqual(bot.market.sold, [(1, 9.99), (2, 9.99)])

    def test_own_price_and_typo(self):
        bot = self.deal(FakeMarket(assets=[1]), 1)
        bot.press("list:1")
        self.assertIn("Не понял", bot.command("дорого"))
        self.assertIn("опечатку", bot.command("1"))
        self.assertEqual(bot.market.sold, [])
        bot.press("list:1")
        self.assertIn("Выставлено: 1", bot.command("12,5"))

    def test_errors_are_reported(self):
        bot = self.deal(FakeMarket(assets=[1, 2], error=MarketUnknown("Timeout")))
        bot.press("list:1")
        self.assertIn("Не всё получилось: Timeout", bot.command("10"))
        bot = self.deal(FakeMarket())
        self.assertIn("не видит", bot.press("list:1"))
        self.assertEqual(bot.market.refreshed, 1)

    def test_without_key(self):
        bot = self.deal(None)
        for reply in (bot.press("list:1"), bot.press("cut:1:1000"), bot.command("🏷 На продаже"),
                      bot.command("/balance")):
            self.assertIn("MARKET_API_KEY", reply)
        self.assertEqual(len(bot.command("/deals")[1][0]), 1)
        bot.check_sales()

    def test_selling_offers_lower_price(self):
        item = {"item_id": "5", "market_hash_name": "AK", "price": 11.0, "currency": "USD", "status": "1"}
        bot = self.deal(FakeMarket(items=[item], health={"site_online": False}))
        text, rows = bot.command("🏷 На продаже")
        self.assertIn("Продажи выключены", text)
        bot.press(rows[0][0]["callback_data"])
        self.assertEqual(bot.market.repriced, [(5, 9.99)])

    def test_sold_skin_is_announced_once_and_again_when_late(self):
        item = {"item_id": "5", "market_hash_name": "AK", "price": 10.0, "currency": "USD",
                "status": "2", "left": 7200}
        bot = self.deal(FakeMarket(items=[item]))
        bot.check_sales(), bot.check_sales()
        self.assertEqual(len(bot.calls), 1)
        self.assertIn("120 мин", bot.calls[0][1]["caption"])
        done = json.loads(bot.calls[0][1]["reply_markup"])["inline_keyboard"][1][0]["callback_data"]
        item["left"] = 600
        bot.check_sales(), bot.check_sales()
        self.assertEqual(len(bot.calls), 2)
        self.assertIn("Скоро отменят", bot.calls[1][1]["caption"])
        self.assertIn("+$2.50", bot.press(done))
        self.assertIn("уже записана", bot.press(done))
        self.assertEqual(bot.journal.active()[0]["qty"], 1)
        item.update(item_id="6", settlement=1)
        bot.check_sales()
        self.assertEqual(len(bot.calls), 2)

    def test_own_skins_are_not_undercut(self):
        items = [{"item_id": str(n), "market_hash_name": "AK", "price": price, "currency": "USD",
                  "status": "1"} for n, price in ((5, 12.0), (6, 10.0))]
        bot = self.deal(FakeMarket(items=items))
        self.assertEqual(bot.command("/selling")[1], [])
        bot.notify_undercut()
        self.assertFalse(hasattr(bot, "calls"))
        bot.market.items.pop()
        bot.notify_undercut(), bot.notify_undercut()
        self.assertEqual(len(bot.calls), 1)


class MoneyTest(unittest.TestCase):
    def test_free_money_follows_the_deals(self):
        bot = make(None)
        self.assertEqual(bot.money(), (35, 0))
        bot.add(STEAM_MARKET, "A", 2, 10)
        self.assertEqual(bot.money(), (15, 0))
        bot.command("/sold 1 1 9")
        self.assertEqual(bot.money(), (15, 9))
        bot.add(MARKET_STEAM, "B", 1, 8)
        bot.command("/sold 3 12")
        self.assertEqual(bot.money(), (27, 1))
        bot.press("undo:1")
        self.assertEqual(bot.money(), (37, 1))
        bot.journal._run("UPDATE deals SET created='2020-01-01', closed='2020-01-01'")
        bot.press("set:steam"), bot.command("50")
        self.assertEqual(bot.money(), (50, 1))

    def test_plan_fits_into_the_money(self):
        bot = make(None)
        bot.prices = lambda: prices({"Big": 40, "Out": 10, "Small": 2, "Back": 4},
                                    {"Big": 40, "Out": 10, "Small": 2, "Back": 5.75})
        plan = bot.plan()
        self.assertEqual({(x.signal.name, x.qty) for x in plan.out}, {("Out", 2), ("Small", 7)})
        self.assertEqual([(x.signal.name, x.qty) for x in plan.back], [("Back", 5)])
        self.assertLessEqual(sum(x.cost for x in plan.out), 35)
        self.assertLessEqual(sum(x.cost for x in plan.back), plan.cash)
        # 34 spent in Steam brings 32.3; 20 of it buys five for 4 that bring 5 each.
        self.assertAlmostEqual(plan.end, 1 + 12.3 + 25)
        self.assertIsNone(bot.command("💎 План"))
        text, = bot.said()
        self.assertIn("плюс <b>$3.30", text)
        self.assertLess(len(text), 4000)

    def test_plan_after_the_first_step(self):
        bot = make(None, steam_money=0.0, market_money=9.0)
        bot.prices = lambda: prices({"Back": 4}, {"Back": 5.75})
        plan = bot.plan()
        self.assertEqual((plan.out, plan.back[0].qty), ((), 1))  # two thirds at most in one skin
        bot.send_plan()
        self.assertIn("Купи сейчас · Market.CSGO", bot.said()[0])

    def test_plan_without_money(self):
        bot = make(None, steam_money=10.0)
        bot.prices = lambda: prices({"Out": 10, "Back": 4}, {"Out": 10, "Back": 5.75})
        bot.add(STEAM_MARKET, "Out", 1, 10)
        text = bot.send_plan()[0]
        self.assertIn("через 8 дн.", text)
        self.assertEqual(bot.circles(), [])

    def test_pick_prefers_profit_and_respects_limits(self):
        a, b = Signal(MARKET_STEAM, "A", 1, 1.5, 9, 25), Signal(MARKET_STEAM, "B", 5, 6, 9, 100)
        self.assertEqual(pick([a, b], 16, 4), (Lot(a, 5), Lot(b, 2)))
        self.assertEqual(pick([a, b], 16, 1), (Lot(a, 5),))
        self.assertEqual(pick([b], 5, 4), (Lot(b, 1),))  # two thirds would be too little
        self.assertEqual(pick([b], 4, 4), ())


class ClientTest(unittest.TestCase):
    def setUp(self):
        patch = mock.patch("skin_arbitrage.marketplace.PAUSE", 0)
        patch.start()
        self.addCleanup(patch.stop)

    def client(self, data=None, status=200, error=None, currency="USD"):
        """Answers `data` to everything except the questions about currency."""
        def get(url, params=None, **kwargs):
            if error:
                raise error
            self.asked.append((url.rsplit("/v2/")[1], params))
            usd = {"success": True, "items": [{"market_hash_name": "A", "price": "10"}]}
            answer = {"get-money": {"success": True, "money": 90, "currency": currency},
                      "prices/USD.json": usd,
                      "prices/RUB.json": {"items": [{"market_hash_name": "A", "price": "900"}]},
                      }.get(self.asked[-1][0], data)
            return mock.Mock(status_code=status, json=lambda: answer)
        self.asked = []
        client = MarketClient("SECRET")
        client.http = mock.Mock(get=get)
        return client

    def test_key_never_leaks(self):
        for client in (self.client(error=requests.ConnectionError("url?key=SECRET")),
                       self.client({"success": False, "error": "bad SECRET"})):
            with self.assertRaises((MarketError, MarketUnknown)) as caught:
                client.listed()
            self.assertNotIn("SECRET", str(caught.exception))

    def test_prices_are_sent_in_units_of_the_account(self):
        for currency, price in (("USD", 4350), ("RUB", 39150)):
            self.client({"success": True}, currency=currency).sell(1, 4.35)
            self.assertEqual(self.asked[-1], (
                "add-to-sale", {"key": "SECRET", "id": 1, "price": price, "cur": currency}))
        with self.assertRaises(ValueError):
            self.client({"success": True}).set_price(1, 0)

    def test_prices_are_returned_in_usd(self):
        data = [{"market_hash_name": "A", "price": 225000}, {"market_hash_name": "B", "price": 1}]
        client = self.client({"success": True, "currency": "RUB", "data": data}, currency="RUB")
        self.assertEqual(client.cheapest("A"), 25)
        self.assertEqual(client.balance(), (1, 0, "RUB"))
        item = {"item_id": "1", "price": 450, "currency": "RUB"}
        self.assertEqual(self.client({"success": True, "items": [item]}).listed()[0]["price"], 5)

    def test_unclear_answers(self):
        with self.assertRaises(MarketUnknown):
            self.client({"success": False, "error": "x", "code": 2}).buy("A", 1, "c")
        with self.assertRaises(MarketUnknown):
            self.client({}, status=502).listed()
        with self.assertRaises(MarketError):
            self.client(currency="BTC").balance()


if __name__ == "__main__":
    unittest.main()
