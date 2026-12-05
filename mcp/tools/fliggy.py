# -*- coding: utf-8 -*-
"""MCP 工具：hotel.quote —— 飞猪（FlyAI）实时房价。

和高德那套的区别：高德只有酒店 POI，没有价格，hotel.search 返回的是按档位
估的价（price_estimated=True）。这里的价格来自飞猪官方商品库的实时报价，
带入住/退房日期，是能点进去下单的真价。

实现走 FlyAI 官方 CLI（npm i -g @fly-ai/flyai-cli）而不是自己拼 HTTP：
鉴权和参数格式是平台侧的私有约定，跟着官方 CLI 走才不会被悄悄改掉。
"""
import json
import os
import shutil
import subprocess
import time

import config

from ..registry import ToolError, register

_TIMEOUT = 35
_DATE_RE = None

_SCHEMA = {
    "type": "object",
    "properties": {
        "city": {"type": "string", "description": "目的地城市，如 泉州"},
        "check_in": {"type": "string", "description": "入住日期 YYYY-MM-DD（可选）"},
        "check_out": {"type": "string", "description": "退房日期 YYYY-MM-DD（可选）"},
        "keywords": {"type": "string", "description": "关键词，如 西街 / 民宿"},
        "poi": {"type": "string", "description": "按附近景点筛选，如 开元寺"},
        "max_price": {"type": "integer", "description": "每晚价格上限（元）"},
        "stars": {"type": "string", "description": "星级，逗号分隔，如 4,5"},
        "sort": {"type": "string", "description": "排序：price_asc / price_desc / rate_desc / distance_asc"},
        "limit": {"type": "integer", "description": "返回条数 1-20，默认 10"},
    },
    "required": ["city"],
}


def _cli():
    path = shutil.which("flyai")
    if not path:
        raise ToolError("没装飞猪 CLI。先跑 npm i -g @fly-ai/flyai-cli，"
                        "再用 flyai config set FLYAI_API_KEY <你的 Key> 配好凭据。")
    return path


def _call(args, timeout=_TIMEOUT):
    env = dict(os.environ)
    if config.FLYAI_API_KEY:
        env["FLYAI_API_KEY"] = config.FLYAI_API_KEY
    try:
        proc = subprocess.run([_cli()] + args, capture_output=True, text=True,
                              timeout=timeout, env=env, encoding="utf-8", errors="replace")
    except subprocess.TimeoutExpired:
        raise ToolError("飞猪接口超时（%d 秒），稍后再试" % timeout)
    out = (proc.stdout or "").strip()
    if not out:
        raise ToolError((proc.stderr or "飞猪没有返回内容").strip()[:200])
    try:
        data = json.loads(out.splitlines()[-1])
    except ValueError:
        raise ToolError("飞猪返回的不是 JSON：%s" % out[:160])
    if data.get("status") not in (0, None):
        raise ToolError("飞猪返回失败：%s" % (data.get("message") or "未知原因"))
    return data.get("data") or {}


def _hm(text):
    """「¥618」→ 618；拿不到就 None，别拿 0 冒充免费房。"""
    digits = "".join(ch for ch in str(text or "") if ch.isdigit() or ch == ".")
    try:
        return int(round(float(digits))) if digits else None
    except ValueError:
        return None


def _num(text):
    try:
        return float(text) if text not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _days_between(a, b):
    try:
        fmt = "%Y-%m-%d"
        return int((time.mktime(time.strptime(b, fmt)) - time.mktime(time.strptime(a, fmt))) // 86400)
    except (TypeError, ValueError):
        return None


@register("hotel.quote",
          "查飞猪实时房价（真实可下单的报价，带入住/退房日期）。返回酒店名、每晚价、"
          "地址、评分、图片与下单链接；与按档位估算的 hotel.search 不是一回事。",
          _SCHEMA)
def quote(city, check_in=None, check_out=None, keywords=None, poi=None,
          max_price=None, stars=None, sort=None, limit=10):
    city = (city or "").strip()
    if not city:
        raise ToolError("city 不能为空")
    for label, value in (("check_in", check_in), ("check_out", check_out)):
        if value:
            try:
                time.strptime(value, "%Y-%m-%d")
            except ValueError:
                raise ToolError("%s 要写成 YYYY-MM-DD，收到的是 %s" % (label, value))
    if check_in and check_out and check_out <= check_in:
        raise ToolError("退房日期要晚于入住日期")

    args = ["search-hotel", "--dest-name", city]
    if check_in:
        args += ["--check-in-date", check_in]
    if check_out:
        args += ["--check-out-date", check_out]
    if keywords:
        args += ["--key-words", keywords]
    if poi:
        args += ["--poi-name", poi]
    if max_price:
        args += ["--max-price", str(int(max_price))]
    if stars:
        args += ["--hotel-stars", str(stars)]
    if sort in ("price_asc", "price_desc", "rate_desc", "distance_asc", "no_rank"):
        args += ["--sort", sort]

    data = _call(args)
    rows = data.get("itemList") or []
    limit = max(1, min(20, int(limit or 10)))
    items = []
    for row in rows[:limit]:
        items.append({
            "name": row.get("name") or "",
            "price": _hm(row.get("price")),
            "price_text": row.get("price") or "",
            "address": row.get("address") or "",
            "photo": row.get("mainPic") or "",
            "score": _num(row.get("score")),
            "star": row.get("star") or "",
            "nearby": row.get("interestsPoi") or "",
            "url": row.get("detailUrl") or "",
            "lng": _num(row.get("longitude")),
            "lat": _num(row.get("latitude")),
        })
    return {
        "source": "fliggy",
        "real_price": True,
        "city": city,
        "check_in": check_in or "",
        "check_out": check_out or "",
        "nights": _days_between(check_in, check_out) if (check_in and check_out) else None,
        "count": len(items),
        "items": items,
    }
