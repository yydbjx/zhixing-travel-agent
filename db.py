# -*- coding: utf-8 -*-
"""SQLite 数据层：账号、会话、消息。

设计要点：
1. 单文件 SQLite，随项目走，不需要额外安装数据库；
2. 所有写操作走同一把锁，ThreadingHTTPServer 多线程下不会出现
   「database is locked」；
3. 开启 WAL + busy_timeout，读写并发更稳。
"""
import hashlib
import json
import os
import secrets
import sqlite3
import threading
import time

from config import DB_PATH

_LOCK = threading.RLock()
_CONN = None


def _connect():
    global _CONN
    if _CONN is not None:
        return _CONN
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            username      TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            salt          TEXT NOT NULL,
            created_at    TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id    INTEGER NOT NULL,
            title      TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id INTEGER NOT NULL,
            role       TEXT NOT NULL,
            content    TEXT NOT NULL,
            steps_json TEXT NOT NULL DEFAULT '[]',
            cards_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
        CREATE TABLE IF NOT EXISTS tokens (
            token      TEXT PRIMARY KEY,
            user_id    INTEGER NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS memories (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id    INTEGER NOT NULL,
            key        TEXT NOT NULL,
            value      TEXT NOT NULL,
            source     TEXT NOT NULL DEFAULT 'auto',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(user_id, key)
        );
        CREATE TABLE IF NOT EXISTS trips (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id      INTEGER NOT NULL,
            session_id   INTEGER,
            title        TEXT NOT NULL,
            destination  TEXT NOT NULL,
            days_count   INTEGER NOT NULL DEFAULT 1,
            start_date   TEXT,
            plan_json    TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            pinned       INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_trips_user ON trips(user_id, id);
        CREATE TABLE IF NOT EXISTS shares (
            token      TEXT PRIMARY KEY,
            trip_id    INTEGER NOT NULL,
            user_id    INTEGER NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_shares_trip ON shares(trip_id);
        CREATE TABLE IF NOT EXISTS edit_scopes (
            token      TEXT PRIMARY KEY,
            trip_id    INTEGER NOT NULL,
            user_id    INTEGER NOT NULL,
            expires_at TEXT NOT NULL
        );
        """
    )
    # 老库补字段：CREATE TABLE IF NOT EXISTS 不会给已存在的表加列
    cols = {r[1] for r in conn.execute("PRAGMA table_info(trips)")}
    if "pinned" not in cols:
        conn.execute("ALTER TABLE trips ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
        conn.commit()
    conn.commit()
    _CONN = conn
    return conn


def now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


# ---------------- 账号 ----------------
def _hash(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 120000).hex()


def create_user(username, password):
    """注册。用户名重复返回 (None, '用户名已存在')。"""
    username = (username or "").strip()
    if not username or len(password or "") < 4:
        return None, "用户名不能为空，密码至少 4 位"
    salt = secrets.token_hex(16)
    with _LOCK:
        conn = _connect()
        try:
            cur = conn.execute(
                "INSERT INTO users(username, password_hash, salt, created_at) VALUES (?,?,?,?)",
                (username, _hash(password, salt), salt, now()),
            )
            conn.commit()
        except sqlite3.IntegrityError:
            return None, "用户名已存在"
    return cur.lastrowid, None


def verify_user(username, password):
    with _LOCK:
        conn = _connect()
        row = conn.execute("SELECT * FROM users WHERE username = ?", ((username or "").strip(),)).fetchone()
    if not row:
        return None
    if _hash(password or "", row["salt"]) != row["password_hash"]:
        return None
    return {"id": row["id"], "username": row["username"]}


def issue_token(user_id):
    token = secrets.token_urlsafe(24)
    with _LOCK:
        conn = _connect()
        conn.execute("INSERT INTO tokens(token, user_id, created_at) VALUES (?,?,?)", (token, user_id, now()))
        conn.commit()
    return token


def user_by_token(token):
    if not token:
        return None
    with _LOCK:
        conn = _connect()
        row = conn.execute(
            "SELECT u.id, u.username FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token = ?", (token,)
        ).fetchone()
    return {"id": row["id"], "username": row["username"]} if row else None


# ---------------- 会话 / 消息 ----------------
def create_session(user_id, title="新对话"):
    with _LOCK:
        conn = _connect()
        cur = conn.execute(
            "INSERT INTO sessions(user_id, title, created_at, updated_at) VALUES (?,?,?,?)",
            (user_id, title, now(), now()),
        )
        conn.commit()
    return cur.lastrowid


def list_sessions(user_id):
    with _LOCK:
        conn = _connect()
        rows = conn.execute(
            "SELECT id, title, updated_at FROM sessions WHERE user_id = ? ORDER BY id DESC", (user_id,)
        ).fetchall()
    return [dict(r) for r in rows]


def rename_session(session_id, user_id, title):
    with _LOCK:
        conn = _connect()
        conn.execute("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                     (title[:60], now(), session_id, user_id))
        conn.commit()


def delete_session(session_id, user_id):
    with _LOCK:
        conn = _connect()
        conn.execute("DELETE FROM messages WHERE session_id = ?", (session_id,))
        conn.execute("DELETE FROM sessions WHERE id = ? AND user_id = ?", (session_id, user_id))
        conn.commit()


def session_owner(session_id):
    with _LOCK:
        conn = _connect()
        row = conn.execute("SELECT user_id FROM sessions WHERE id = ?", (session_id,)).fetchone()
    return row["user_id"] if row else None


def add_message(session_id, role, content, steps=None, cards=None):
    import json
    with _LOCK:
        conn = _connect()
        cur = conn.execute(
            "INSERT INTO messages(session_id, role, content, steps_json, cards_json, created_at) VALUES (?,?,?,?,?,?)",
            (session_id, role, content, json.dumps(steps or [], ensure_ascii=False),
             json.dumps(cards or [], ensure_ascii=False), now()),
        )
        conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (now(), session_id))
        conn.commit()
    return cur.lastrowid


def list_messages(session_id, limit=200):
    import json
    with _LOCK:
        conn = _connect()
        rows = conn.execute(
            "SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC LIMIT ?", (session_id, limit)
        ).fetchall()
    out = []
    for r in rows:
        out.append({
            "id": r["id"], "role": r["role"], "content": r["content"],
            "steps": json.loads(r["steps_json"] or "[]"),
            "cards": json.loads(r["cards_json"] or "[]"),
            "created_at": r["created_at"],
        })
    return out


def stats():
    with _LOCK:
        conn = _connect()
        u = conn.execute("SELECT COUNT(*) c FROM users").fetchone()["c"]
        s = conn.execute("SELECT COUNT(*) c FROM sessions").fetchone()["c"]
        m = conn.execute("SELECT COUNT(*) c FROM messages").fetchone()["c"]
        t = conn.execute("SELECT COUNT(*) c FROM trips").fetchone()["c"]
    return {"users": u, "sessions": s, "messages": m, "trips": t}


# ---------------- 长期记忆 ----------------

def memories_get(user_id):
    with _LOCK:
        conn = _connect()
        rows = conn.execute(
            "SELECT key, value, source, updated_at FROM memories "
            "WHERE user_id=? ORDER BY updated_at DESC", (user_id,)).fetchall()
    return [dict(r) for r in rows]


def memory_set(user_id, key, value, source="auto"):
    ts = now()
    with _LOCK:
        conn = _connect()
        conn.execute(
            "INSERT INTO memories (user_id, key, value, source, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?) "
            "ON CONFLICT(user_id, key) DO UPDATE SET value=excluded.value, "
            "source=excluded.source, updated_at=excluded.updated_at",
            (user_id, key, value, source, ts, ts))
        conn.commit()


def memory_del(user_id, key):
    with _LOCK:
        conn = _connect()
        cur = conn.execute("DELETE FROM memories WHERE user_id=? AND key=?", (user_id, key))
        conn.commit()
        return cur.rowcount > 0


def memories_clear(user_id):
    with _LOCK:
        conn = _connect()
        cur = conn.execute("DELETE FROM memories WHERE user_id=?", (user_id,))
        conn.commit()
        return cur.rowcount


# ---------------- 行程 ----------------

def _plan_loads(raw):
    """脏数据不能打挂列表接口：解析失败就当空行程，并留一行日志。"""
    try:
        val = json.loads(raw or "{}")
        return val if isinstance(val, dict) else {}
    except (ValueError, TypeError):
        print("[warn] trips.plan_json 解析失败，按空行程处理")
        return {}


def _plan_meta(plan):
    plan = plan or {}
    days = plan.get("days") or []
    return (
        plan.get("destination") or "未命名行程",
        int(plan.get("days_count") or len(days) or 1),
        plan.get("start_date"),
    )


def create_trip(user_id, title, plan, session_id=None):
    plan = plan or {}
    dest, days_count, start_date = _plan_meta(plan)
    title = (title or "").strip() or "%s %d 天行程" % (dest, days_count)
    ts = now()
    with _LOCK:
        conn = _connect()
        cur = conn.execute(
            "INSERT INTO trips(user_id, session_id, title, destination, days_count, "
            "start_date, plan_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
            (user_id, session_id, title[:60], dest, days_count, start_date,
             json.dumps(plan, ensure_ascii=False), ts, ts),
        )
        conn.commit()
    return cur.lastrowid


def list_trips(user_id, limit=50):
    with _LOCK:
        conn = _connect()
        rows = conn.execute(
            "SELECT id, title, destination, days_count, start_date, updated_at, pinned "
            "FROM trips WHERE user_id = ? ORDER BY pinned DESC, id DESC LIMIT ?", (user_id, limit)
        ).fetchall()
    return [dict(r) for r in rows]


def get_trip(trip_id, user_id):
    with _LOCK:
        conn = _connect()
        row = conn.execute(
            "SELECT * FROM trips WHERE id = ? AND user_id = ?", (trip_id, user_id)
        ).fetchone()
    if not row:
        return None
    return {
        "id": row["id"], "title": row["title"], "destination": row["destination"],
        "days_count": row["days_count"], "start_date": row["start_date"],
        "session_id": row["session_id"], "created_at": row["created_at"],
        "updated_at": row["updated_at"], "plan": _plan_loads(row["plan_json"]),
    }


def update_trip_pin(trip_id, user_id, pinned):
    """置顶/取消置顶：列表按 pinned 优先、其余按时间倒序。"""
    with _LOCK:
        conn = _connect()
        cur = conn.execute(
            "UPDATE trips SET pinned = ? WHERE id = ? AND user_id = ?",
            (1 if pinned else 0, trip_id, user_id),
        )
        conn.commit()
        return cur.rowcount > 0


def update_trip_title(trip_id, user_id, title):
    """只改标题：历史行程里重命名，不动行程内容。"""
    with _LOCK:
        conn = _connect()
        cur = conn.execute(
            "UPDATE trips SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            (title, now(), trip_id, user_id),
        )
        conn.commit()
        return cur.rowcount > 0


def update_trip_plan(trip_id, user_id, plan):
    dest, days_count, start_date = _plan_meta(plan)
    with _LOCK:
        conn = _connect()
        cur = conn.execute(
            "UPDATE trips SET plan_json = ?, destination = ?, days_count = ?, "
            "start_date = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            (json.dumps(plan or {}, ensure_ascii=False), dest, days_count,
             start_date, now(), trip_id, user_id),
        )
        conn.commit()
        return cur.rowcount > 0


def delete_trip(trip_id, user_id):
    with _LOCK:
        conn = _connect()
        conn.execute("DELETE FROM shares WHERE trip_id = ?", (trip_id,))
        cur = conn.execute("DELETE FROM trips WHERE id = ? AND user_id = ?", (trip_id, user_id))
        conn.commit()
        return cur.rowcount > 0


def trip_owner(trip_id):
    with _LOCK:
        conn = _connect()
        row = conn.execute("SELECT user_id FROM trips WHERE id = ?", (trip_id,)).fetchone()
    return row["user_id"] if row else None


# ---------------- 只读分享 ----------------

def create_share(trip_id, user_id):
    """一程一链：重新分享时把旧链作废，避免同一份行程散出多个地址。"""
    token = secrets.token_urlsafe(9)
    with _LOCK:
        conn = _connect()
        conn.execute("DELETE FROM shares WHERE trip_id = ?", (trip_id,))
        conn.execute("INSERT INTO shares(token, trip_id, user_id, created_at) VALUES (?,?,?,?)",
                     (token, trip_id, user_id, now()))
        conn.commit()
    return token


def get_share(token):
    with _LOCK:
        conn = _connect()
        row = conn.execute(
            "SELECT s.trip_id, s.user_id, t.title, t.plan_json, u.username "
            "FROM shares s JOIN trips t ON t.id = s.trip_id "
            "JOIN users u ON u.id = s.user_id WHERE s.token = ?", (token,)
        ).fetchone()
    if not row:
        return None
    return {"trip_id": row["trip_id"], "user_id": row["user_id"], "title": row["title"],
            "username": row["username"], "plan": _plan_loads(row["plan_json"])}


# ---------------- 一次性修改令牌 ----------------
# MCP 工具跑在独立子进程里，拿不到 Web 端的用户身份。改行程时发一个短时令牌，
# 工具凭它只读得到这一份行程，既不暴露别人的数据，也不用把整份 plan 塞进 prompt。

def create_edit_scope(trip_id, user_id, ttl=900):
    token = secrets.token_urlsafe(12)
    expires = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(time.time() + ttl))
    with _LOCK:
        conn = _connect()
        conn.execute("DELETE FROM edit_scopes WHERE expires_at < ?", (now(),))
        conn.execute("INSERT INTO edit_scopes(token, trip_id, user_id, expires_at) VALUES (?,?,?,?)",
                     (token, trip_id, user_id, expires))
        conn.commit()
    return token


def get_edit_scope(token):
    token = (token or "").strip()
    if not token:
        return None
    with _LOCK:
        conn = _connect()
        row = conn.execute(
            "SELECT trip_id, user_id FROM edit_scopes WHERE token = ? AND expires_at >= ?",
            (token, now())).fetchone()
    return {"trip_id": row["trip_id"], "user_id": row["user_id"]} if row else None
