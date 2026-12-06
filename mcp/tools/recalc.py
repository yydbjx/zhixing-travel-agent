# -*- coding: utf-8 -*-
"""行程重算：用户改完顺序，只重推时刻、通勤与费用，不重新检索点位。

为什么不复用 itinerary._schedule_days：那是「从候选池里挑点」的算法，
输入是几十个候选和一张空时间轴；这里输入是用户排好的固定顺序，
要做的是按顺序把时刻推一遍。两者共用 schedule.py 的距离与营业时间判断，
但控制流不同，硬塞进同一个函数会让两边都难读。

纯函数：不碰网络、不碰数据库，方便单独测。
"""
import copy

from . import schedule
from .itinerary import DAY_START, MEAL_GAP, TRANSPORT_PER_DAY

# 早到一会儿在门口等是正常的，等超过一小时就该换点——和排程时同一条线
MAX_WAIT = 60
ARRIVE_BUFFER = 30      # 下车到能开始玩，行李、出站、到酒店，按半小时算
DEPART_BUFFER = 60      # 返程发车前 1 小时必须收队
LATE_LINE = 22 * 60


def _snapshot(plan):
    spots = transit = 0
    for day in plan.get("days") or []:
        for a in day.get("attractions") or []:
            if a.get("skipped"):
                continue
            spots += 1
            transit += int(a.get("transit_min") or 0)
    summary = plan.get("summary") or {}
    return {
        "spots": spots,
        "transit_min": transit,
        "total_cost": int(round(summary.get("total_cost") or 0)),
    }


def _skip_reason(windows, arrive):
    """为什么这个点没排上：给用户看的，不是给日志看的。"""
    if not windows:
        return "营业时间未取到，无法判断"
    if arrive >= max(end for _start, end in windows):
        return "到那儿已关门"
    later = [start for start, _end in windows if start > arrive]
    if later:
        return "要等 %d 分钟才开门" % (later[0] - arrive)
    return "赶不上营业时段"


def _hm_min(value):
    """把用户填的 HH:MM 转成分钟；填得不对就当没填，不要因为一个坏值整份行程不重算。"""
    text = str(value or "").strip()
    if not text:
        return None
    got = schedule.parse_hm(text, -1)
    return got if 0 <= got < 24 * 60 else None


def _leg_min(plan, key):
    leg = ((plan or {}).get("travel") or {}).get(key) or {}
    return _hm_min(leg.get("arrive") if key == "in" else leg.get("depart"))


def _slot_of(arrive):
    if arrive < 12 * 60:
        return "上午"
    if arrive < 18 * 60:
        return "下午"
    return "晚上"


def _day_rows(day):
    """一天的条目按 seq 排好；老数据没有 seq 就按时刻补一份。

    点位、餐、备注共用一条流水线：行组件只认 seq，不认时刻，
    这样用户把餐厅拖到哪儿，顺序就留在哪儿。
    """
    groups = (("a", day.get("attractions") or []),
              ("m", day.get("meals") or []),
              ("n", day.get("notes") or []))
    rows = [(kind, it) for kind, arr in groups for it in arr]
    if not rows:
        return []
    if any(it.get("seq") is None for _kind, it in rows):
        # 备注没有时刻，排在当天最后
        def fallback(row):
            kind, it = row
            if kind == "n":
                return 24 * 60 + 1
            return schedule.parse_hm(it.get("arrival") or it.get("time") or "", 0)
        for pos, (_kind, it) in enumerate(sorted(rows, key=fallback)):
            it["seq"] = pos
    rows.sort(key=lambda r: r[1].get("seq", 0))
    for pos, (_kind, it) in enumerate(rows):
        it["seq"] = pos
    return rows


def _items(day):
    """渲染用的扁平列表，顺序跟页面一致。重算后必须重建，否则页面还显示旧时刻。"""
    items = []
    for kind, it in _day_rows(day):
        if kind == "a":
            if it.get("skipped"):
                continue
            items.append({
                "time": it.get("arrival") or it.get("time") or "",
                "slot": it.get("slot") or "",
                "name": it.get("name") or "",
                "cat": "景点" if it.get("category") else "点位",
                "cost": int(it.get("ticket_price") or 0),
                "hours": round(float(it.get("visit_duration") or 0) / 60.0, 1),
                "tip": it.get("address") or "",
                "lng": it.get("lng"), "lat": it.get("lat"),
            })
        elif kind == "m":
            items.append({
                "time": it.get("time") or "", "slot": it.get("slot") or "",
                "name": it.get("name") or "", "cat": "美食",
                "cost": int(it.get("cost") or 0), "hours": 1,
                "tip": "避开景区门口，往居民区走 300 米",
                "lng": it.get("lng"), "lat": it.get("lat"),
            })
        else:
            items.append({
                "time": "", "slot": "备注", "name": it.get("text") or "",
                "cat": "备注", "cost": 0, "hours": 0, "tip": "",
                "lng": None, "lat": None,
            })
    return items


def _note(day, kept):
    """每天一句结论。跨天挪点后这行必须跟着变，否则用户看不出改了什么。"""
    if not kept:
        return "这天没有点位，留作机动"

    end = kept[-1]["departure"]
    transit = sum(int(a.get("transit_min") or 0) for a in kept)
    bits = ["%d 个点位，%s–%s，市内通勤 %d 分钟" % (
        len(kept), kept[0]["arrival"], end, transit)]
    if schedule.parse_hm(end, 0) > LATE_LINE:
        bits.append("排到 %s，注意体力" % end)
    rain = day.get("rain_prob") or 0
    if rain >= 60 and any(not a.get("indoor") for a in kept):
        bits.append("当天有雨，户外点位备好雨具")
    return "；".join(bits)


def _message(before_counts, after_counts, delta, skipped, after=None):
    """一句人话，说清改了什么。只给数字等于没说。"""
    parts = []
    for idx in sorted(set(before_counts) | set(after_counts)):
        diff = after_counts.get(idx, 0) - before_counts.get(idx, 0)
        if diff:
            parts.append("D%s %s %d 个点位" % (idx, "多" if diff > 0 else "少", abs(diff)))
    if delta["transit_min"]:
        parts.append("通勤%s %d 分钟" % ("多" if delta["transit_min"] > 0 else "少",
                                       abs(delta["transit_min"])))
    if delta["total_cost"]:
        parts.append("总花费%s %d 元" % ("多" if delta["total_cost"] > 0 else "少",
                                       abs(delta["total_cost"])))
    if skipped:
        # 批量加点时最容易出现「加了 3 个只留下 1 个」，必须说清是哪一个、为什么
        shown = "、".join("「%s」%s" % (x["name"], x["reason"]) for x in skipped[:2])
        more = "，另有 %d 个同样没排上" % (len(skipped) - 2) if len(skipped) > 2 else ""
        parts.append("D%s 没排上：%s%s" % (skipped[0]["day"], shown, more))
    if parts:
        return "，".join(parts)
    # 改了顺序但各项数字恰好没变时，也要把现状报出来，不能只回一句「已更新」
    if after:
        return "顺序已更新：%d 个点位、通勤 %d 分钟、合计 %d 元，数字没有变化" % (
            after["spots"], after["transit_min"], after["total_cost"])
    return "顺序已更新，时刻与费用没有变化"


def _counts(plan):
    return {d.get("index"): len([a for a in d.get("attractions") or [] if not a.get("skipped")])
            for d in plan.get("days") or []}


def diff_of(before_plan, after_plan, skipped=None):
    """两份 plan 的差异。保存时拿「库里的旧版」和「重算后的新版」比，
    这样用户看到的才是「我这次改了什么」，而不是「重算本身动了什么」。
    """
    before, after = _snapshot(before_plan), _snapshot(after_plan)
    delta = {k: after[k] - before[k] for k in ("spots", "transit_min", "total_cost")}
    skipped = skipped or []
    msg = _message(_counts(before_plan), _counts(after_plan), delta, skipped, after)
    bd = len((before_plan or {}).get("days") or [])
    ad = len((after_plan or {}).get("days") or [])
    if bd != ad:
        msg = "天数 %d→%d，%s" % (bd, ad, msg) if msg else "天数 %d→%d" % (bd, ad)
    return {
        "before": before, "after": after, "delta": delta, "skipped": skipped,
        "message": msg,
    }


def _flat(plan):
    """把行程摊平成「按名字索引」的点位表，用来做逐项比对。"""
    rows = {}
    for day in (plan or {}).get("days") or []:
        for pos, a in enumerate(day.get("attractions") or []):
            if a.get("skipped") or not a.get("name"):
                continue
            rows[a["name"]] = {
                "day": day.get("index"), "pos": pos, "name": a["name"],
                "arrival": a.get("arrival") or a.get("time") or "",
            }
    return rows


def item_diff(before_plan, after_plan):
    """逐项差异：新增 / 移除 / 跨天移动 / 时刻变化。

    前端靠这个给卡片打「改」标、在变更条里列清单。
    只比总量的话，用户只知道「多了 40 分钟」，不知道是哪一站被挪了。
    """
    before, after = _flat(before_plan), _flat(after_plan)
    added = [{"day": v["day"], "name": n, "time": v["arrival"]}
             for n, v in after.items() if n not in before]
    removed = [{"day": v["day"], "name": n, "time": v["arrival"]}
               for n, v in before.items() if n not in after]
    moved, retimed = [], []
    for name, cur in after.items():
        old = before.get(name)
        if not old:
            continue
        if old["day"] != cur["day"]:
            moved.append({"name": name, "from_day": old["day"], "to_day": cur["day"],
                          "to_time": cur["arrival"]})
        elif old["arrival"] != cur["arrival"]:
            retimed.append({"day": cur["day"], "name": name,
                            "from": old["arrival"], "to": cur["arrival"]})
    return {
        "added": added, "removed": removed, "moved": moved, "retimed": retimed,
        "counts": {"added": len(added), "removed": len(removed),
                   "moved": len(moved), "retimed": len(retimed)},
    }


def recompute(plan, home=None, transport=None):
    """返回重算后的新 plan（深拷贝），并附一份 diff。

    交通是三层的：整趟默认（local_transport）→ 当天覆盖（day.transportation，
    为空表示继承）→ 单段覆盖（spot.transit_manual，为空表示继承当天）。
    transport 参数改的是**整趟默认**，已经单独指定过的天不会被顺手改掉。
    """
    new = copy.deepcopy(plan or {})
    days = new.get("days") or []

    hotel = new.get("hotel") or {}
    if home is None and hotel.get("lng") is not None:
        home = (hotel.get("lng"), hotel.get("lat"))

    trip_mode = (transport or new.get("local_transport") or "").strip()
    if not trip_mode:
        trip_mode = next((d.get("transportation") for d in days
                          if (d.get("transportation") or "").strip()), "") or "公交"
    if transport:
        new["local_transport"] = transport
    else:
        new["local_transport"] = trip_mode

    skipped = []

    # 用户填了大交通就按它约束首尾两天：第一天从到站后起排，最后一天要赶得上返程
    first_idx = days[0].get("index") if days else None
    last_idx = days[-1].get("index") if days else None
    arrive_in = _leg_min(new, "in")
    depart_out = _leg_min(new, "out")

    for day in days:
        idx = day.get("index")
        own = (day.get("transportation") or "").strip()
        mode = own or trip_mode
        day["transportation"] = own       # 留空 = 继承整趟，别写死
        day["mode"] = mode                # 生效值，页面直接显示这个
        hmode = (day.get("hotel_mode") or "").strip()   # 酒店往返段单独指定的方式

        rows = _day_rows(day)
        attrs = [it for kind, it in rows if kind == "a" and not it.get("skipped")]

        home_pt = day.get("hotel_coord") or home
        prev = home_pt
        if prev is None:
            first = next((a for a in attrs if a.get("lng") is not None), None)
            prev = (first["lng"], first["lat"]) if first else None

        cursor = DAY_START
        if idx == first_idx and arrive_in is not None:
            cursor = max(DAY_START, arrive_in + ARRIVE_BUFFER)
            day["start_at"] = schedule.hm(cursor)
        else:
            day.pop("start_at", None)

        deadline = None
        if idx == last_idx and depart_out is not None:
            deadline = depart_out - DEPART_BUFFER
            day["leave_by"] = schedule.hm(deadline)
        else:
            day.pop("leave_by", None)

        kept = []
        for a in attrs:
            pt = (a.get("lng"), a.get("lat"))
            km = schedule.distance_km(prev, pt) if prev else None
            if km is None:
                km = 0
            # 这一段用户点过方式就听他的；酒店到第一站听酒店段的；其余跟当天（再退到整趟）
            manual = (a.get("transit_manual") or "").strip()
            if manual:
                seg, locked = manual, True
            elif hmode and not kept:
                seg, locked = hmode, True
            else:
                seg, locked = mode, False
            tmin, tmode = schedule.transit(seg, km, manual=locked)
            arrive = cursor + tmin
            stay = int(a.get("visit_duration") or schedule.stay_minutes(a))
            windows = schedule.parse_open(a.get("open_time"))
            ok, wait = schedule.fits(windows, arrive, stay, max_wait=MAX_WAIT)

            if not ok:
                a["skipped"] = True
                a["skip_reason"] = _skip_reason(windows, arrive)
                skipped.append({"day": idx, "name": a.get("name"), "reason": a["skip_reason"]})
                continue

            if deadline is not None and arrive + wait + stay > deadline:
                a["skipped"] = True
                a["skip_reason"] = "赶不上 %s 的返程" % schedule.hm(depart_out)
                skipped.append({"day": idx, "name": a.get("name"), "reason": a["skip_reason"]})
                continue

            a.pop("skipped", None)
            a.pop("skip_reason", None)
            a["arrival"] = schedule.hm(arrive)
            a["departure"] = schedule.hm(arrive + wait + stay)
            a["time"] = a["arrival"]
            a["slot"] = _slot_of(arrive)
            a["transit_km"] = km
            a["transit_min"] = tmin
            a["transit_mode"] = tmode
            a["wait_min"] = wait
            a["visit_duration"] = stay
            if not a.get("open_time"):
                a["open_known"] = False

            cursor = arrive + wait + stay
            prev = pt
            kept.append(a)

        day["attractions"] = kept

        # 三餐只补空时刻，不跟着景点重排挪动：餐厅是订好的时间，拖动只改显示顺序。
        # 三种条目统一按 seq 落位，页面照着这个顺序画。
        ordered = _day_rows(day)
        fill = cursor
        for kind, it in ordered:
            if kind == "m":
                if not it.get("time"):
                    it["time"] = schedule.hm(max(fill + MEAL_GAP, DAY_START))
                fill = schedule.parse_hm(it["time"], fill) + 60
            elif kind == "a" and not it.get("skipped"):
                fill = schedule.parse_hm(it.get("departure") or "", fill)
        day["attractions"] = [it for kind, it in ordered if kind == "a"]
        day["meals"] = [it for kind, it in ordered if kind == "m"]
        if "notes" in day:
            day["notes"] = [it for kind, it in ordered if kind == "n"]

        day["items"] = _items(day)
        day["note"] = _note(day, kept)
        day["transport_cost"] = TRANSPORT_PER_DAY.get(mode, 20)

        # 酒店往返段：第一站之前 / 最后一站之后。没有住宿坐标就不画这两段。
        day.pop("hotel_leg", None)
        far = [a for a in kept if a.get("lng") is not None]
        if home_pt and far:
            base, locked = (hmode, True) if hmode else (mode, False)
            k1 = schedule.distance_km(home_pt, (far[0]["lng"], far[0]["lat"])) or 0
            k2 = schedule.distance_km((far[-1]["lng"], far[-1]["lat"]), home_pt) or 0
            m1, t1 = schedule.transit(base, k1, manual=locked)
            m2, _t2 = schedule.transit(base, k2, manual=locked)
            day["hotel_leg"] = {
                "name": hotel.get("name") or "住宿",
                "mode": t1, "manual": bool(hmode),
                "to_first": {"km": round(k1, 2), "min": m1},
                "from_last": {"km": round(k2, 2), "min": m2},
            }
        day["description"] = "、".join(a.get("name") or "" for a in kept) or "自由活动"

    # ---- 预算：门票/餐饮/交通从明细累加，住宿沿用原值（改顺序不该改房价）----
    summary = new.setdefault("summary", {})
    ticket = sum(int(a.get("ticket_price") or 0) for d in days for a in d.get("attractions") or [])
    food = sum(int(m.get("cost") or 0) for d in days for m in d.get("meals") or [])
    transport_cost = sum(int(d.get("transport_cost") or 0) for d in days)

    # 天数以实际天数为准：加一天/删一天之后住宿晚数要跟着变，不能沿用旧值
    days_count = max(1, len(days))
    new["days_count"] = days_count
    price = int((new.get("hotel") or {}).get("price_per_night") or 0)
    hotel_cost = price * max(0, days_count - 1) if price else int(summary.get("hotel_cost") or 0)
    total = ticket + food + hotel_cost + transport_cost

    summary.update({
        "ticket_cost": ticket, "food_cost": food, "hotel_cost": hotel_cost,
        "transport_cost": transport_cost, "total_cost": total,
        "per_day": int(round(total / float(days_count))),
    })
    if summary.get("budget") is not None:
        try:
            summary["budget_ok"] = total <= float(summary["budget"])
        except (TypeError, ValueError):
            pass

    new["diff"] = diff_of(plan, new, skipped)
    return new
