# -*- coding: utf-8 -*-
"""MCP 工具四：itinerary.build_plan —— 排逐日行程。

数据来自 poi.search_places（高德实时，未配 Key 时自动降级本地示例），不再是写死的点位表。
三条自有逻辑必须保留：雨天换室内、点位排完给自由活动、拿不到就不编。

排程按时间轴推进，不是往三个固定格子里塞点：从一个点走到下一个点要时间，
景点几点开门会决定这一段能不能排。距离、通勤、营业时间交给 schedule.py。
"""
import datetime
import time

from ..registry import register
from . import schedule
from .hotel import search as hotel_search
from .poi import match_city, search_places
from .weather import get_forecast

# 兴趣 -> 搜索词。拆成「搜什么」而不是「分类名」，因为高德按关键词检索。
INTEREST_KEYWORDS = {
    "美食": ["美食街", "小吃"],
    "历史": ["古迹", "历史建筑"],
    "古建筑": ["古迹", "古建筑", "寺庙"],
    "建筑": ["古迹", "历史建筑"],
    "古镇": ["古镇", "古迹"],
    "寺庙": ["寺庙", "宗教"],
    "宗教": ["宗教", "寺庙"],
    "博物馆": ["博物馆"],
    "文化": ["博物馆", "古迹"],
    "自然": ["公园", "风景名胜"],
    "爬山": ["风景名胜", "山"],
    "海滨": ["海滨", "海滩"],
    "海岛": ["海岛", "风景名胜"],
    "温泉": ["温泉"],
    "夜景": ["观景台", "夜景"],
    "夜游": ["夜景", "步行街"],
    "购物": ["购物中心", "商业街"],
    "亲子": ["动物园", "科技馆", "公园"],
    "遛娃": ["动物园", "科技馆"],
    "拍照": ["风景名胜", "古迹"],
    "打卡": ["风景名胜", "地标"],
}
# 兴趣 -> 高德类型关键词，用于给候选点位打分
INTEREST_TYPES = {
    "美食": ["餐饮", "美食"],
    "历史": ["风景名胜", "文物古迹", "宗教"],
    "古建筑": ["文物古迹", "寺庙道观", "风景名胜"],
    "建筑": ["文物古迹", "风景名胜"],
    "古镇": ["风景名胜", "文物古迹"],
    "寺庙": ["寺庙道观", "宗教"],
    "宗教": ["寺庙道观", "宗教"],
    "博物馆": ["博物馆", "科教文化"],
    "文化": ["博物馆", "文物古迹"],
    "自然": ["公园", "风景名胜"],
    "爬山": ["风景名胜"],
    "海滨": ["风景名胜"],
    "海岛": ["风景名胜"],
    "温泉": ["风景名胜", "休闲娱乐"],
    "夜景": ["风景名胜"],
    "夜游": ["风景名胜", "购物"],
    "购物": ["购物", "商场"],
    "亲子": ["科教文化", "公园", "动物园"],
    "遛娃": ["科教文化", "动物园"],
    "拍照": ["风景名胜"],
    "打卡": ["风景名胜"],
}

# 这些不是「去逛的景点」。高德会把夜市、学生街、商业街也归到风景名胜类，
# 搜「景点」时它们排在前面，结果整张行程表全是吃的地方，一个古迹都没有。
MEAL_SPOT_HINTS = ("美食街", "小吃街", "夜市", "学生街", "美食广场", "大排档")

INDOOR_HINT = ("博物馆", "科技馆", "美术馆", "展览", "购物", "商场", "影剧", "宗教")
MEAL_PRICE = {"breakfast": 25, "lunch": 45, "dinner": 60}
# 一餐最多花到多少。不设这个上限，搜出来的第一家贵餐厅能让整份预算翻倍
MEAL_CAP = {"breakfast": 45, "lunch": 130, "dinner": 180}
# 用户说「想吃火锅」时，这些词算口味命中
FOOD_INTERESTS = ("火锅", "小吃", "美食", "烧烤", "串串", "烤肉", "咖啡", "甜品", "夜宵", "川菜")


def _meal_pick(pool, kind, used, food_want):
    """从餐厅池里挑一家：人均得像顿饭、口味跟用户说的一致、别跟前几顿重复。

    以前是「池子里第一个没用过的」，于是预算 4000 的行程能被 ¥510 的宴请店撑爆，
    早餐还能排到人均 ¥236 的馆子。
    """
    cap = MEAL_CAP[kind]
    best, best_score = None, None
    for p in pool:
        name = p.get("name") or ""
        if not name or name in used:
            continue
        if kind == "breakfast" and any(h in name for h in BREAKFAST_BAD):
            continue
        cost = int(p.get("cost") or MEAL_PRICE[kind])
        if cost > cap:
            continue
        score = 0.0
        if any(f in name or f in (p.get("type") or "") for f in food_want):
            score += 3
        if kind == "breakfast" and any(k in name for k in ("包", "面", "粉", "粥", "豆浆", "小吃", "早点")):
            score += 2
        if kind != "breakfast" and any(k in name for k in ("火锅", "川菜", "烧烤", "串")):
            score += 1
        score += min(cost, 120) / 240.0     # 同分时优先便宜一点的
        if best_score is None or score > best_score:
            best, best_score = p, score
    if best:
        return best
    # 全都不合条件（池子太小）：退回第一个没重复的，别让这顿空着
    for p in pool:
        if (p.get("name") or "") not in used:
            return p
    return None
TRANSPORT_PER_DAY = {"步行": 0, "公交": 20, "地铁": 30, "打车": 90, "自驾": 80}
MAX_DAYS = 30

# 来源码 -> (显示名, 是否降级)。local 绝不能显示成「高德」：
# 没配 Key 时用户要能一眼看出「本地示例数据」，而不是以为在看真实线路。
SOURCE_NAMES = {
    "amap": ("高德地图", False),
    "local": ("本地示例数据", True),
    "empty": ("未检索到", True),
    "template": ("通用框架", True),
    "open-meteo.com": ("open-meteo.com", False),
    "未取到预报": ("未取到预报", True),
}


def _stamp():
    """取数时刻，精确到分钟——再细也没人看。"""
    return datetime.datetime.now().strftime("%H:%M")


def _source_row(key, code, at):
    name, fallback = SOURCE_NAMES.get(code, (code or "未知", True))
    return {"key": key, "name": name, "at": at or _stamp(), "fallback": fallback}

# 一天的节奏（分钟）。这些数字是「什么样的一天算正常」的产品判断，不是技术常量：
# 9 点出门是多数人的默认；11:30 前吃午饭太早；17:30 后吃晚饭是旅行常态。
DAY_START = 9 * 60
LUNCH_FROM = 11 * 60 + 30
DINNER_FROM = 17 * 60 + 30
DAY_END = 21 * 60 + 30
MEAL_MINUTES = 60        # 吃一顿留一小时，含找店和走路
MEAL_GAP = 10            # 景点出来到坐下吃饭的余量
MAX_SPOTS_PER_DAY = 3    # 上午 1 + 下午 1 + 晚上 1，再多就成赶场了

# 一天之内优先在这个半径内找点。5 公里是「打车十分钟」的尺度，
# 超出说明在跨区，宁可换一个近的。找不到才放宽到全城。
DEFAULT_NEAR_KM = 5.0
# 两个 POI 这么近还叫同一个名字，就是同一处景区的两个入口，只留一个
SAME_PLACE_KM = 0.25

_SCHEMA = {
    "type": "object",
    "properties": {
        "destination": {"type": "string", "description": "目的地城市"},
        "days": {"type": "integer", "description": "游玩天数 1-30，默认 2"},
        "start_date": {"type": "string", "description": "出发日期 YYYY-MM-DD，默认明天"},
        "end_date": {"type": "string", "description": "结束日期，给了就用区间推算天数"},
        "interests": {"type": "array", "items": {"type": "string"},
                      "description": "兴趣标签，如 美食/历史/博物馆/自然/夜景/亲子/拍照"},
        "budget": {"type": "number", "description": "总预算（元），可不填"},
        "hotel_level": {"type": "string", "description": "住宿档次：经济/舒适/豪华，默认舒适"},
        "transport": {"type": "string", "description": "市内交通：步行/公交/自驾，默认公交"},
    },
    "required": ["destination"],
}


def _keywords_for(interests):
    kws = []
    for i in interests or []:
        for k in INTEREST_KEYWORDS.get(i, []):
            if k not in kws:
                kws.append(k)
    return kws[:2] + ["景点", "名胜", "博物馆"] if kws else ["景点", "名胜", "博物馆"]


def _named_places(interests):
    """从兴趣里挑出「指名道姓的地点」。

    兴趣标签走的是类型映射（历史→文物古迹），但用户说「想看大熊猫」时，
    映射不出任何类型，结果熊猫基地一次都没被搜过。这里把这类自由文本
    当成关键词单独搜一遍。吃的词排除掉——那归三餐管。
    """
    out = []
    for i in interests or []:
        text = (i or "").strip()
        if not text or text in INTEREST_KEYWORDS or text in INTEREST_TYPES:
            continue
        if any(f in text for f in FOOD_INTERESTS):
            continue
        if 1 < len(text) <= 16 and text not in out:
            out.append(text)
    return out[:3]


def _types_for(interests):
    types = []
    for i in interests or []:
        types.extend(INTEREST_TYPES.get(i, []))
    return types


TYPE_KEYS = (
    (("博物馆", "科教文化", "美术馆", "纪念馆"), "museum"),
    (("寺庙", "道观", "宗教", "教堂", "祠"), "temple"),
    (("公园", "自然", "湿地", "植物园"), "park"),
    (("购物", "商场", "步行街"), "shop"),
    (("古镇", "古城", "老街"), "oldtown"),
)


def _type_key(p):
    text = (p.get("type") or "") + (p.get("name") or "")
    for words, key in TYPE_KEYS:
        if any(w in text for w in words):
            return key
    return "other"


def _is_indoor(p):
    # 本地示例数据带准确标记，优先用它；高德不返回该字段，退回类型推断
    if p.get("indoor") is not None:
        return bool(p["indoor"])
    text = (p.get("type") or "") + (p.get("name") or "")
    return any(h in text for h in INDOOR_HINT)


def _is_food(p):
    """这是吃饭的地方，不是逛的地方。

    高德把夜市、美食城、小吃街归进「风景名胜/购物」，搜「景点」时还排在前面。
    用户说「想美食」指的是吃得好，不是早上九点半去烧烤城——这类点位归到三餐去。
    """
    typ = p.get("type") or ""
    name = p.get("name") or ""
    return ("餐饮" in typ or "美食" in typ or "美食" in name
            or any(h in name for h in MEAL_SPOT_HINTS))


# 带分店后缀的基本是卖场或连锁店，不是景点
SHOP_HINT = ("店)", "店）", "(旗舰", "专卖店", "体验店")


SHOP_TYPES = ("购物中心", "商场", "百货", "超市", "便利店", "专卖店")


def _is_shop(p):
    """商业店铺，不该占景点名额。

    搜「博物馆」会命中「XX 巧克力博物馆(坡子街店)」这种卖场——名字里有博物馆，
    实际是商店。排进行程里，用户到了门口才发现被带去购物。
    宁可漏掉个别特色店，也不要把一天排成一串卖场。

    第二条判据很有用：名字叫「XX 博物馆」但高德类型里根本没「博物馆」三个字
    （「辣条博物馆」的类型是「科教文化场所」），基本可以确定是主题卖场。
    """
    name = p.get("name") or ""
    if any(h in name for h in SHOP_HINT):
        return True
    if any(t in (p.get("type") or "") for t in SHOP_TYPES):
        return True
    if "博物馆" in name and "博物馆" not in (p.get("type") or ""):
        return True
    return False


# 早上八点不适合吃这些
BREAKFAST_BAD = ("夜市", "烧烤", "大排档", "酒吧", "夜宵", "美食城", "美食街",
                 "美食广场", "小吃街", "火锅")


def _score(p, want_types):
    """多因子打分：类型命中 3 分，口碑 2/1 分，有图 1 分。

    旧版只有 0/2 两档，等于「把匹配的提到前面」，撑不起「按兴趣优先排」这句话。
    """
    s = 0
    typ = p.get("type") or ""
    if any(t in typ for t in want_types):
        s += 3
    r = p.get("rating") or 0
    if r >= 4.5:
        s += 2
    elif r >= 4.0:
        s += 1
    if p.get("photos"):
        s += 1
    return s


def _ticket_price(p):
    """高德的 cost 是「人均消费」，餐饮类不是门票；景点类多数也为空，实际以景区公示为准。"""
    typ = p.get("type") or ""
    if "餐饮" in typ or "美食" in typ:
        return 0
    return int(p.get("cost") or 0)


# 这些地方晚上基本不开门。高德类型里「寺庙道观」「博物馆」最常见，
# 把它们排到 19:30 用户到了只能看大门。
NIGHT_CLOSED_HINTS = ("寺庙", "道观", "博物馆", "纪念馆", "美术馆", "科技馆",
                      "文庙", "祠", "清真", "教堂", "书院", "遗址")


def _night_ok(p):
    text = (p.get("type") or "") + (p.get("name") or "")
    return not any(h in text for h in NIGHT_CLOSED_HINTS)


def _order(ranked, want_types, origin, rainy=False, max_km=None, nearest_first=False):
    """候选排序：兴趣匹配 + 离上一站近 + 雨天室内优先。

    只按静态分数排会出现「上午城东、下午城西、晚上又绕回城东」，
    行程看着丰富，实际一天都在路上。max_km 给出硬上限，超了直接不参与。

    nearest_first 用在附近搜不到、被迫放宽到全城的时候：这时先保「别跑太远」，
    分数退到次要位置。否则会为了一个高分点横穿半个城市。
    """
    scored = []
    for p in ranked:
        s = _score(p, want_types)
        km = None
        if origin:
            km = schedule.distance_km(origin, (p.get("lng"), p.get("lat")))
            if km is not None:
                if max_km is not None and km > max_km:
                    continue
                s -= min(km, 15) * 0.6
        if rainy and _is_indoor(p):
            s += 5
        scored.append((s, km, p))
    if nearest_first and origin:
        scored.sort(key=lambda x: x[1] if x[1] is not None else 999)
    else:
        scored.sort(key=lambda x: -x[0])
    return [p for _, _, p in scored]


def _pick(ranked, want_types, used, origin, depart_at, transport, rainy, night,
          weekday=None, near_km=DEFAULT_NEAR_KM, seen_types=None, strict_types=False):
    """挑下一个能排进时间轴的点。

    返回 (点位, 时间信息, 因闭馆/关门被跳过的个数)。挑不到返回 (None, None, n)。

    「能排」有三个条件，缺一不可：
    1. 当天不闭馆（open_time 里明写了「周一闭馆」才算数）；
    2. 到那儿还开门（schedule.fits），关门了换下一个，不硬排；
    3. 别跑太远——先在 near_km 半径内找，找不到才放宽到全城。
       否则会出现上午在晋江、下午回鲤城的 99 分钟通勤。
    """
    skipped = 0
    # 先只挑「今天还没出现过的类型」，实在挑不到再放宽：别让一天排三个博物馆
    passes = (True, False) if (seen_types and strict_types) else (False,)
    for strict in passes:
        for limit, nearest in ((near_km, False), (None, True)):
            for p in _order(ranked, want_types, origin, rainy, limit, nearest):
                name = p.get("name")
                if not name or name in used:
                    continue
                if strict and _type_key(p) in seen_types:
                    continue
                if weekday is not None and weekday in schedule.closed_weekdays(p.get("open_time")):
                    skipped += 1
                    continue
                km = schedule.distance_km(origin, (p.get("lng"), p.get("lat"))) if origin else None
                tmin, tmode = schedule.transit(transport, km)
                arrive = depart_at + tmin
                stay = schedule.stay_minutes(p)
                windows = schedule.parse_open(p.get("open_time"))
                ok, wait = schedule.fits(windows, arrive, stay)
                if not ok:
                    skipped += 1
                    continue
                if night and not windows and not _night_ok(p):
                    # 没有营业时间数据时靠类型兜底：寺庙、博物馆晚上基本不开门
                    skipped += 1
                    continue
                return p, {"km": km, "transit_min": tmin, "transit_mode": tmode,
                           "arrive": arrive, "wait": wait, "stay": stay,
                           "depart": arrive + wait + stay, "windows": windows}, skipped
    return None, None, skipped


def _attr(p, info, slot):
    """把一个挑中的点位翻译成行程条目。时间字段是算出来的，不是写死的。"""
    windows = info["windows"]
    return {
        "time": schedule.hm(info["arrive"]),          # 兼容旧字段：到达时间
        "arrival": schedule.hm(info["arrive"]),
        "departure": schedule.hm(info["depart"]),
        "slot": slot,
        "name": p["name"],
        "poi_id": p.get("id") or "",
        "category": p.get("type") or "",
        "address": p.get("address") or "",
        "lng": p.get("lng"), "lat": p.get("lat"), "coord": p.get("coord"),
        "rating": p.get("rating"), "photos": p.get("photos") or [],
        "open_time": p.get("open_time") or "",
        "open_known": bool(windows),
        "visit_duration": info["stay"],
        "ticket_price": _ticket_price(p),
        "indoor": _is_indoor(p),
        "transit_km": info["km"],
        "transit_min": info["transit_min"],
        "transit_mode": info["transit_mode"],
        "wait_min": info["wait"],
    }


def _meal_row(kind, clock, label, poi, fallback_name):
    """一餐。有真实餐厅就用真实名称和坐标，没有就如实写「本地菜馆」这类通用名。"""
    if poi:
        return {"type": kind, "time": schedule.hm(clock), "slot": label,
                "name": poi["name"], "cost": int(poi.get("cost") or MEAL_PRICE[kind]),
                "address": poi.get("address") or "",
                # 左栏那行要跟景点一样有张圆头像、能点开详情
                "poi_id": poi.get("id") or "",
                "photos": (poi.get("photos") or [])[:3],
                "rating": poi.get("rating"),
                "lng": poi.get("lng"), "lat": poi.get("lat")}
    return {"type": kind, "time": schedule.hm(clock), "slot": label, "name": fallback_name,
            "cost": MEAL_PRICE[kind], "address": "", "photos": [], "rating": None,
            "lng": None, "lat": None}



def _gather(city, keywords, need, drop_meal_spots=False):
    """按关键词搜真实点位并去重，返回 (候选列表, 数据来源)。

    单个关键词失败不影响其他关键词；来源取最后一次成功的结果。
    关键词之间留一点间隔：高德个人 Key 的 QPS 很低，连发会触发 CUQPS_HAS_EXCEEDED。

    drop_meal_spots：用户兴趣不是吃的时候，把夜市、小吃街、学生街剔掉。
    高德把这些也归进风景名胜类，不过滤的话排出来整趟都在逛小吃街。
    """
    pool, seen, src = [], set(), "amap"
    share = max(6, int(need / max(1, len(keywords))))
    for idx, kw in enumerate(keywords):
        if idx:
            time.sleep(0.15)
        try:
            r = search_places(city, kw, limit=share)
        except Exception:  # noqa: BLE001 检索失败不该让整张行程表崩掉
            continue
        src = r.get("source") or src
        for it in r.get("items") or []:
            key = it.get("id") or it.get("name")
            if not key or key in seen or not it.get("name"):
                continue
            if drop_meal_spots and any(h in (it.get("name") or "") for h in MEAL_SPOT_HINTS):
                continue
            seen.add(key)
            pool.append(it)
    return pool, src


def _shared_name(a, b, min_len=3):
    """两个名字有没有足够长的公共片段。用来判断是不是同一处景区。

    「泉州大开元寺」和「泉州开元寺-仁寿塔」公共片段是「开元寺」。高德对同一个
    景区会返回多个 POI（正门、塔、纪念馆各一条），不去重的话一张行程表里
    会连着出现两个开元寺，用户看着像排错了。
    """
    a, b = (a or ""), (b or "")
    if not a or not b:
        return False
    shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
    for i in range(len(shorter) - min_len + 1):
        if shorter[i:i + min_len] in longer:
            return True
    return False


TRANSIT_HINTS = ("地铁站", "地铁口", "公交站", "停车场", "火车站", "高铁站",
                 "机场", "出入口", "售票处", "游客中心", "码头候船")


def _is_transit_node(p):
    """地铁站、停车场、售票处不是景点。高德搜「宽窄巷子」经常先返回地铁站。"""
    text = (p.get("type") or "") + (p.get("name") or "")
    return any(k in text for k in TRANSIT_HINTS)


def _balance(pois, per_type=3):
    """候选池按类型配比。

    高德搜「景点」经常一次给十几个公园/湿地，排五天就会变成「公园巡礼」。
    这里把同一类压到 per_type 个，把名额留给别的类型。
    """
    out, count = [], {}
    for p in pois:
        key = _type_key(p)
        if count.get(key, 0) >= per_type:
            continue
        count[key] = count.get(key, 0) + 1
        out.append(p)
    return out


def _dedupe(pois):
    """同一景区的多个 POI 只留第一个。坐标近 + 名字像，两条都满足才合并。

    只按坐标去重会误伤步行街上两个不同的馆；只按名字又会被「XX 寺」这种
    同名异地骗到。两个条件同时成立才合并，保守一点。
    """
    kept = []
    for p in pois:
        dup = False
        for q in kept:
            km = schedule.distance_km((p.get("lng"), p.get("lat")),
                                      (q.get("lng"), q.get("lat")))
            if km is None:
                continue
            # 120 米内就是同一个地方（景区的子景点常被高德单列一条），不必看名字；
            # 120~250 米还要名字像才合并，免得误伤步行街上两家不同的店
            same = km <= 0.12 or (km <= SAME_PLACE_KM and _shared_name(p.get("name"), q.get("name")))
            if same:
                dup = True
                break
        if not dup:
            kept.append(p)
    return kept


def _resolve_days(days, start, end_date):
    if end_date:
        try:
            days = (datetime.date.fromisoformat(end_date.strip()) - start).days + 1
        except ValueError:
            pass
    try:
        days = int(days or 2)
    except (TypeError, ValueError):
        days = 2
    return max(1, min(days, MAX_DAYS))


def _schedule_days(ranked, want_types, meal_pool, weather, start, days,
                   hotel, transport, interests, home):
    """排 days 天，返回逐日结构。

    抽成函数是因为预算不够时要换一套候选池（只留免费的）重排一次，
    排程逻辑只该有一份。
    """
    used, used_meal = set(), set()
    plan_days = []

    # ---- 排程：沿时间轴推进 ----
    used, used_meal = set(), set()
    plan_days = []

    for d in range(days):
        date = start + datetime.timedelta(days=d)
        ds = date.isoformat()
        w = weather.get(ds) or {}
        rainy = bool(w.get("rainy"))
        items, day_attr, day_meals = [], [], []
        outdoor_fallback = False
        closed_skipped = 0
        waits = []

        cursor = DAY_START
        prev_pt = home
        wd = date.weekday()
        day_types = set()      # 今天已经排过的类型，用来避免一天三个博物馆

        # ① 上午：从酒店出发，算上通勤再判断这地方开没开门
        pick, info, sk = _pick(ranked, want_types, used, prev_pt, cursor, transport, rainy,
                               False, weekday=wd, seen_types=day_types, strict_types=True)
        closed_skipped += sk
        if pick:
            used.add(pick["name"])
            day_types.add(_type_key(pick))
            if rainy and not _is_indoor(pick):
                outdoor_fallback = True
            attr = _attr(pick, info, "上午")
            day_attr.append(attr)
            if info["wait"] >= 15:
                waits.append("%s %s 才开门" % (pick["name"], schedule.hm(info["arrive"] + info["wait"])))
            cursor = info["depart"]
            prev_pt = (pick.get("lng"), pick.get("lat"))

        # ② 午餐：逛完再吃，但 11:30 前吃的算早午饭不是午饭
        lunch_at = max(cursor + MEAL_GAP, LUNCH_FROM)
        cursor = lunch_at + MEAL_MINUTES

        # ③ 下午
        pick, info, sk = _pick(ranked, want_types, used, prev_pt, cursor, transport, rainy,
                               False, weekday=wd, seen_types=day_types, strict_types=True)
        closed_skipped += sk
        if pick:
            used.add(pick["name"])
            day_types.add(_type_key(pick))
            if rainy and not _is_indoor(pick):
                outdoor_fallback = True
            attr = _attr(pick, info, "下午")
            day_attr.append(attr)
            if info["wait"] >= 15:
                waits.append("%s %s 才开门" % (pick["name"], schedule.hm(info["arrive"] + info["wait"])))
            cursor = info["depart"]
            prev_pt = (pick.get("lng"), pick.get("lat"))

        # ④ 晚餐：17:30 前吃完算下午茶，往后顺延
        dinner_at = max(cursor + MEAL_GAP, DINNER_FROM)

        # ④.5 傍晚：下午收得早就再补一个，别让人在酒店干等两小时晚饭
        if len(day_attr) < MAX_SPOTS_PER_DAY and dinner_at - cursor >= 150:
            pick, info, sk = _pick(ranked, want_types, used, prev_pt, cursor, transport, rainy,
                                   False, weekday=wd, seen_types=day_types, strict_types=True)
            closed_skipped += sk
            if pick and info["depart"] <= dinner_at - 30:
                used.add(pick["name"])
                day_types.add(_type_key(pick))
                if rainy and not _is_indoor(pick):
                    outdoor_fallback = True
                day_attr.append(_attr(pick, info, "傍晚"))
                if info["wait"] >= 15:
                    waits.append("%s %s 才开门" % (pick["name"], schedule.hm(info["arrive"] + info["wait"])))
                cursor = info["depart"]
                prev_pt = (pick.get("lng"), pick.get("lat"))
                dinner_at = max(cursor + MEAL_GAP, DINNER_FROM)

        cursor = dinner_at + MEAL_MINUTES

        # ⑤ 晚上：饭后一段。收尾晚于 21:30 就不排了，留白比硬塞好
        if len(day_attr) < MAX_SPOTS_PER_DAY:
            pick, info, sk = _pick(ranked, want_types, used, prev_pt, cursor, transport, rainy,
                                   True, weekday=wd, seen_types=day_types, strict_types=True)
            closed_skipped += sk
            if pick and info["depart"] > DAY_END:
                pick = None
            if pick:
                used.add(pick["name"])
                day_types.add(_type_key(pick))
                if rainy and not _is_indoor(pick):
                    outdoor_fallback = True
                day_attr.append(_attr(pick, info, "晚上"))

        # 三餐：时间跟着景点走，不再写死 08:00 / 12:00 / 18:30
        food_want = [i for i in (interests or []) if any(f in i for f in FOOD_INTERESTS)]
        for kind, clock, label in (("breakfast", 8 * 60, "早餐"),
                                   ("lunch", lunch_at, "午餐"),
                                   ("dinner", dinner_at, "晚餐")):
            rest = _meal_pick(meal_pool, kind, used_meal, food_want)
            if rest:
                used_meal.add(rest.get("name"))
            meal = _meal_row(kind, clock, label, rest,
                             {"breakfast": "酒店/街边早餐",
                              "lunch": "尝本地菜", "dinner": "本地菜馆"}[kind])
            day_meals.append(meal)
            items.append({"time": meal["time"], "slot": label, "name": meal["name"], "cat": "美食",
                          "cost": meal["cost"], "hours": 1,
                          "tip": "避开景区门口，往居民区走 300 米",
                          "lng": meal.get("lng"), "lat": meal.get("lat")})

        for a in day_attr:
            items.append({
                "time": a["arrival"], "slot": a["slot"], "name": a["name"],
                "cat": "景点" if a["category"] else "点位",
                "cost": a["ticket_price"], "hours": round(a["visit_duration"] / 60.0, 1),
                "tip": a["address"],
                "lng": a["lng"], "lat": a["lat"],
            })

        if not day_attr:
            items.append({
                "time": "09:00", "slot": "上午", "name": "自由活动 / 返程准备",
                "cat": "机动", "cost": 0, "hours": 3,
                "tip": "没有可排的点位，这段留给你临时发现的地方或休息",
            })

        items.sort(key=lambda x: x["time"])
        theme = "雨天室内为主" if rainy else ("兴趣优先" if interests else "经典路线")

        # 空档：最后一段结束到下一顿之间留太久，就明说，别让人以为还有安排
        gap_hint = ""
        if day_attr:
            last_end = schedule.parse_hm(day_attr[-1]["departure"], 0)
            later = [schedule.parse_hm(m["time"], 0) for m in day_meals
                     if schedule.parse_hm(m["time"], 0) >= last_end]
            if later and later[0] - last_end >= 120:
                gap_hint = "%s 之后到下一顿有 %d 小时空档，可回酒店歇会儿或临时加个点" % (
                    day_attr[-1]["departure"], (later[0] - last_end) // 60)

        bits = []
        if rainy:
            bits.append("当天有雨，室内点位已排完，剩余请按天气临时取舍" if outdoor_fallback
                        else "当天有雨，已把户外点位换成室内")
        if closed_skipped:
            bits.append("%d 个点位因营业时间对不上已跳过" % closed_skipped)
        if waits:
            bits.append("%s，到早了可在附近转转" % "、".join(waits[:2]))
        if not day_attr:
            bits.append("这天没排到合适点位，留作机动")
        elif gap_hint:
            bits.append(gap_hint)
        elif not rainy and not closed_skipped and not waits:
            bits.append("行程较松，可按体力加一两个点位")
        note = "；".join(bits) or "按时间轴排好，点与点之间已留通勤时间"

        # 一天的显示顺序（seq）：点位和餐按时刻交错。行组件靠它排，
        # 不靠时刻，所以用户拖动之后顺序能留得住
        merged = sorted(
            [(schedule.parse_hm(a.get("arrival") or a.get("time") or "", 0), 0, i)
             for i, a in enumerate(day_attr)]
            + [(schedule.parse_hm(m.get("time") or "", 0), 1, i)
               for i, m in enumerate(day_meals)],
            key=lambda x: (x[0], x[1]))
        for pos, (_t, _kind, i) in enumerate(merged):
            (day_meals if _kind else day_attr)[i]["seq"] = pos
        day_attr.sort(key=lambda a: a.get("seq", 0))
        day_meals.sort(key=lambda m: m.get("seq", 0))

        plan_days.append({
            "index": d + 1, "date": ds,
            "weekday": w.get("weekday") or ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][date.weekday()],
            "weather": w.get("weather") or "（暂无预报）",
            "tmax": w.get("tmax"), "tmin": w.get("tmin"), "rain_prob": w.get("rain_prob"),
            "theme": theme, "note": note,
            "attractions": day_attr, "meals": day_meals,
            "transportation": "",       # 空 = 继承整趟默认，别把每天写死
            "transport_cost": TRANSPORT_PER_DAY.get(transport, 20),
            "items": items,
        })

    return plan_days


@register("itinerary.build_plan",
          "根据目的地、天数、兴趣与预算生成逐日行程表（含天气提示、三餐、酒店、门票餐饮交通住宿四项预算），"
          "返回结构化行程卡片。", _SCHEMA)
def build_plan(destination, days=2, start_date=None, end_date=None, interests=None,
               budget=None, hotel_level="舒适", transport="公交"):
    interests = [str(i) for i in (interests or [])]
    want_types = _types_for(interests)
    # 只记第一次取数的时刻。后面的补搜（兴趣点不足时补景点、单独补餐厅）
    # 不该覆盖它，否则时间会一直往后跳，用户以为整份行程刚刷新过。
    stamps = {"poi": None, "weather": None, "hotel": None}

    try:
        start = datetime.date.fromisoformat((start_date or "").strip())
    except ValueError:
        start = datetime.date.today() + datetime.timedelta(days=1)
    days = _resolve_days(days, start, end_date)

    city = match_city(destination) or ((destination or "").strip() or "目的地")

    # ---- 候选点位：先去搜真实地点。搜不到才退回通用框架 ----
    # 注意：不能因为「城市不在 cities.json 里」就直接给模板——配了高德 Key 之后，
    # 全国任意城市都应该能搜到真实 POI。收不收录只影响本地降级数据集。
    # 候选要多备一些：营业时间对不上的点会被跳过，只按「天数×3」取容易后几天没点可排
    need = min(days * 6 + 8, 40)
    # 用户想逛吃购物时保留夜市小吃街；想看书古建时就别让它们占坑位
    want_eat = any(k in ("美食", "小吃", "夜游", "夜市", "购物") for k in (interests or []))
    pois, source = _gather(city, _keywords_for(interests), need, drop_meal_spots=not want_eat)
    stamps["poi"] = stamps["poi"] or _stamp()

    # 吃饭的地方归到三餐去，别占景点名额。用户说「想美食」是要吃得好，
    # 不是上午九点半去烧烤城——那种点位一旦进了景点池，排出来就很怪。
    food_pois = [p for p in pois if _is_food(p)]
    spots = [p for p in pois if not _is_food(p) and not _is_shop(p) and not _is_transit_node(p)]
    pois = [p for p in pois if not _is_transit_node(p)]
    if pois and not spots:
        # 兴趣全是吃的（比如只说「想美食」），景点就退回通用搜索
        spots, src2 = _gather(city, ["景点"], need)
        if spots:
            source = src2
    # 兴趣搜出来的点位往往偏少（「博物馆」一个词撑不起五天），后几天会用光，
    # 补一轮通用景点把池子垫厚
    if spots and len(spots) < max(6, need // 2):
        extra, _ = _gather(city, ["景点", "公园"], need)
        seen = {p.get("name") for p in spots}
        spots += [p for p in extra
                  if p.get("name") not in seen and not _is_food(p) and not _is_shop(p)]
    pois = spots or pois

    if pois:
        tagline = "按兴趣与口碑排序"
        generic = False
    else:
        pois = [
            {"name": "%s 老城区步行街" % city, "type": "购物", "address": "",
             "lng": None, "lat": None, "coord": "none", "rating": None,
             "cost": 0, "photos": [], "open_time": "", "id": ""},
            {"name": "%s 市博物馆" % city, "type": "科教文化;博物馆", "address": "",
             "lng": None, "lat": None, "coord": "none", "rating": None,
             "cost": 0, "photos": [], "open_time": "", "id": ""},
            {"name": "%s 城市公园" % city, "type": "公园", "address": "",
             "lng": None, "lat": None, "coord": "none", "rating": None,
             "cost": 0, "photos": [], "open_time": "", "id": ""},
        ]
        source, tagline, generic = "template", "通用行程框架", True

    # 高德对同一个景区会返回多个 POI，先去重再排序，否则一张表里两个开元寺
    pois = _dedupe(pois)

    # 点名要去的先搜一遍，直接置顶——类型打分保证不了它们进最终名单
    named = _named_places(interests)
    if named and not generic:
        must = []
        for kw in named:
            try:
                hits, _ = _gather(city, [kw], 2)
            except Exception:  # noqa: BLE001 搜不到就按普通兴趣处理
                hits = []
            # 每个点名地点只取第一条：第二条往往是同一景区的子景点或车站
            pick = next((h for h in hits if not _is_transit_node(h)), None)
            if pick:
                must.append(pick)
        if must:
            seen_must = {p.get("name") for p in must}
            pois = _dedupe(must + [p for p in pois if p.get("name") not in seen_must])

    ranked = _balance(sorted(pois, key=lambda p: -_score(p, want_types)), 3)

    # ---- 餐饮：先用景点搜索里捡出来的餐厅，不够再单搜一遍 ----
    meal_pool = list(food_pois)
    if not generic and source == "amap":
        more, _ = _gather(city, ["美食", "小吃"], min(days * 2 + 2, 20))
        seen = {p.get("name") for p in meal_pool}
        meal_pool += [p for p in more if p.get("name") not in seen]
    # 具体馆子排在前、美食街和夜市排在后：三餐给一家店名比给一条街有用
    meal_pool.sort(key=lambda p: 1 if any(
        h in (p.get("name") or "") for h in ("街", "广场", "美食城", "夜市")) else 0)

    # ---- 天气（拿不到不影响排程）----
    weather = {}
    if not generic:
        span = max(7, min((start - datetime.date.today()).days + days, 16))
        try:
            for w in get_forecast(city, span).get("days") or []:
                weather[w["date"]] = w
        except Exception:  # noqa: BLE001
            weather = {}
    stamps["weather"] = _stamp()

    # ---- 住宿先定：从哪儿出发决定第一天怎么走 ----
    # 不带 near 搜一次拿坐标，当每天出门的起点；排完再按首站补距离。
    # 只调一次 hotel.search，不因为排程反复请求外部接口。
    hotel = None
    hotel_source = None
    if budget:
        try:
            per_day = float(budget) / max(1, days)
        except (TypeError, ValueError):
            per_day = None
        # 住宿控制在每天预算的三成左右：超了就先降一档，钱留给吃和玩
        if per_day and hotel_level == "舒适" and per_day < 650:
            hotel_level = "经济"
        elif per_day and hotel_level == "豪华" and per_day < 1100:
            hotel_level = "舒适"

    if not generic:
        try:
            found = hotel_search(city=city, level=hotel_level, limit=3)
            hotel_source = found.get("source")
            if found.get("items"):
                hotel = dict(found["items"][0])
        except Exception:  # noqa: BLE001 酒店失败不影响行程主体
            hotel = None
    stamps["hotel"] = _stamp()
    home = (hotel.get("lng"), hotel.get("lat")) if hotel and hotel.get("lng") is not None else None

    # ---- 排程：沿时间轴推进 ----
    plan_days = _schedule_days(ranked, want_types, meal_pool, weather, start,
                               days, hotel, transport, interests, home)

    # ---- 酒店：补一个「离首站多远」，让人判断住这儿顺不顺路 ----
    # 前面已经搜过一次拿到了坐标，这里只做本地计算，不再请求外部接口。
    anchor = None
    for day in plan_days:
        for a in day["attractions"]:
            if a.get("lng") is not None:
                anchor = a
                break
        if anchor:
            break

    if hotel and anchor:
        km = schedule.distance_km((hotel.get("lng"), hotel.get("lat")),
                                  (anchor["lng"], anchor["lat"]))
        if km is not None:
            hotel["distance_km"] = km

    nights = max(0, days - 1)
    for i, day in enumerate(plan_days):
        if i < nights and hotel:
            day["hotel"] = hotel
            day["accommodation"] = "%s（%s档，约 %d 元/晚，估算）" % (
                hotel["name"], hotel["level"], hotel["price_per_night"])
        else:
            if i == 0 and nights > 0:
                day["accommodation"] = ("未配置 AMAP_KEY，暂无酒店推荐" if source == "local"
                                        else "未取到酒店信息")
            elif i < nights:
                day["accommodation"] = ""  # 同上一晚，不重复提示
            else:
                day["accommodation"] = "返程，无需住宿"
        day["description"] = "、".join(a["name"] for a in day["attractions"]) or "自由活动"

    # ---- 预算四拆 ----
    ticket = sum(a.get("ticket_price") or 0 for d in plan_days for a in d["attractions"])
    food = sum(m["cost"] for d in plan_days for m in d["meals"])
    hotel_cost = hotel["price_per_night"] * nights if hotel else 0
    transport_cost = sum(d["transport_cost"] for d in plan_days)
    total = ticket + food + hotel_cost + transport_cost
    summary = {
        "ticket_cost": ticket, "food_cost": food, "hotel_cost": hotel_cost,
        "transport_cost": transport_cost, "total_cost": total,
        "currency": "CNY", "per_day": int(round(total / float(days))),
        "notes": ["门票按高德人均消费字段累计，多数景点该字段为空，实际以景区公示为准",
                  "酒店价格为按档次估算，非实时房价",
                  "市内交通按「%s」估算，不含城际大交通" % transport],
    }
    if budget:
        try:
            b = float(budget)
            summary["budget"] = b
            summary["budget_ok"] = total <= b
        except (TypeError, ValueError):
            pass

    tips = ["门票与预约：博物馆类多为免费但需提前 1-3 天实名预约"]
    # 周一闭馆是国内博物馆的惯例，但高德多数 POI 不给这个字段。
    # 排程时不能硬判（会误杀照常开放的地方），只能在这里提醒一句。
    if any(datetime.date.fromisoformat(d["date"]).weekday() == 0 for d in plan_days):
        tips.append("行程里有周一：国内博物馆、部分纪念馆周一闭馆，出发前在官方渠道确认一下")
    if source == "local":
        tips.insert(0, "未配置 AMAP_KEY，点位来自本地示例数据，仅供演示")
    elif source == "empty":
        tips.insert(0, "「%s」没有检索到可用点位，行程可能为空；可换个说法或补充 AMAP_KEY" % city)
    if generic:
        tips.insert(0, "「%s」暂未收录，当前为通用框架，建议补充当地攻略后微调" % city)

    return {
        "destination": city, "matched": not generic, "tagline": tagline,
        "start_date": start.isoformat(), "days_count": days,
        "interests": interests, "days": plan_days, "summary": summary, "tips": tips,
        "local_transport": transport,
        "poi_source": source, "hotel": hotel,
        "weather_source": "open-meteo.com" if weather else "未取到预报",
        # 纯追加字段：把「数据来自哪、几点取的」摆到台面上
        "sources": [
            _source_row("poi", source, stamps["poi"]),
            _source_row("weather", "open-meteo.com" if weather else "未取到预报",
                        stamps["weather"]),
            _source_row("hotel", hotel_source or ("template" if generic else "empty"),
                        stamps["hotel"]),
        ],
        "transit_note": "通勤耗时为直线距离 × 路网系数估算，非实时路况",
    }
