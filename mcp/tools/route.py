# -*- coding: utf-8 -*-
"""MCP 工具三：route.plan_route —— 两地之间真实里程与耗时（OSRM，免密钥）。

另外提供 `leg_km()`：市内两个点的**真实路网里程**。排程一次要算十几段，
所以带内存 + 磁盘缓存，并且每次重算限制新增请求数——宁可某一段退回估算，
也不要让一次拖动等上十秒。
"""
import json
import math
import os
import threading

from ..net import NetError, get_json
from ..registry import ToolError, register
from .geo import search_city

import config

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_CACHE_FILE = os.path.join(_ROOT, "data", "route_cache.json")
_CACHE_LOCK = threading.Lock()
_CACHE = None
_BUDGET = {"left": 0}
MAX_NEW_PER_RUN = 8

MODES = {
    "driving": ("驾车", 1.0, 0),
    "walking": ("步行", 1.25, 4.8),   # 路网系数 1.25，速度 km/h
    "cycling": ("骑行", 1.20, 15.0),
}
_SCHEMA = {
    "type": "object",
    "properties": {
        "origin": {"type": "string", "description": "出发地城市或地名"},
        "destination": {"type": "string", "description": "目的地城市或地名"},
        "mode": {"type": "string", "description": "driving / walking / cycling，默认 driving"},
    },
    "required": ["origin", "destination"],
}


def _load_cache():
    global _CACHE
    if _CACHE is None:
        try:
            with open(_CACHE_FILE, encoding="utf-8") as fh:
                _CACHE = json.load(fh)
            if not isinstance(_CACHE, dict):
                _CACHE = {}
        except (OSError, ValueError):
            _CACHE = {}
    return _CACHE


def _save_cache():
    try:
        os.makedirs(os.path.dirname(_CACHE_FILE), exist_ok=True)
        tmp = _CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(_CACHE, fh)
        os.replace(tmp, _CACHE_FILE)
    except OSError:
        pass


def reset_budget(n=MAX_NEW_PER_RUN):
    """一次重算最多发几次真实路线请求。"""
    _BUDGET["left"] = int(n)


def leg_km(a, b):
    """两点之间的真实路网里程与驾车耗时。返回 [公里, 分钟] 或 None。

    a / b 是 (lng, lat)。失败（超时、被限流、没坐标）就返回 None，
    调用方退回「直线距离 × 路网系数」，并在结果里标成估算。
    """
    try:
        a = (float(a[0]), float(a[1]))
        b = (float(b[0]), float(b[1]))
    except (TypeError, ValueError, IndexError):
        return None
    if abs(a[0] - b[0]) < 1e-6 and abs(a[1] - b[1]) < 1e-6:
        return [0.0, 0]
    key = "%.5f,%.5f;%.5f,%.5f" % (a[0], a[1], b[0], b[1])
    with _CACHE_LOCK:
        cache = _load_cache()
        hit = cache.get(key)
        if hit:
            return hit
        if _BUDGET["left"] <= 0:
            return None
        _BUDGET["left"] -= 1
    try:
        data = get_json("%s/%s,%s;%s,%s" % (config.OSRM_URL, a[0], a[1], b[0], b[1]),
                        {"overview": "false", "alternatives": "false"})
        route = (data.get("routes") or [{}])[0]
        if not route.get("distance"):
            return None
        val = [round(route["distance"] / 1000.0, 2),
               int(round((route.get("duration") or 0) / 60.0))]
    except (NetError, KeyError, TypeError, ValueError):
        return None
    with _CACHE_LOCK:
        _load_cache()[key] = val
        _save_cache()
    return val


def _haversine(a, b):
    r = 6371.0
    la1, lo1 = math.radians(a[0]), math.radians(a[1])
    la2, lo2 = math.radians(b[0]), math.radians(b[1])
    d = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(d))


@register("route.plan_route",
          "规划**城际**路线（城市到城市），返回真实路网里程与耗时。**只接受城市级地名**：市内景点之间的距离不要用它——底层地名库是城市级的，查「西街」「洛阳桥」这类小地名会解析到外省同名地点，给出上千公里的错误结果；市内通勤请让用户用地图 App。", _SCHEMA)
def plan_route(origin, destination, mode="driving"):
    mode = (mode or "driving").lower()
    if mode not in MODES:
        mode = "driving"
    label, net_factor, speed = MODES[mode]
    a = search_city(origin)
    b = search_city(destination)
    straight = _haversine((a["latitude"], a["longitude"]), (b["latitude"], b["longitude"]))

    result = {
        "origin": a["name"], "destination": b["name"], "mode": mode, "mode_label": label,
        "straight_km": round(straight, 1),
    }

    if mode == "driving":
        try:
            data = get_json("%s/%s,%s;%s,%s" % (
                config.OSRM_URL, a["longitude"], a["latitude"], b["longitude"], b["latitude"]),
                {"overview": "false", "alternatives": "false"})
            route = (data.get("routes") or [{}])[0]
            result.update({
                "distance_km": round((route.get("distance") or 0) / 1000.0, 1),
                "duration_min": int(round((route.get("duration") or 0) / 60.0)),
                "estimated": False,
                "source": "OSRM 实时路网（OpenStreetMap）",
            })
        except NetError as e:
            # 路线服务挂了也要给结论，但必须标明是估算
            km = straight * net_factor
            result.update({
                "distance_km": round(km, 1),
                "duration_min": int(round(km / 60.0 * 60)),
                "estimated": True,
                "source": "离线估算（%s）" % e,
            })
    else:
        km = straight * net_factor
        result.update({
            "distance_km": round(km, 1),
            "duration_min": int(round(km / speed * 60)),
            "estimated": True,
            "source": "按直线距离 × 路网系数 %s 估算" % net_factor,
        })

    km = result["distance_km"]
    if km < 30:
        # 底下的地名库是城市级的，查「西街」这类小地名会解析到外省同名地点，
        # 所以市内通勤一律提醒用地图 App，别让人拿这个数字去导航
        result["advice"] = "这段是市内通勤；本工具的路网按城际标定，市内导航请用地图 App"
    elif km < 200:
        result["advice"] = "中短途，高铁/城际大巴比自驾更省力"
    elif km < 1200:
        result["advice"] = "推荐高铁，注意预留进站时间"
    else:
        result["advice"] = "跨省长途，建议飞机并提前 2 小时到机场"
    result["departure_hint"] = "建议出发时间提前 %d 分钟" % (30 if km < 200 else 60)
    return result
