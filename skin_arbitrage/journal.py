"""SQLite journal of signals and deals."""
import sqlite3

from .market import Signal

SCHEMA = """
CREATE TABLE IF NOT EXISTS signals (
    id INTEGER PRIMARY KEY, route TEXT, name TEXT, buy REAL, sell_net REAL,
    count INTEGER, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY, route TEXT, name TEXT, buy REAL, sell_net REAL,
    status TEXT, custom_id TEXT UNIQUE,
    created TEXT DEFAULT CURRENT_TIMESTAMP, closed TEXT);
"""


class Journal:
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)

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

    def add_deal(self, route, name, buy, status="open", custom_id=None):
        """Returns the deal id, or None if custom_id was already used."""
        try:
            return self._run(
                "INSERT INTO deals (route, name, buy, status, custom_id) VALUES (?,?,?,?,?)",
                route, name, buy, status, custom_id).lastrowid
        except sqlite3.IntegrityError:
            return None

    def set_status(self, deal_id, status):
        self._run("UPDATE deals SET status=? WHERE id=?", status, deal_id)

    def close(self, deal_id, sell_net):
        cur = self._run(
            "UPDATE deals SET status='closed', sell_net=?, closed=CURRENT_TIMESTAMP "
            "WHERE id=? AND status='open'", sell_net, deal_id)
        if not cur.rowcount:
            return None
        return self._run("SELECT * FROM deals WHERE id=?", deal_id).fetchone()

    def active(self):
        return self._run(
            "SELECT * FROM deals WHERE status IN ('open','pending') ORDER BY id").fetchall()

    def spent_today(self):
        """Automatic purchases in the last 24h, unconfirmed ones included."""
        return self._run(
            "SELECT COALESCE(SUM(buy),0) FROM deals WHERE custom_id IS NOT NULL "
            "AND status IN ('open','pending','closed') "
            "AND created > datetime('now','-1 day')").fetchone()[0]

    def stats(self):
        return self._run(
            "SELECT route, COUNT(*) n, SUM(buy) buy, SUM(sell_net) sell "
            "FROM deals WHERE status='closed' GROUP BY route").fetchall()
