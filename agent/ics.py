# -*- coding: utf-8 -*-
"""把行程导成 .ics。只用标准库。

两个硬要求别省：
1. 行宽不超过 75 字节，超出必须折行（RFC 5545 §3.1）。中文一个字符占 3 字节，
   一行写两三个景点名就超了，不折行有些日历客户端会直接拒收。
2. UID 必须唯一。重复导入时客户端按 UID 去重，全用同一个 UID 会把多个事件合并成一个。
"""
import datetime

PRODID = "-//BMPT//ZhiXing//CN"


def _esc(text):
    """属性值里的反斜杠、分号、逗号、换行都要转义，否则一条 SUMMARY 会截断整个事件。"""
    s = str(text or "")
    s = s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
    return s.replace("\r\n", "\\n").replace("\n", "\\n").replace("\r", "\\n")


def _fold(line):
    """按字节折行，且不切断多字节字符。"""
    raw = line.encode("utf-8")
    if len(raw) <= 75:
        return line
    parts, start, limit = [], 0, 75
    while start < len(raw):
        end = min(start + limit, len(raw))
        # 0x80-0xBF 是 UTF-8 续字节，切在这里会把汉字劈开
        while end < len(raw) and (raw[end] & 0xC0) == 0x80:
            end -= 1
        parts.append(raw[start:end].decode("utf-8"))
        start = end
        limit = 74  # 续行开头那个空格也算一个字节
    return "\r\n ".join(parts)


def _stamp_time(date_text, clock):
    """"2026-12-03" + "09:31" -> "20261203T093100"（本地浮动时间，不带 TZID）。"""
    date_text = (date_text or "").strip()
    clock = (clock or "").strip()
    if len(clock) == 4:
        clock = "0" + clock
    if len(clock) < 5:
        return None
    try:
        day = datetime.date.fromisoformat(date_text)
        hour, minute = int(clock[:2]), int(clock[3:5])
    except (ValueError, TypeError):
        return None
    return "%04d%02d%02dT%02d%02d00" % (day.year, day.month, day.day, hour, minute)


def _event(lines, uid, start, end, summary, location=None, geo=None, desc=None):
    block = ["BEGIN:VEVENT", "UID:" + uid, "DTSTAMP:" + lines["stamp"],
             "DTSTART:" + start, "DTEND:" + end,
             "SUMMARY:" + _esc(summary)]
    if location:
        block.append("LOCATION:" + _esc(location))
    if geo:
        block.append("GEO:%s;%s" % geo)
    if desc:
        block.append("DESCRIPTION:" + _esc(desc))
    block.append("END:VEVENT")
    return block


def build(plan, trip_id):
    plan = plan or {}
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    ctx = {"stamp": now}
    out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:" + PRODID,
           "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
           "X-WR-CALNAME:" + _esc("%s 行程" % (plan.get("destination") or "旅行"))]

    for day in plan.get("days") or []:
        date_text = day.get("date")
        idx = day.get("index")
        for i, a in enumerate(day.get("attractions") or []):
            if a.get("skipped"):
                continue
            start = _stamp_time(date_text, a.get("arrival") or a.get("time"))
            if not start:
                continue
            end = _stamp_time(date_text, a.get("departure"))
            if not end:
                # 没有离开时刻就按停留时长补一个，否则客户端会给它套一小时的默认值
                try:
                    base = datetime.datetime.strptime(start, "%Y%m%dT%H%M%S")
                    minutes = int(a.get("visit_duration") or 90)
                    end = (base + datetime.timedelta(minutes=minutes)).strftime("%Y%m%dT%H%M%S")
                except ValueError:
                    end = start
            desc = "停留 %s 分钟 · 门票 ¥%s" % (a.get("visit_duration") or "—",
                                              a.get("ticket_price") or 0)
            if a.get("transit_min"):
                desc += " · 从上一站 %s 分钟" % a["transit_min"]
            geo = None
            if a.get("lat") is not None and a.get("lng") is not None:
                geo = (a.get("lat"), a.get("lng"))
            out += _event(ctx, "trip-%s-d%s-%s@zhixing" % (trip_id, idx, i),
                          start, end, a.get("name") or "景点",
                          a.get("address"), geo, desc)

        for i, m in enumerate(day.get("meals") or []):
            start = _stamp_time(date_text, m.get("time"))
            if not start:
                continue
            try:
                base = datetime.datetime.strptime(start, "%Y%m%dT%H%M%S")
                end = (base + datetime.timedelta(minutes=60)).strftime("%Y%m%dT%H%M%S")
            except ValueError:
                continue
            out += _event(ctx, "trip-%s-d%s-meal%s@zhixing" % (trip_id, idx, i),
                          start, end, m.get("slot") or m.get("name") or "用餐",
                          m.get("address") or m.get("name"),
                          (m.get("lat"), m.get("lng")) if m.get("lng") is not None else None,
                          "人均 ¥%s" % (m.get("cost") or 0))

    out.append("END:VCALENDAR")
    return "\r\n".join(_fold(line) for line in out) + "\r\n"
