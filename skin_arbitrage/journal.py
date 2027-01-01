"""SQLite journal of signals and deals. Deal prices are per item."""
import sqlite3

from .market import Signal

SCHEMA = """
CREATE TABLE IF NOT EXISTS signals (
    id INTEGER PRIMARY KEY, route TEXT, name TEXT, buy REAL, sell_net REAL,
    count INTEGER, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY, route TEXT, name TEXT, buy REAL, sell_net REAL,
    status TEXT, custom_id TEXT UNIQUE,
    created TEXT DEFAULT CURRENT_TIMESTAMP, closed TEXT,
    qty INTEGER NOT NULL DEFAULT 1, reminded INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS hidden (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS told (event TEXT PRIMARY KEY);
"""


class Journal:
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        columns = [c["name"] for c in self.db.execute("PRAGMA table_info(deals)")]
        for name, default in (("qty", 1), ("reminded", 0)):  # databases of older versions
            if name not in columns:
                self._run(f"ALTER TABLE deals ADD COLUMN {name} INTEGER NOT NULL DEFAULT {default}")

        # LIS-SKINS was replaced by Market.CSGO. Old signals keep their route,
        # so they are not valued at the prices of another site.
        for table, column in (("deals", "route"), ("settings", "value")):
            self._run(f"UPDATE {table} SET {column} = replace(replace({column}, "
                      "'steam_lis', 'steam_market'), 'lis_steam', 'market_steam')")

    def _run(self, sql, *args):
        with self.db:
            return self.db.execute(sql, args)

    def add_signal(self, s):
        return self._run(
            "INSERT INTO signals (route, name, buy, sell_net, count) VALUES (?,?,?,?,?)",
            s.route, s.name, s.buy, s.sell_net, s.count).lastrowid

    def signal(self, signal_id):
        row = self._run("SELECT * FROM signals WHERE id=?", signal_id).fetchone()
        return row and Signal(row["route"], row["name"], row["buy"], row["sell_net"], row["count"])

    def recently_sent(self, s):
        return self._run(
            "SELECT 1 FROM signals WHERE route=? AND name=? "
            "AND created > datetime('now', '-1 day')", s.route, s.name).fetchone() is not None

    def old_signals(self, days):
        """The first signal per skin and route, if it is at least `days` old."""
        return self._run(
            "SELECT route, name, buy, MIN(id) FROM signals GROUP BY route, name "
            "HAVING created <= datetime('now', ?)", f"-{days} days").fetchall()

    def add_deal(self, route, name, buy, status="open", custom_id=None, qty=1):
        """Returns the deal id, or None if custom_id was already used."""
        try:
            return self._run(
                "INSERT INTO deals (route, name, buy, status, custom_id, qty) "
                "VALUES (?,?,?,?,?,?)", route, name, buy, status, custom_id, qty).lastrowid
        except sqlite3.IntegrityError:
            return None

    def set_status(self, deal_id, status):
        self._run("UPDATE deals SET status=? WHERE id=?", status, deal_id)

    def open_deal(self, deal_id):
        return self._run(
            "SELECT * FROM deals WHERE id=? AND status='open'", deal_id).fetchone()

    def sell(self, deal_id, qty, sell_net):
        """Sells `qty` items; if some remain, the sold part becomes its own row."""
        with self.db:
            if qty == self.open_deal(deal_id)["qty"]:
                self.db.execute(
                    "UPDATE deals SET status='closed', sell_net=?, closed=CURRENT_TIMESTAMP "
                    "WHERE id=?", (sell_net, deal_id))
            else:
                self.db.execute("UPDATE deals SET qty=qty-? WHERE id=?", (qty, deal_id))
                self.db.execute(
                    "INSERT INTO deals (route, name, buy, sell_net, status, created, closed, qty) "
                    "SELECT route, name, buy, ?, 'closed', created, CURRENT_TIMESTAMP, ? "
                    "FROM deals WHERE id=?", (sell_net, qty, deal_id))

    def active(self):
        return self._run(
            "SELECT *, julianday('now') - julianday(created) AS age "
            "FROM deals WHERE status IN ('open','pending') ORDER BY id").fetchall()

    def unlocked(self, days):
        """Open deals past the trade lock that the owner was not told about."""
        return [d for d in self.active()
                if d["status"] == "open" and d["age"] >= days and not d["reminded"]]

    def set_reminded(self, deal_id):
        self._run("UPDATE deals SET reminded=1 WHERE id=?", deal_id)

    def settings(self):
        return dict(tuple(r) for r in self._run("SELECT key, value FROM settings"))

    def set_setting(self, key, value):
        self._run("INSERT OR REPLACE INTO settings VALUES (?,?)", key, str(value))

    def hide(self, name):
        self._run("INSERT OR IGNORE INTO hidden VALUES (?)", name)

    def unhide_all(self):
        self._run("DELETE FROM hidden")

    def hidden(self):
        return {r["name"] for r in self._run("SELECT name FROM hidden")}

    def money(self, base, since, buys, sales):
        """`base` dollars at the moment `since`, minus purchases on the route
        `buys`, plus sales on the route `sales`."""
        spent = self._run(
            "SELECT COALESCE(SUM(buy * qty),0) FROM deals WHERE route=? AND created>=? "
            "AND status IN ('open','pending','closed')", buys, since).fetchone()[0]
        earned = self._run(
            "SELECT COALESCE(SUM(sell_net * qty),0) FROM deals WHERE route=? AND closed>=? "
            "AND status='closed'", sales, since).fetchone()[0]
        return max(0, round(base - spent + earned, 2))

    def now(self):
        return self._run("SELECT CURRENT_TIMESTAMP").fetchone()[0]

    def told(self, event):
        return self._run("SELECT 1 FROM told WHERE event=?", event).fetchone() is not None

    def set_told(self, event):
        self._run("INSERT OR IGNORE INTO told VALUES (?)", event)

    def spent_today(self):
        """Automatic purchases in the last 24h, unconfirmed ones included."""
        return self._run(
            "SELECT COALESCE(SUM(buy * qty),0) FROM deals WHERE custom_id IS NOT NULL "
            "AND status IN ('open','pending','closed') "
            "AND created > datetime('now','-1 day')").fetchone()[0]

    def stats(self):
        return self._run(
            "SELECT route, SUM(qty) n, SUM(buy * qty) buy, SUM(sell_net * qty) sell "
            "FROM deals WHERE status='closed' GROUP BY route").fetchall()
