"""把老的「每天写死一个交通方式」迁到三层继承。

以前每个 day 都存了自己的 transportation，改整趟默认时会一天一天改。
现在 day.transportation 留空表示「继承整趟」，所以把与整趟默认相同的那些清空，
真正单独设过的天保留成覆盖。

    python scripts/migrate_transport.py          # 全部行程
    python scripts/migrate_transport.py 88 70    # 指定行程
"""

import json
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from mcp.tools import recalc  # noqa: E402

DB = "data/zhixing.db"


def migrate(plan):
    days = plan.get("days") or []
    trip = (plan.get("local_transport") or "").strip()
    if not trip:
        trip = next((d.get("transportation") or "" for d in days
                     if (d.get("transportation") or "").strip()), "") or "公交"
        plan["local_transport"] = trip
    changed = 0
    for d in days:
        own = (d.get("transportation") or "").strip()
        if own == trip:
            # 和整趟一样：没必要单独记，清掉才能跟着整趟走
            d["transportation"] = ""
            changed += 1
    return plan, changed


def main(argv):
    ids = [int(x) for x in argv[1:] if x.isdigit()] or None
    conn = sqlite3.connect(DB)
    rows = conn.execute("SELECT id, plan_json FROM trips").fetchall()
    total = 0
    for tid, raw in rows:
        if ids and tid not in ids:
            continue
        plan = json.loads(raw)
        plan, changed = migrate(plan)
        fresh = recalc.recompute(plan)
        conn.execute("UPDATE trips SET plan_json = ? WHERE id = ?",
                     (json.dumps(fresh, ensure_ascii=False), tid))
        total += 1
        print("trip %-4s 整趟=%s 清掉 %d 天覆盖" % (tid, fresh.get("local_transport"), changed))
    conn.commit()
    print("共处理 %d 份" % total)


if __name__ == "__main__":
    main(sys.argv)
