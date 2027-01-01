import sqlite3
import tempfile
import unittest

import requests

from skin_arbitrage.bot import Bot, Config
from skin_arbitrage.card import GOLD, render, render_circle
from skin_arbitrage.journal import Journal
from skin_arbitrage.lis import LisError, LisUnknown
from skin_arbitrage.market import LIS_STEAM, STEAM_LIS, Prices, Signal, find_signals, split_name, steam_net


class FakeLis:
    def __init__(self, price=10, error=None):
        self.price, self.error, self.bought, self.info = price, error, [], None

    def cheapest(self, name):
        return {"id": 7, "name": name, "price": self.price}

    def buy(self, *args):
        self.bought.append(args)
        if self.error:
            raise self.error

    def purchase(self, custom_id):
        return self.info


class TestBot(Bot):
    __test__ = False

    def tg(self, method, files=None, **params):
        self.calls = getattr(self, "calls", []) + [(method, params)]


def make(lis, **cfg):
    bot = TestBot(Config(**cfg), Journal(":memory:"), lis, "t", 1,
                  prices=lambda: prices({}, {}))
    bot.journal.add_signal(Signal(LIS_STEAM, "AK", 10, 12, 50))
    return bot


def prices(lis, steam, sales=None):
    return Prices(
        {n: {"name": n, "price": p, "unlocked_price": p, "count": 50,
             "url": "https://lis-skins.com/x"} for n, p in lis.items()},
        {n: dict.fromkeys(("last_24h", "last_7d", "last_30d"), p) for n, p in steam.items()},
        sales or {n: (p, 100) for n, p in lis.items()})


class MarketTest(unittest.TestCase):
    def test_steam_fee(self):
        self.assertEqual(steam_net(1.15), 1.00)
        self.assertEqual(steam_net(115), 100)
        self.assertEqual(steam_net(0.03), 0.01)
        self.assertEqual(steam_net(0.02), 0)

    def test_both_routes(self):
        p = prices({n: 10 for n in "ABC"}, {"A": 13.8, "B": 8, "C": 10})
        cfg = Config(lis_sell_fee=0.10, routes="steam_lis,lis_steam")
        found = {(s.route, s.name): s for s in find_signals(p, cfg)}
        self.assertEqual(set(found), {(LIS_STEAM, "A"), (STEAM_LIS, "B")})
        self.assertAlmostEqual(found[LIS_STEAM, "A"].profit, 2)
        self.assertAlmostEqual(found[STEAM_LIS, "B"].profit, 1)

    def test_fantasy_asking_price_is_capped_by_real_sales(self):
        p = prices({"A": 10}, {"A": 8}, {"A": (7, 100)})
        self.assertEqual(find_signals(p, Config()), [])
        self.assertEqual(find_signals(p, Config(min_roi=-0.5))[0].sell_net, 5.6)

    def test_rarely_sold_skipped(self):
        p = prices({"A": 10}, {"A": 7}, {"A": (10, 3)})
        self.assertEqual(find_signals(p, Config()), [])

    def test_budget_and_volatility(self):
        p = prices({"A": 10}, {"A": 7})
        self.assertEqual(len(find_signals(p, Config())), 1)
        self.assertEqual(find_signals(p, Config(max_price=6)), [])
        p.steam["A"]["last_30d"] = 5
        self.assertEqual(find_signals(p, Config()), [])

    def test_locked_skins_are_not_offered_for_buying(self):
        cfg, p = Config(routes=LIS_STEAM), prices({"A": 10}, {"A": 13.8})
        p.lis["A"]["unlocked_price"] = 11
        self.assertEqual(find_signals(p, cfg)[0].buy, 11)
        p.lis["A"]["unlocked_price"] = None
        self.assertEqual(find_signals(p, cfg), [])


class BuyTest(unittest.TestCase):
    def test_dry_run_by_default(self):
        bot = make(FakeLis())
        self.assertIn("ТЕСТ", bot.buy(1))
        self.assertEqual(bot.lis.bought, [])

    def test_double_tap_buys_once(self):
        bot = make(FakeLis(), live_buy=True)
        bot.buy(1), bot.buy(1)
        self.assertEqual(bot.lis.bought, [(7, 10, "arb-1")])

    def test_unknown_result_is_not_retried_and_counts_to_limit(self):
        bot = make(FakeLis(error=LisUnknown("Timeout")), live_buy=True)
        bot.buy(1), bot.buy(1)
        self.assertEqual(len(bot.lis.bought), 1)
        self.assertEqual(bot.journal.spent_today(), 10)
        bot.lis.info = {"skins": [{"status": "wait_accept", "return_reason": None}]}
        bot.deals()
        self.assertEqual(bot.journal.active()[0]["status"], "open")

    def test_rejected_frees_limit(self):
        bot = make(FakeLis(error=LisError("no")), live_buy=True)
        bot.buy(1)
        self.assertEqual(bot.journal.spent_today(), 0)

    def test_limits(self):
        self.assertIn("уже нет", make(FakeLis(price=10.01), live_buy=True).buy(1))
        bot = make(FakeLis(), live_buy=True, daily_limit=9)
        self.assertIn("лимит", bot.buy(1))
        self.assertEqual(bot.lis.bought, [])


class DesignTest(unittest.TestCase):
    def test_split_name(self):
        self.assertEqual(split_name("★ Karambit | Doppler (Factory New)"),
                         ("Karambit", "Doppler", "Factory New"))
        self.assertEqual(split_name("Sticker | Cloud9 (Glitter) | Rio 2022"),
                         ("Sticker", "Cloud9 (Glitter) | Rio 2022", ""))
        self.assertEqual(split_name("Kilowatt Case"), ("", "Kilowatt Case", ""))

    def test_card_renders_without_picture_and_with_long_name(self):
        for name in ("Kilowatt Case", "StatTrak™ Dual Berettas | " + "Long " * 30 + "(Well-Worn)"):
            png = render(Signal(STEAM_LIS, name, 1234.56, 1500, 30), (None, GOLD))
            self.assertTrue(png.startswith(b"\x89PNG"))
            s = Signal(STEAM_LIS, name, 1234.56, 1000, 30)
            self.assertTrue(render_circle(s, s, 0.1, [(None, GOLD)] * 2).startswith(b"\x89PNG"))

    def test_caption_shows_price_limit(self):
        text = make(None).caption(Signal(STEAM_LIS, "MP7 | Gunsmoke (Well-Worn)", 1.63, 2.25, 74))
        self.assertIn("До <b>$2.14</b>", text)

    def test_names_are_escaped(self):
        bot = make(None)
        bot.command("/add steam_lis 1 <b>&")
        self.assertIn("&lt;b&gt;&amp;", bot.command("/deals")[0])


class ChatTest(unittest.TestCase):
    def test_journal_and_stats(self):
        bot = make(None)
        bot.command("/add steam_lis 10 AK-47 | Redline (Field-Tested)")
        self.assertIn("<b>+$2.50</b> (+25.0%)", bot.command("/sold 1 12.5"))
        self.assertIn("Нет такой", bot.command("/sold 1 12.5"))
        self.assertIn("+$2.50", bot.command("/stats"))
        for bad in ("/add x 1 y", "/sold", "/add steam_lis nan y"):
            self.assertIn("Не понял", bot.command(bad))

    def test_paper_report(self):
        bot = make(None)
        for name, buy in (("A", 5), ("A", 1), ("B", 10), ("Gone", 3)):
            bot.journal.add_signal(Signal(STEAM_LIS, name, buy, 0, 50))
        self.assertIn("пока нет", bot.command("/report 7"))
        bot.journal._run("UPDATE signals SET created = datetime('now', '-8 days') WHERE route=?",
                         STEAM_LIS)
        bot.prices = lambda: prices({"A": 10, "B": 10}, {})
        text = bot.press("report:7")
        for part in ("дн.: 3", "1 из 2", "+$1.00", "Без цены сейчас: 1"):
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
        self.assertIn("+$1.00", bot.command("/stats"))
        self.assertIn("Продано: 2 шт.", bot.command("/stats"))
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
            self.assertEqual(Journal(path).active()[0]["qty"], 1)

    def test_panel_button_cancels_question(self):
        bot = make(None)
        bot.press("took:1")
        self.assertIn("Закрытых", bot.command("📊 Прибыль"))
        self.assertIn("кнопками", bot.command("5"))
        self.assertEqual(bot.journal.active(), [])

    def test_search_each_way_with_paging(self):
        bot = make(None)
        bot.prices = lambda: prices(
            {**{f"out{i:02}": 10 for i in range(12)}, **{f"in{i:02}": 10 for i in range(12)}},
            {**{f"out{i:02}": 7 for i in range(12)}, **{f"in{i:02}": 15 for i in range(12)}})
        bot.send_card = lambda s, rows: cards.append((s.name, rows))
        cards = []
        text, rows = bot.command("🔵 LIS → Steam")
        self.assertEqual([c[0] for c in cards], [f"in{i:02}" for i in range(10)])
        self.assertEqual(cards[0][1][0][0]["text"], "Открыть на LIS")
        self.assertIn("1–10 из 12", text)
        text, rows = bot.press(rows[0][0]["callback_data"])
        self.assertEqual((len(cards), rows), (12, []))
        self.assertIn("из 12", bot.command("🟡 Steam → LIS")[0])
        self.assertEqual(cards[12][0], "out00")
        self.assertEqual(cards[12][1][0][0]["text"], "Открыть в Steam")
        cards.clear()
        bot.notify()  # ten were shown already, LIS -> Steam is not in routes
        self.assertEqual([c[0] for c in cards], ["out10", "out11"])

    def test_panel_is_sent_with_text(self):
        bot = make(None)
        bot.send("hi")
        self.assertIn("🔵 LIS → Steam", bot.calls[0][1]["reply_markup"]["keyboard"][0])

    def test_hidden_skin_disappears_until_restored(self):
        bot = make(None)
        bot.prices = lambda: prices({"A": 10}, {"A": 7})
        bot.send_card = lambda s, rows: None
        bot.search(STEAM_LIS)
        bot.press("hide:2")
        self.assertIn("в плюс сейчас нет", bot.search(STEAM_LIS))
        bot.press("set:unhide")
        self.assertIn("1–1 из 1", bot.search(STEAM_LIS)[0])

    def test_loss_is_fine_when_circle_pays(self):
        bot = make(None, lis_sell_fee=0.1, routes="steam_lis,lis_steam")
        # Out: 10 -> 9 (-10%). Back: 10 -> 12 (+20%). Circle: +8%.
        bot.prices = lambda: prices({"Out": 10, "Back": 10}, {"Out": 10, "Back": 13.8})
        circles = []
        bot.send_circle = lambda a, b, total: circles.append((a.name, b.name, round(total, 4)))
        text = bot.circle()
        self.assertEqual(circles, [("Out", "Back", 0.08)])  # Back -> Back would lose
        # "Back" is a poor way out too (-34.8%), so the average way out is -22.4%.
        self.assertIn("ниже <b>3%</b>", text)
        sent = []
        bot.send_card = lambda s, rows: sent.append((s.name, bot.caption(s)))
        bot.notify()
        self.assertEqual({n for n, _ in sent}, {"Out", "Back"})
        self.assertIn("До <b>$10.80</b>", dict(sent)["Out"])
        bot.cfg.lis_sell_fee = 0.2  # the circle no longer pays
        bot.journal._run("DELETE FROM signals")
        sent.clear()
        bot.notify()
        self.assertEqual([n for n, _ in sent], ["Back"])
        circles.clear()
        self.assertIn("Кругов в плюс сейчас нет", bot.circle())
        bot.notify_circle()
        self.assertEqual(circles, [])
        bot.cfg.lis_sell_fee = 0.1
        bot.notify_circle(), bot.notify_circle()
        self.assertEqual(len(circles), 1)
        TestBot(Config(), bot.journal, None, "t", 1)  # the timestamp is not a setting

    def test_settings_from_chat_are_kept(self):
        bot = make(None)
        bot.press("set:fee")
        self.assertIn("две цены", bot.command("3.20"))
        self.assertIn("расчёте: 20%", bot.command("3.20 4"))
        bot.press("set:max"), bot.command("12,5")
        bot.press("set:roi"), bot.command("8%")
        bot.press("set:lis_steam"), bot.press("set:steam_lis")
        again = TestBot(Config(), bot.journal, None, "t", 1)
        self.assertEqual((again.cfg.lis_sell_fee, again.cfg.max_price, again.cfg.min_roi,
                          again.cfg.routes, again.fee_known), (0.2, 12.5, 0.08, LIS_STEAM, True))
        bot.press("set:lis_steam")
        self.assertEqual(bot.cfg.routes, "")
        bot.notify()

    def test_reminds_once_when_lock_ends(self):
        bot = make(None)
        bot.prices = lambda: prices({"A": 10}, {"A": 12})
        bot.add(STEAM_LIS, "A", 2, 7)
        bot.remind()
        self.assertFalse(hasattr(bot, "calls"))
        self.assertIn("🔒 ещё примерно 8 дн.", bot.command("/deals")[0])
        bot.journal._run("UPDATE deals SET created = datetime('now', '-9 days')")
        self.assertIn("🔓", bot.command("/deals")[0])
        bot.remind(), bot.remind()
        self.assertEqual(len(bot.calls), 1)
        text = bot.calls[0][1]["text"]
        self.assertIn("Сейчас с LIS ≈ $8.00 за шт. (+$2.00)", text)
        self.assertIn("Обратно в Steam", text)

    def test_price_failure_gets_an_answer(self):
        bot = make(None)
        def fail():
            raise requests.ConnectionError
        bot.prices = fail
        bot.handle({"message": {"chat": {"id": 1}, "from": {"id": 1}, "text": "/steam_lis"}})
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


if __name__ == "__main__":
    unittest.main()
