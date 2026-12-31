"""SQLite storage: stock, orders and feed positions."""
import os
import sqlite3
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS stock(
    id INTEGER PRIMARY KEY, product TEXT NOT NULL, content TEXT NOT NULL, order_key TEXT,
    UNIQUE(product, content));
CREATE TABLE IF NOT EXISTS orders(
    key TEXT PRIMARY KEY, platform TEXT NOT NULL, id TEXT NOT NULL,
    state TEXT NOT NULL,             -- new, waiting, sent, done, manual, cancelled, skipped
    title TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,  -- how many times the goods may have left us
    errors INTEGER NOT NULL DEFAULT 0, next_try REAL NOT NULL DEFAULT 0,
    reviewed INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS listings(  -- skins put on sale by the bot
    item_id TEXT PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL, price REAL NOT NULL,
    state TEXT NOT NULL);            -- draft, live, blocked, gone
CREATE TABLE IF NOT EXISTS buys(      -- skin purchases, one row per attempt
    custom_id TEXT PRIMARY KEY, order_key TEXT NOT NULL, name TEXT NOT NULL,
    state TEXT NOT NULL,             -- buying, bought, delivered, returned, refunded
    cost REAL NOT NULL,              -- USD: the limit while buying, then what was really paid
    revenue REAL NOT NULL,           -- RUB after the commission
    notified INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL, done REAL);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
"""


class DB:
    def __init__(self, path="shop.db", scratch=False):
        """`scratch` works on an in-memory copy, leaving the file untouched."""
        if path != ":memory:" and not os.path.exists(path):
            os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))  # holds goods and cookies
        self.con = sqlite3.connect(path, isolation_level=None, timeout=30)
        if scratch:
            copy = sqlite3.connect(":memory:", isolation_level=None)
            self.con.backup(copy)
            self.con.close()
            self.con = copy
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)

    def get(self, key):
        row = self.con.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row and row[0]

    def set(self, key, value):
        self.con.execute("INSERT OR REPLACE INTO meta VALUES(?,?)", (key, value))

    def add_order(self, platform, id, state="new", title=""):
        return self.con.execute(
            "INSERT OR IGNORE INTO orders(key,platform,id,state,title,created) VALUES(?,?,?,?,?,?)",
            (f"{platform}:{id}", platform, id, state, title, time.time())).rowcount == 1

    def order(self, key):
        return self.con.execute("SELECT * FROM orders WHERE key=?", (key,)).fetchone()

    def update(self, key, **values):
        names = ",".join(f"{k}=?" for k in values)
        return self.con.execute(f"UPDATE orders SET {names} WHERE key=?",
                                (*values.values(), key)).rowcount == 1

    def due(self, platform):
        return self.con.execute(
            "SELECT * FROM orders WHERE platform=? AND state IN('new','waiting','sent')"
            " AND next_try<=? ORDER BY created", (platform, time.time())).fetchall()

    def add_stock(self, product, lines):
        return sum(self.con.execute("INSERT OR IGNORE INTO stock(product,content) VALUES(?,?)",
                                    (product, line)).rowcount for line in lines)

    def left(self, product):
        return self.con.execute("SELECT COUNT(*) FROM stock WHERE product=? AND order_key IS NULL",
                                (product,)).fetchone()[0]

    def take(self, product, count, key):
        """Reserve `count` units for the order, all or nothing.

        Repeated calls return the same units, so a resend never costs new goods.
        """
        self.con.execute("BEGIN IMMEDIATE")
        try:
            rows = self.con.execute(
                "SELECT content FROM stock WHERE order_key=? ORDER BY id", (key,)).fetchall()
            if not rows:
                free = self.con.execute(
                    "SELECT id,content FROM stock WHERE product=? AND order_key IS NULL"
                    " ORDER BY id LIMIT ?", (product, count)).fetchall()
                if len(free) == count:
                    self.con.executemany("UPDATE stock SET order_key=? WHERE id=?",
                                         [(key, r["id"]) for r in free])
                    rows = free
            self.con.execute("COMMIT")
        except BaseException:
            self.con.execute("ROLLBACK")
            raise
        return [r["content"] for r in rows]

    def release(self, key):
        self.con.execute("UPDATE stock SET order_key=NULL WHERE order_key=?", (key,))
