# -*- coding: utf-8 -*-
"""一次性数据迁移：给老行程补上「行顺序」这套字段。

跑之前的样子：一天只有 attractions / meals 两个数组，页面按时刻排，
拖动只能碰点位，餐厅和备注永远是「跟着时刻走」的配角。

跑之后：
    attractions[i].seq / meals[i].seq   行顺序（点位、餐、备注共用一条）
    notes[]                             每天的备注变成可排的条目
    meals[i].photos                     餐厅缩略图（只给指定行程补，避免打爆高德配额）

用法：
    python scripts/migrate_rows.py                # 全部行程补 seq / notes
    python scripts/migrate_rows.py 88 --photos    # 顺带给 88 号行程补餐厅图
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import db  # noqa: E402
from mcp.tools import poi as poi_tool  # noqa: E402
from mcp.tools import recalc  # noqa: E402


def _migrate_notes(plan):
    """user_note 是一句话，挪成 notes[]；老字段留着当镜像，别的模块还在读。"""
    changed = False
    for day in plan.get("days") or []:
        text = (day.get("user_note") or "").strip()
        if not text:
            continue
        notes = day.get("notes")
        if not notes:
            day["notes"] = [{"text": text, "seq": 24 * 60 + 1}]
            changed = True
    return changed


def _fill_meal_photos(plan):
    """餐厅行要有图、要能点开详情，才和景点行是一套。

    按名字在它自己的坐标附近搜一次：补图、补评分，顺手把 poi_id 记下来
    （老行程的餐没有 poi_id，点开详情就查不到东西）。
    """
    city = plan.get("destination") or ""
    filled = 0
    for day in plan.get("days") or []:
        for meal in day.get("meals") or []:
            if meal.get("photos") and meal.get("poi_id"):
                continue
            if not meal.get("name"):
                continue
            args = {"city": city, "keywords": meal["name"], "limit": 3}
            if meal.get("lng") is not None:
                args.update({"near_lng": meal["lng"], "near_lat": meal["lat"], "radius_m": 1500})
            try:
                items = (poi_tool.search_places(**args) or {}).get("items") or []
            except Exception as exc:  # noqa: BLE001 一手资料拿不到就别卡住迁移
                print("   [warn] %s：%s" % (meal.get("name"), exc))
                continue
            hit = next((x for x in items if x.get("photos")), None) or (items[0] if items else None)
            if not hit:
                print("   [miss] %s" % meal.get("name"))
                continue
            if hit.get("photos"):
                meal["photos"] = list(hit["photos"])[:3]
            meal["poi_id"] = hit.get("id") or meal.get("poi_id") or ""
            if not meal.get("rating"):
                meal["rating"] = hit.get("rating")
            if not meal.get("address"):
                meal["address"] = hit.get("address") or ""
            filled += 1
            time.sleep(0.35)  # 高德个人 Key 的 QPS 很低
    return filled


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    with_photos = "--photos" in sys.argv
    only = set(int(a) for a in args) if args else None

    db._connect()  # noqa: SLF001 建表/迁移
    rows = db.list_trips(1, limit=500)
    done = 0
    for trip in rows:
        tid = trip["id"]
        if only and tid not in only:
            continue
        got = db.get_trip(tid, 1)
        if not got:
            continue
        plan = got["plan"] or {}
        notes_changed = _migrate_notes(plan)
        photos = _fill_meal_photos(plan) if with_photos else 0
        # recompute 会顺手把 seq 编号补齐、把数组按 seq 排好
        fresh = recalc.recompute(plan)
        db.update_trip_plan(tid, 1, fresh)
        done += 1
        print("trip %s：seq 已补，备注%s，餐厅图 %d 张" % (
            tid, "已迁移" if notes_changed else "无", photos))
    print("完成 %d 个行程" % done)


if __name__ == "__main__":
    main()
