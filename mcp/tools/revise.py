# -*- coding: utf-8 -*-
"""itinerary.revise —— 在现有行程上增删换点。

build_plan 是「从零排」：它不知道用户已经排好的那份行程，所以「第二天下午换成室内」
这种修改它做不到，只能原样再返回一遍。用户真正需要的是在现成时间轴上动一刀。

权限用一次性令牌收住：工具跑在独立的 MCP 子进程里，拿不到 Web 端的登录态，
所以由 Web 端每轮发一个短时 token，工具凭它只读得到自己那一份行程。

改完统一走 recalc.recompute 重推时刻——不重算的话，换进来的点会带着旧时间。
"""
import copy

import db
from ..registry import ToolError, register
from . import schedule
from .itinerary import _is_food, _is_indoor, _is_shop, _is_transit_node, _ticket_price
from .poi import search_places
from .recalc import recompute

INDOOR_KEYWORDS = ["博物馆", "展览馆", "美术馆"]

_SCHEMA = {
    "type": "object",
    "properties": {
        "edit_token": {"type": "string",
                       "description": "本轮修改令牌，来自「当前行程」摘要末尾的 [本轮修改令牌]"},
        "day": {"type": "integer", "description": "目标天序号（1 起）；不填表示不限天"},
        "indoor_slot": {"type": "string",
                        "description": "把该时段的户外点位换成室内，可选 上午/下午/晚上/全天"},
        "remove": {"type": "array", "items": {"type": "string"},
                   "description": "要删掉的点位名称，如 [\"清净寺\"]"},
        "add": {"type": "array", "items": {"type": "string"},
                "description": "要新增的点位关键词，如 [\"咖啡\"]，会搜真实地点追加到当天末尾"},
        "meal": {"type": "string",
                 "description": "把某一餐换成这类餐厅的关键词，如 火锅、面馆；配合 meal_slot 用"},
        "meal_slot": {"type": "string", "description": "换哪一餐：早餐/午餐/晚餐，默认晚餐"},
    },
    "required": ["edit_token"],
}


def _slot_of(a):
    t = schedule.parse_hm(a.get("arrival") or a.get("time"), 0)
    if t < 12 * 60:
        return "上午"
    if t < 18 * 60:
        return "下午"
    return "晚上"


def _in_slot(a, want):
    if want == "全天":
        return True
    return _slot_of(a) == want


def _to_attr(p):
    """把 POI 转成行程条目。时刻字段留空，交给 recompute 统一推。"""
    open_time = p.get("open_time") or ""
    return {
        "time": "", "arrival": "", "departure": "", "slot": "",
        "name": p.get("name") or "",
        "category": p.get("type") or "",
        "address": p.get("address") or "",
        "lng": p.get("lng"), "lat": p.get("lat"), "coord": p.get("coord") or "none",
        "rating": p.get("rating"), "photos": p.get("photos") or [],
        "open_time": open_time, "open_known": bool(schedule.parse_open(open_time)),
        "visit_duration": schedule.stay_minutes(p),
        "ticket_price": _ticket_price(p),
        "indoor": _is_indoor(p),
        "transit_km": 0, "transit_min": 0, "transit_mode": "公交", "wait_min": 0,
    }


def _used_names(plan):
    """已经出现过的名字：景点和三餐都算。

    只收景点会让「加一个火锅」把已经当午饭吃过的馆子又加成一个景点。
    """
    names = set()
    for d in plan.get("days") or []:
        for a in d.get("attractions") or []:
            names.add(a.get("name"))
        for m in d.get("meals") or []:
            names.add(m.get("name"))
    return names


def _is_sight(p):
    """能当景点加的 POI：餐厅、商店、地铁站都不算。"""
    return not (_is_food(p) or _is_shop(p) or _is_transit_node(p))


def _indoor_candidates(city, used, need):
    """找室内点位。多查两个关键词再按评分排，博物馆类互相之间差别很大。"""
    found, seen = [], set()
    for kw in INDOOR_KEYWORDS:
        if len(found) >= need:
            break
        try:
            items = search_places(city, kw, limit=6).get("items") or []
        except Exception:  # noqa: BLE001 单个关键词失败不影响其他
            continue
        for p in items:
            name = p.get("name")
            if not name or name in used or name in seen:
                continue
            if not _is_indoor(p) or not _is_sight(p):
                continue
            seen.add(name)
            found.append(p)
    found.sort(key=lambda x: -(x.get("rating") or 0))
    return found[:need]


@register("itinerary.revise",
          "在**现有行程**上增删换点：把某天某时段换成室内、删掉指定点位、按关键词补一个地点。"
          "用户要求「改一下/换掉/删掉/加一个」时用它，不要用 build_plan 重排（重排会把没让改的天也换掉）。"
          "必须传本轮对话里给出的 edit_token。", _SCHEMA)
def revise(edit_token, day=None, indoor_slot=None, remove=None, add=None,
           meal=None, meal_slot=None):
    scope = db.get_edit_scope(edit_token)
    if not scope:
        raise ToolError("修改令牌无效或已过期，请让用户重新发起这一轮")
    trip = db.get_trip(scope["trip_id"], scope["user_id"])
    if not trip or not trip.get("plan"):
        raise ToolError("这份行程不存在或已被删除")

    plan = copy.deepcopy(trip["plan"])
    city = plan.get("destination") or ""
    days = plan.get("days") or []
    notes = []

    try:
        day_no = int(day) if day not in (None, "") else None
    except (TypeError, ValueError):
        day_no = None

    # ① 删点
    if remove:
        wanted = {str(n).strip() for n in remove if str(n).strip()}
        for d in days:
            before = len(d.get("attractions") or [])
            d["attractions"] = [a for a in (d.get("attractions") or [])
                                if a.get("name") not in wanted]
            gone = before - len(d["attractions"])
            if gone:
                notes.append("D%s 删掉 %d 个点位" % (d.get("index"), gone))

    # ② 某天某时段换成室内
    if indoor_slot:
        targets = days if day_no is None else [d for d in days if d.get("index") == day_no]
        for d in targets:
            outdoor = [a for a in (d.get("attractions") or [])
                       if _in_slot(a, indoor_slot) and not _is_indoor(a)]
            if not outdoor:
                continue
            used = _used_names(plan)
            fresh = _indoor_candidates(city, used, len(outdoor))
            if not fresh:
                notes.append("D%s %s 没搜到合适的室内点位" % (d.get("index"), indoor_slot))
                continue
            replaced = []
            for old, new in zip(outdoor, fresh):
                pos = d["attractions"].index(old)
                d["attractions"][pos] = _to_attr(new)
                replaced.append("%s→%s" % (old.get("name"), new.get("name")))
            notes.append("D%s %s 换掉 %d 个户外点位（%s）" % (
                d.get("index"), indoor_slot, len(replaced), "、".join(replaced)))

    # ③ 按关键词补点
    if add:
        target = day_no or (days[0].get("index") if days else 1)
        d = next((x for x in days if x.get("index") == target), None)
        if d:
            used = _used_names(plan)
            for kw in add:
                kw = str(kw).strip()
                if not kw:
                    continue
                try:
                    items = search_places(city, kw, limit=5).get("items") or []
                except Exception:  # noqa: BLE001
                    continue
                pick = next((p for p in items
                             if p.get("name") and p.get("name") not in used and _is_sight(p)), None)
                if not pick:
                    notes.append("「%s」没搜到可加的地点" % kw)
                    continue
                used.add(pick.get("name"))
                d["attractions"].append(_to_attr(pick))
                notes.append("D%s 增加「%s」" % (d.get("index"), pick.get("name")))

    # ④ 换某一餐（「晚上想吃火锅」）
    if meal:
        want = {"早餐": "breakfast", "午餐": "lunch", "晚餐": "dinner"}.get(meal_slot or "晚餐", "dinner")
        targets = days if day_no is None else [d for d in days if d.get("index") == day_no]
        used = _used_names(plan)
        for d in targets:
            cur = next((m for m in (d.get("meals") or []) if m.get("type") == want), None)
            if not cur:
                continue
            try:
                items = search_places(city, str(meal).strip(), limit=8).get("items") or []
            except Exception:  # noqa: BLE001
                items = []
            pick = next((p for p in items
                         if p.get("name") and p.get("name") not in used and _is_food(p)), None)
            if not pick:
                notes.append("「%s」没搜到合适的餐厅" % meal)
                continue
            cur["name"] = pick.get("name") or cur.get("name")
            cur["poi_id"] = pick.get("id") or ""
            cur["address"] = pick.get("address") or ""
            cur["lng"], cur["lat"] = pick.get("lng"), pick.get("lat")
            cur["photos"] = (pick.get("photos") or [])[:3]
            cur["rating"] = pick.get("rating")
            if pick.get("cost"):
                cur["cost"] = int(pick["cost"])
            notes.append("D%s %s 换成「%s」" % (d.get("index"), meal_slot or "晚餐", cur["name"]))
            break

    if not notes:
        raise ToolError("这次修改没有可执行的动作：请检查 day / indoor_slot / remove / add 是否填对")

    fresh = recompute(plan)
    fresh["revise_note"] = "；".join(notes)
    fresh["revised"] = True
    return fresh
