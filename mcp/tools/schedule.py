# -*- coding: utf-8 -*-
"""排程用的纯计算：距离、市内通勤、营业时间。

单独成模块的理由：这些都是纯函数，不连网就能单独测；混进 itinerary.py
会把那个文件撑到 700 行，以后调一个时间参数要翻半天。

刻意不追求导航级精度。市内通勤按「速度 + 固定开销」估，结果标 estimated。
给一个标了「估算」的 18 分钟，比给一个精确到秒的假数字诚实。
"""
import math
import re

# 市内通勤参数。speed 是含红绿灯的实际速度，overhead 是候车/找车位这类固定开销，
# net 是直线距离换算成路程的系数（路不是直的）
TRANSIT = {
    "步行": {"speed": 4.8, "overhead": 0, "net": 1.25},
    "公交": {"speed": 15.0, "overhead": 8, "net": 1.35},
    "地铁": {"speed": 20.0, "overhead": 12, "net": 1.30},   # 站内步行+等车比公交久，跑起来快
    "打车": {"speed": 28.0, "overhead": 5, "net": 1.32},
    "自驾": {"speed": 25.0, "overhead": 6, "net": 1.30},
}

# 建议停留时长（分钟）。按高德类型关键词匹配，命中第一个就用它。
# 顺序有讲究：「寺庙道观」排在「风景名胜」前面，否则高德那种
# 「风景名胜;风景名胜;寺庙道观」会被当成大景区算两小时。
STAY_RULES = (
    (("博物馆", "美术馆", "科技馆", "展览", "纪念馆"), 120),
    (("寺庙", "道观", "教堂", "祠", "文庙", "清真"), 45),
    (("公园", "风景名胜", "动物园", "植物园"), 100),
    (("购物", "商场", "商业街", "步行街"), 90),
    (("餐饮", "美食", "小吃"), 60),
)
STAY_DEFAULT = 90

# 300 米以内不值得算交通时间，走过去就是了
WALK_INSTEAD_KM = 0.3

_OPEN_RE = re.compile(r"(\d{1,2}):(\d{2})\s*[-~至]\s*(\d{1,2}):(\d{2})")
_CLOSED_RE = re.compile(r"周([一二三四五六日天])\s*(?:闭馆|休息|不开放|停馆)")
_WEEK = "一二三四五六日"


def distance_km(a, b):
    """(lng, lat) 两点球面距离。任一点缺坐标返回 None。

    用它而不是调地图 API：排程时一天要算十几次，每次都发请求既慢又耗配额，
    而「这两个点隔了几公里」用直线距离完全够判断。
    """
    try:
        lng1, lat1 = float(a[0]), float(a[1])
        lng2, lat2 = float(b[0]), float(b[1])
    except (TypeError, ValueError, IndexError):
        return None
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(h)), 2)


def transit(mode, km, manual=False):
    """市内通勤估算，返回 (分钟, 方式标签)。

    km 为 None（缺坐标）时按 0 处理——宁可少算一段路，也不要因为一个
    空坐标把整张行程算崩。

    manual=True 表示这一段是用户点名要的方式（「这段我就是要打车」），
    那就不能用「隔壁街区走路更快」的启发式替他改掉。
    """
    if km is None:
        return 0, mode or "步行"
    if not manual and km < WALK_INSTEAD_KM:
        # 隔壁街区还叫个车反而浪费时间
        return int(round(km * 60 / 4.8)), "步行"
    cfg = TRANSIT.get(mode or "公交") or TRANSIT["公交"]
    minutes = km * cfg["net"] / cfg["speed"] * 60 + cfg["overhead"]
    return int(round(minutes)), (mode or "公交")


def stay_minutes(poi):
    """这个点大概逛多久。"""
    text = (poi.get("type") or "") + (poi.get("name") or "")
    for keys, minutes in STAY_RULES:
        if any(k in text for k in keys):
            return minutes
    return STAY_DEFAULT


def parse_open(text):
    """解析高德的 open_time，返回 [(开始分钟, 结束分钟), ...]。

    格式很杂：「09:00-17:00」「周一至周日 08:30-17:30」「09:00-12:00,13:00-17:00」
    都有。**必须返回所有时段**：博物馆常常中午闭馆两小时，只取第一段的话，
    下午三点的行程会被误判成「已关门」，比不判断更糟。

    解析不出来返回空列表——调用方据此显示「营业时间未取到」，不猜。
    """
    text = (text or "").strip()
    if not text:
        return []
    if "全天" in text or "24小时" in text or "24 小时" in text:
        return [(0, 24 * 60)]
    windows = []
    for m in _OPEN_RE.finditer(text):
        start = int(m.group(1)) * 60 + int(m.group(2))
        end = int(m.group(3)) * 60 + int(m.group(4))
        if end <= start:      # 跨夜，如 18:00-02:00
            end += 24 * 60
        windows.append((start, end))
    return windows


def fits(windows, arrive, stay, max_wait=60):
    """到得了、也逛得完吗。返回 (可行, 需要等开门的分钟数)。

    早到不算问题——在门口等开门是正常旅行，记下等待时间提醒用户就行。
    但等太久就不该排了：早上九点半到一家十七点才开门的店，等 7 个半小时
    不叫「行程」，叫事故。max_wait 就是这条线。

    晚到才是真问题：人到的时候已经关了，这个点位必须换掉。
    """
    if not windows:
        return True, 0
    for start, end in windows:
        if arrive < start:
            wait = start - arrive
            if wait > max_wait:
                continue
            if start + stay <= end:
                return True, wait
            continue
        if arrive + stay <= end:
            return True, 0
    return False, 0


def closed_weekdays(text):
    """明确写了「周X闭馆」的星期，返回集合。0=周一，和 date.weekday() 对齐。

    只认明写的。国内博物馆周一闭馆是惯例，但高德多数不给这个字段，
    没写就返回空集——让上层提示「周一多数博物馆闭馆」，不在这里硬判。
    """
    out = set()
    for m in _CLOSED_RE.finditer(text or ""):
        idx = _WEEK.find(m.group(1))
        if idx >= 0:
            out.add(idx)
    return out


def hm(minutes):
    """分钟数 → HH:MM。"""
    minutes = max(0, min(int(minutes), 24 * 60 + 59))
    return "%02d:%02d" % (minutes // 60, minutes % 60)


def parse_hm(text, default):
    """HH:MM → 分钟；解析失败用 default。"""
    m = re.match(r"(\d{1,2}):(\d{2})", (text or "").strip())
    if not m:
        return default
    return int(m.group(1)) * 60 + int(m.group(2))
