# -*- coding: utf-8 -*-
"""地点的「AI 参考」：只拿高德返回的字段说话，写两三句给人看的建议。

为什么需要这个：高德 Web 服务不提供点评正文（featured_reviews 常年是空数组），
所以详情页里能放的真实「评价」只有评分、人均、菜系和食客常点标签。
再补一段 AI 参考有用，但必须显式标注是生成的、不是真实点评——
否则用户会把它当成别人的评价读，那就是编造。
"""
import json
import urllib.error
import urllib.request

import config

_CACHE = {}
MAX_CHARS = 220

_SYSTEM = (
    "你在帮一位游客快速判断某个地点值不值得去。只根据给定的字段说话："
    "不要补充你没被提供的营业信息、价格、菜品或传闻；不要引用任何评论；"
    "不要说「据评价」「网友说」。写成 2 句口语化的建议，第一句说适合谁、"
    "该点什么或看什么，第二句说一个实际的注意点。总字数不超过 90 字。"
)


def _facts(poi):
    bits = []
    name = (poi.get("name") or "").strip()
    if name:
        bits.append("名称：%s" % name)
    if poi.get("keytag"):
        bits.append("类别/菜系：%s" % poi["keytag"])
    if poi.get("type"):
        bits.append("高德分类：%s" % poi["type"])
    if poi.get("rating"):
        bits.append("评分：%s" % poi["rating"])
    if poi.get("cost"):
        bits.append("人均：%s 元" % poi["cost"])
    if poi.get("open_time"):
        bits.append("营业时间：%s" % poi["open_time"])
    if poi.get("address"):
        bits.append("地址：%s" % poi["address"])
    tags = [t for t in (poi.get("tags") or []) if t]
    if tags:
        bits.append("食客常点/标签：%s" % "、".join(tags[:12]))
    return "\n".join(bits)


def summarize(poi):
    name = (poi or {}).get("name") or ""
    if not name:
        return ""
    key = "%s|%s|%s" % (poi.get("id") or name, poi.get("rating"), poi.get("cost"))
    if key in _CACHE:
        return _CACHE[key]
    if not (config.LLM_API_KEY and config.LLM_BASE_URL and config.LLM_MODEL):
        return ""

    body = json.dumps({
        "model": config.LLM_MODEL,
        "messages": [
            {"role": "system", "content": _SYSTEM},
            {"role": "user", "content": _facts(poi)},
        ],
        "temperature": 0.4,
        # 这个模型会先写一段思考再给正文；220 会被思考吃光，正文为空。
        # 实测思考约 200 token，留 800 足够且不会明显变慢。
        "max_tokens": 800,
    }).encode("utf-8")
    req = urllib.request.Request(
        config.LLM_BASE_URL.rstrip("/") + "/chat/completions", data=body,
        headers={"Authorization": "Bearer " + config.LLM_API_KEY,
                 "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            data = json.loads(r.read().decode("utf-8"))
    except (urllib.error.URLError, ValueError, OSError):
        return ""

    msg = ((data.get("choices") or [{}])[0]).get("message") or {}
    text = (msg.get("content") or "").strip()
    if not text:
        return ""
    text = text.replace("**", "").replace("\n", " ").strip()
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS].rstrip("，。 ") + "…"
    _CACHE[key] = text
    return text
