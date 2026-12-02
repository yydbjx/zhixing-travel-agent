# -*- coding: utf-8 -*-
"""行程体检：先用可判定的规则跑一遍，再接模型做语义复核。

规则这半边是确定的——同样的行程永远得到同样的分数，不随模型波动。
模型那半边只追加「建议」，不参与扣分：它说「这家酒店评分偏低」是主观判断，
把它算进等级会让评分失去可比性。
"""
from mcp.tools import schedule

from . import checker

# 编号 -> (扣分, 说明)。文案在下面每条命中时单独写，因为要说清「哪一天、哪个点」。
WEIGHTS = {
    "OPEN_CONFLICT": 25,
    "OVERLOADED": 10,
    "FAR_JUMP": 10,
    "RAIN_OUTDOOR": 15,
    "OVER_BUDGET": 20,
    "LONG_GAP": 5,
    "NO_SPOTS": 15,
}

MAX_SPOTS = 3
FAR_KM = 15.0
GAP_MIN = 180
MEAL_MINUTES = 60


def _grade(score):
    if score >= 85:
        return "A"
    if score >= 70:
        return "B"
    return "C"


def _open_conflict(a):
    """到达时间是否落在营业窗口里。没写营业时间的点不判——不猜。"""
    if not a.get("open_known"):
        return None
    windows = schedule.parse_open(a.get("open_time"))
    if not windows:
        return None
    arrive = schedule.parse_hm(a.get("arrival") or a.get("time"), -1)
    if arrive < 0:
        return None
    if any(start <= arrive < end for start, end in windows):
        return None
    opens = min(start for start, _end in windows)
    closes = max(end for _start, end in windows)
    if arrive < opens:
        return "%s 到，但 %s 才开门" % (a.get("arrival"), schedule.hm(opens))
    if arrive >= closes:
        return "%s 到，但 %s 已关门" % (a.get("arrival"), schedule.hm(closes))
    return "%s 到，此时不在营业时段（%s）" % (a.get("arrival"), a.get("open_time"))


def _timeline(day):
    """把景点与三餐揉成一条时间线，用来找空档。"""
    rows = []
    for a in day.get("attractions") or []:
        if a.get("skipped"):
            continue
        start = schedule.parse_hm(a.get("arrival") or a.get("time"), -1)
        end = schedule.parse_hm(a.get("departure"), -1)
        if start >= 0 and end > start:
            rows.append((start, end, a.get("name")))
    for m in day.get("meals") or []:
        start = schedule.parse_hm(m.get("time"), -1)
        if start >= 0:
            rows.append((start, start + MEAL_MINUTES, m.get("name")))
    rows.sort(key=lambda r: r[0])
    return rows


def check(plan, user_text="", use_model=True):
    """返回 {score, grade, issues}。issues 里 level=warn 参与扣分，suggest 不参与。"""
    issues = []
    score = 100
    days = (plan or {}).get("days") or []

    def hit(code, day, name, message):
        nonlocal score
        score -= WEIGHTS.get(code, 0)
        issues.append({"level": "warn", "code": code, "message": message,
                       "day": day, "name": name})

    for day in days:
        idx = day.get("index")
        attrs = [a for a in day.get("attractions") or [] if not a.get("skipped")]

        if not attrs:
            hit("NO_SPOTS", idx, None, "D%s 没排到点位，这天会空着" % idx)

        if len(attrs) > MAX_SPOTS:
            hit("OVERLOADED", idx, None,
                "D%s 排了 %d 个点，三个以上基本走不完" % (idx, len(attrs)))

        for a in attrs:
            reason = _open_conflict(a)
            if reason:
                hit("OPEN_CONFLICT", idx, a.get("name"), "D%s「%s」%s" % (idx, a.get("name"), reason))
                break  # 一天报一条就够，别让同一类问题把分数刷爆

        for prev, cur in zip(attrs, attrs[1:]):
            km = cur.get("transit_km") or 0
            if km > FAR_KM:
                hit("FAR_JUMP", idx, cur.get("name"),
                    "D%s「%s」到「%s」相距 %s 公里，来回要小半天" % (
                        idx, prev.get("name"), cur.get("name"), km))
                break

        rain = day.get("rain_prob") or 0
        outdoor = [a.get("name") for a in attrs if not a.get("indoor")]
        if rain >= 60 and outdoor:
            hit("RAIN_OUTDOOR", idx, outdoor[0],
                "D%s 降水 %s%%，仍排了户外点位（%s）" % (idx, rain, "、".join(outdoor[:2])))

        rows = _timeline(day)
        for prev, cur in zip(rows, rows[1:]):
            gap = cur[0] - prev[1]
            if gap > GAP_MIN:
                hit("LONG_GAP", idx, cur[2],
                    "D%s 从「%s」到「%s」空了 %d 分钟" % (idx, prev[2], cur[2], gap))
                break

    summary = (plan or {}).get("summary") or {}
    budget = summary.get("budget")
    total = summary.get("total_cost") or 0
    if budget:
        try:
            over = float(total) - float(budget)
        except (TypeError, ValueError):
            over = 0
        if over > 0:
            hit("OVER_BUDGET", None, None,
                "超出预算 %d 元（预算 %s，预计 %s）" % (round(over), budget, total))

    score = max(0, score)

    # 语义复核只加建议、不扣分。模型挂了就是没有建议，体检本身照常出结果。
    if use_model:
        try:
            for item in checker.review(plan, user_text):
                issues.append({"level": "suggest", "code": "MODEL_REVIEW",
                               "message": item.get("text") or "",
                               "day": None, "name": None})
        except Exception:  # noqa: BLE001
            pass

    return {"score": score, "grade": _grade(score), "issues": issues,
            "counts": {"warn": sum(1 for i in issues if i["level"] == "warn"),
                       "suggest": sum(1 for i in issues if i["level"] == "suggest")}}
