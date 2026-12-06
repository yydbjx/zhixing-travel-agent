# -*- coding: utf-8 -*-
"""大交通（机票 / 火车票 / 大巴…）的 booking 实体。

以前 plan 里只有 `travel.in` / `travel.out` 两份「表单值」，所以它只能是一张
填完就定住的卡：不能拖到别的天、没有确认状态、没有旅客、不能拆成多段。

这里把它升级成 `plan.bookings` 列表，**同时继续镜像回 travel**——重算、
导出 ICS、攻略生成这些老代码读的还是 travel，不用跟着改。

一个 booking：
    {id, kind: in|out|x, type, mode, status, day,
     from, to, depart_date, depart, arrive_date, arrive,
     code, seat, price, confirm, url, note,
     travelers: [str], files: [{name, url}],
     segments: [{from, to, code, depart, arrive, seat}]}
kind 只表示「这趟是去程 / 返程 / 普通段」，拖到别的天也不会变。
"""
import time

STATUS = {"todo": "未订", "confirmed": "已确认", "cancelled": "已取消"}
STATUS_ORDER = ("todo", "confirmed", "cancelled")

TYPE_OF_MODE = {
    "飞机": "flight", "高铁": "train", "动车": "train", "火车": "train",
    "汽车": "bus", "大巴": "bus", "轮渡": "ferry", "其他": "transit",
}
TYPE_LABEL = {"flight": "航班", "train": "火车", "bus": "大巴", "ferry": "轮渡",
              "car": "自驾", "transit": "市内交通", "x": "行程段"}

_LEG_FIELDS = ("mode", "code", "seat", "from", "to", "depart_date", "depart",
               "arrive_date", "arrive", "price", "confirm", "url", "note")


def _hm(text):
    """HH:MM → 分钟；坏值当没填。"""
    s = str(text or "").strip()
    if len(s) < 4 or ":" not in s:
        return None
    try:
        h, m = s.split(":")[:2]
        h, m = int(h), int(m)
    except (TypeError, ValueError):
        return None
    if 0 <= h < 24 and 0 <= m < 60:
        return h * 60 + m
    return None


def _blank(kind, day, mode="高铁"):
    return {
        "id": "", "kind": kind, "type": TYPE_OF_MODE.get(mode, "train"),
        "status": "todo", "day": day, "mode": mode, "code": "", "seat": "",
        "from": "", "to": "", "depart_date": "", "depart": "",
        "arrive_date": "", "arrive": "", "price": 0, "confirm": "", "url": "",
        "note": "", "travelers": [], "files": [], "segments": [],
    }


def _clean_files(raw):
    out = []
    for f in raw or []:
        if isinstance(f, dict):
            name, url = (f.get("name") or "").strip(), (f.get("url") or "").strip()
        else:
            text = str(f or "").strip()
            name, _, url = text.partition("|")
            name, url = name.strip(), url.strip()
        if name or url:
            out.append({"name": name or "附件", "url": url})
    return out[:6]


def _normalize(b, idx, days_count):
    b = dict(b or {})
    b["kind"] = b.get("kind") if b.get("kind") in ("in", "out") else "x"
    b["mode"] = (b.get("mode") or "高铁").strip() or "高铁"
    b["type"] = b.get("type") or TYPE_OF_MODE.get(b["mode"], "train")
    b["status"] = b.get("status") if b.get("status") in STATUS else "todo"
    try:
        b["day"] = max(1, min(int(b.get("day") or (1 if b["kind"] == "in" else days_count)), days_count or 1))
    except (TypeError, ValueError):
        b["day"] = 1 if b["kind"] == "in" else (days_count or 1)
    b["id"] = str(b.get("id") or "").strip() or "%s%d" % (b["kind"], idx + 1)
    b["price"] = max(0, int(round(float(b.get("price") or 0))))
    b["travelers"] = [str(x).strip() for x in (b.get("travelers") or []) if str(x).strip()][:12]
    b["files"] = _clean_files(b.get("files"))
    segs = []
    for seg in b.get("segments") or []:
        if not isinstance(seg, dict):
            continue
        segs.append({
            "from": seg.get("from") or "", "to": seg.get("to") or "",
            "code": seg.get("code") or "", "depart": seg.get("depart") or "",
            "arrive": seg.get("arrive") or "", "seat": seg.get("seat") or "",
        })
    b["segments"] = segs
    return b


def _from_leg(kind, leg, day):
    b = _blank(kind, day, leg.get("mode") or "高铁")
    for key in _LEG_FIELDS:
        if leg.get(key) not in (None, ""):
            b[key] = leg[key]
    b["id"] = kind
    return b


def ensure(plan):
    """保证 plan 里有 bookings，并把 in/out 镜像回 travel。就地修改并返回 plan。"""
    plan = plan if isinstance(plan, dict) else {}
    days = plan.get("days") or []
    n = len(days) or 1
    last_idx = days[-1].get("index") if days else 1
    first_idx = days[0].get("index") if days else 1

    raw = plan.get("bookings")
    if not isinstance(raw, list) or not raw:
        raw = []
        travel = plan.get("travel") or {}
        for kind in ("in", "out"):
            leg = travel.get(kind) or {}
            if any(leg.get(k) not in (None, "") for k in _LEG_FIELDS):
                raw.append(_from_leg(kind, leg, first_idx if kind == "in" else last_idx))
    bookings = [_normalize(b, i, n) for i, b in enumerate(raw)]
    for b in bookings:
        if b["kind"] == "in" and b["day"] <= 1:
            b["day"] = first_idx or 1
        if b["kind"] == "out" and b["day"] >= n:
            b["day"] = last_idx or n
    plan["bookings"] = bookings
    _mirror(plan)
    return plan


def _mirror(plan):
    """把 in/out 两条写回 travel：重算、ICS、攻略都还在读它。"""
    travel = dict(plan.get("travel") or {})
    for kind in ("in", "out"):
        b = next((x for x in plan.get("bookings") or []
                  if x.get("kind") == kind and x.get("status") != "cancelled"), None)
        if b:
            travel[kind] = {k: b.get(k) for k in _LEG_FIELDS}
        else:
            travel.pop(kind, None)
    if travel:
        plan["travel"] = travel
    else:
        plan.pop("travel", None)


def new(plan, kind, day=None):
    """新建一段（空卡），直接放进 plan.bookings，返回这段。"""
    ensure(plan)
    days = plan.get("days") or []
    if day is None:
        day = days[0].get("index") if kind == "in" and days else (days[-1].get("index") if days else 1)
    used = {b["id"] for b in plan["bookings"]}
    bid = "bk%d" % int(time.time() * 1000)
    while bid in used:
        bid += "x"
    b = _blank(kind, day)
    b["id"] = bid
    if kind == "in":
        b["to"] = plan.get("destination") or ""
    elif kind == "out":
        b["from"] = plan.get("destination") or ""
    plan["bookings"].append(b)
    _mirror(plan)
    return b


def get(plan, bid):
    ensure(plan)
    return next((b for b in plan["bookings"] if b["id"] == str(bid)), None)


def remove(plan, bid):
    ensure(plan)
    before = len(plan["bookings"])
    plan["bookings"] = [b for b in plan["bookings"] if b["id"] != str(bid)]
    _mirror(plan)
    return len(plan["bookings"]) < before


def constraint(plan, kind):
    """给重算用：这趟的到达 / 出发分钟数，以及它坐在哪一天。"""
    ensure(plan)
    for b in plan["bookings"]:
        if b["kind"] != kind or b["status"] == "cancelled":
            continue
        segs = b.get("segments") or []
        if segs:
            text = segs[-1].get("arrive") if kind == "in" else segs[0].get("depart")
        else:
            text = b.get("arrive") if kind == "in" else b.get("depart")
        return {"day": b.get("day"), "min": _hm(text), "id": b.get("id")}
    return None
