import sqlite3
import tempfile
import unittest

from skin_arbitrage.bot import Bot, Config
from skin_arbitrage.card import GOLD, render
from skin_arbitrage.journal import Journal
from skin_arbitrage.lis import LisError, LisUnknown
from skin_arbitrage.market import LIS_STEAM, STEAM_LIS, Signal, find_signals, split_name, steam_net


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
    bot = TestBot(Config(**cfg), Journal(":memory:"), lis, "t", 1)
    bot.journal.add_signal(Signal(LIS_STEAM, "AK", 10, 12, 50))
    return bot


def steam(price):
    return dict.fromkeys(("last_24h", "last_7d", "last_30d"), price)


class MarketTest(unittest.TestCase):
    def test_steam_fee(self):
        self.assertEqual(steam_net(1.15), 1.00)
        self.assertEqual(steam_net(115), 100)
        self.assertEqual(steam_net(0.03), 0.01)
        self.assertEqual(steam_net(0.02), 0)

    def test_both_routes(self):
        lis = [{"name": n, "price": 10, "count": 50} for n in ("A", "B", "C", "Sticker | D")]
        prices = {"A": steam(13.8), "B": steam(8), "C": steam(10), "Sticker | D": steam(13.8)}
        found = {(s.route, s.name): s for s in find_signals(lis, prices, Config(
            lis_sell_fee=0.10, routes="steam_lis,lis_steam"))}
        self.assertEqual(set(found), {(LIS_STEAM, "A"), (STEAM_LIS, "B")})
        self.assertAlmostEqual(found[LIS_STEAM, "A"].profit, 2)
        self.assertAlmostEqual(found[STEAM_LIS, "B"].profit, 1)

    def test_route_and_budget_filter(self):
        lis = [{"name": n, "price": 10, "count": 50} for n in ("A", "B")]
        prices = {"A": steam(13.8), "B": steam(7)}
        self.assertEqual([s.name for s in find_signals(lis, prices, Config())], ["B"])
        self.assertEqual(find_signals(lis, prices, Config(max_price=6)), [])

    def test_locked_skins_are_not_offered_for_buying(self):
        cfg = Config(routes=LIS_STEAM)
        item = {"name": "A", "price": 10, "unlocked_price": 11, "count": 50}
        self.assertEqual(find_signals([item], {"A": steam(13.8)}, cfg)[0].buy, 11)
        item["unlocked_price"] = None
        self.assertEqual(find_signals([item], {"A": steam(13.8)}, cfg), [])

    def test_volatile_price_skipped(self):
        prices = {"A": {**steam(13.8), "last_30d": 20}}
        self.assertEqual(find_signals([{"name": "A", "price": 10, "count": 50}], prices, Config()), [])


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
        self.assertEqual(split_name("Kilowatt Case"), ("", "Kilowatt Case", ""))

    def test_card_renders_without_picture_and_with_long_name(self):
        for name in ("Kilowatt Case", "StatTrak™ Dual Berettas | " + "Long " * 30 + "(Well-Worn)"):
            png = render(Signal(STEAM_LIS, name, 1234.56, 1500, 30), (None, GOLD))
            self.assertTrue(png.startswith(b"\x89PNG"))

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
        bot.prices = lambda: ([{"name": n, "price": 10} for n in "AB"], {})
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
        signals = [Signal(r, f"{r}{i}", 1, 2, 50, "https://lis-skins.com/x")
                   for r in (STEAM_LIS, LIS_STEAM) for i in range(7)]
        bot = make(None)
        bot.scanner = lambda cfg: [s for s in signals if s.route in cfg.routes.split(",")]
        bot.send_card = lambda s, rows: cards.append((s.name, rows))
        cards = []
        text, rows = bot.command("🔵 LIS → Steam")
        self.assertEqual([c[0] for c in cards], [f"lis_steam{i}" for i in range(5)])
        self.assertEqual(cards[0][1][0][0]["text"], "Открыть на LIS")
        self.assertIn("1–5 из 7", text)
        text, rows = bot.press(rows[0][0]["callback_data"])
        self.assertEqual((len(cards), rows), (7, []))
        bot.command("🟡 Steam → LIS")
        self.assertEqual(cards[7][0], "steam_lis0")
        self.assertEqual(cards[7][1][0][0]["text"], "Открыть в Steam")
        cards.clear()
        bot.notify()  # five were shown already, LIS -> Steam is not in routes
        self.assertEqual([c[0] for c in cards], ["steam_lis5", "steam_lis6"])

    def test_panel_is_sent_with_text(self):
        bot = make(None)
        bot.send("hi")
        self.assertIn("🔵 LIS → Steam", bot.calls[0][1]["reply_markup"]["keyboard"][0])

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
