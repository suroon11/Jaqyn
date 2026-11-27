"""SQLite-хранилище Jaqyn. Без ORM: одна таблица на сущность, всё в одном файле."""
from typing import Optional
import os
import sqlite3
import threading
import time

DB_PATH = os.environ.get("JAQYN_DB", os.path.join(os.path.dirname(__file__), "..", "jaqyn.db"))
_lock = threading.RLock()
_conn = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS hosts (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  village TEXT NOT NULL,
  phone TEXT,
  pin TEXT NOT NULL,
  tg_chat_id TEXT
);
CREATE TABLE IF NOT EXISTS guests (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL,
  country TEXT,
  passport_no TEXT,
  birth_date TEXT,
  sex TEXT,
  lang TEXT,
  phone TEXT,
  emergency_contact TEXT,
  medical TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bands (
  id TEXT PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts(id),
  battery INTEGER,
  last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES hosts(id),
  guest_id INTEGER NOT NULL REFERENCES guests(id),
  route_id TEXT NOT NULL,
  group_size INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  expected_return INTEGER NOT NULL,
  returned_at INTEGER,
  band_id TEXT REFERENCES bands(id),
  last_lat REAL,
  last_lon REAL,
  last_seen INTEGER,
  paid INTEGER NOT NULL DEFAULT 0,
  pay_method TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  eqonaq_ref TEXT,
  mchs_ref TEXT,
  rescue_ack INTEGER NOT NULL DEFAULT 0,
  token TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  trip_id INTEGER REFERENCES trips(id),
  host_id INTEGER REFERENCES hosts(id),
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  lat REAL,
  lon REAL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trips_host ON trips(host_id, status);
CREATE INDEX IF NOT EXISTS events_time ON events(created_at);
"""


def now() -> int:
    return int(time.time())


def conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            _conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
            _conn.row_factory = sqlite3.Row
            _conn.execute("PRAGMA journal_mode=WAL")
            _conn.execute("PRAGMA foreign_keys=ON")
            _conn.executescript(SCHEMA)
        return _conn


def reset(path: Optional[str] = None):
    """Закрыть соединение (для тестов: новая база по другому пути)."""
    global _conn, DB_PATH
    with _lock:
        if _conn is not None:
            _conn.close()
        _conn = None
        if path:
            DB_PATH = path


def q(sql: str, args=()) -> list[dict]:
    with _lock:
        return [dict(r) for r in conn().execute(sql, args).fetchall()]


def q1(sql: str, args=()) -> Optional[dict]:
    rows = q(sql, args)
    return rows[0] if rows else None


def ex(sql: str, args=()) -> int:
    with _lock:
        cur = conn().execute(sql, args)
        return cur.lastrowid
