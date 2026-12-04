# -*- coding: utf-8 -*-
"""不依赖 Pi 的模型编排：直接对 OpenAI 兼容接口发 tools，自己跑工具循环。

为什么要这一层：Pi 0.74 起官方移除了 MCP，模型拿不到工具，只能把调用写成
「<mcp__zhixing__weather_get_forecast/>」这样的文字。与其等一个不存在的扩展，
不如用项目自己的注册表直接调模型——工具本来就是我们的，少一层反而稳。

对外只暴露 respond(text, context, on_tool)，返回 (reply, steps, cards)，
和 Pi 链路结构一致，编排层不用区分。
"""
import json
import time
import urllib.error
import urllib.request

import config
from mcp import registry

MAX_ROUNDS = 5
MAX_TOOL_CHARS = 24000

# Pi 里工具名带 mcp__zhixing__ 前缀，SYSTEM.md 也按这个名字写。
# 直接沿用，模型照提示词调就行；执行前再映射回真名。
_PREFIX = "mcp__zhixing__"
_NAME_MAP = {}

_CARDS = {
    "itinerary.build_plan": "itinerary",
    "itinerary.revise": "itinerary",
    "weather.get_forecast": "weather",
    "route.plan_route": "route",
    "hotel.search": "hotel",
    "poi.search_places": "poi",
    "poi.get_detail": "poi",
}


def _exposed(name):
    return _PREFIX + name.replace(".", "_")


def _tools_payload():
    out = []
    for t in registry.list_tools():
        exposed = _exposed(t["name"])
        _NAME_MAP[exposed] = t["name"]
        out.append({
            "type": "function",
            "function": {
                "name": exposed,
                "description": t["description"],
                "parameters": t.get("inputSchema") or {"type": "object", "properties": {}},
            },
        })
    return out


def _system_prompt():
    path = getattr(config, "PI_SYSTEM_PROMPT", "") or "%s/SYSTEM.md" % config.BASE_DIR
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except OSError:
        return "你是「智行」，出行规划助手。先调工具拿真实数据，再给结论。"


def _chat(messages, tools):
    body = json.dumps({
        "model": config.LLM_MODEL,
        "messages": messages,
        "tools": tools,
        "tool_choice": "auto",
        "temperature": 0.3,
        "max_tokens": 2500,
    }).encode("utf-8")
    req = urllib.request.Request(
        config.LLM_BASE_URL.rstrip("/") + "/chat/completions", data=body,
        headers={"Authorization": "Bearer " + config.LLM_API_KEY,
                 "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=config.LLM_TIMEOUT + 30) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        raise RuntimeError("模型接口 %s：%s" % (e.code, detail))


def _text_of(result):
    for c in (result or {}).get("content") or []:
        if isinstance(c, dict) and c.get("type") == "text":
            return (c.get("text") or "").strip()[:300]
    return ""


def _args(raw):
    try:
        val = json.loads(raw or "{}")
        return val if isinstance(val, dict) else {}
    except ValueError:
        return {}


def _summarize(name, data):
    if not isinstance(data, dict) or not data:
        return "已返回结果"
    if name == "weather.get_forecast":
        d = (data.get("days") or [{}])[0]
        return "%s：%s %s~%s℃ 降水 %s%%" % (
            data.get("city"), d.get("weather"), d.get("tmin"), d.get("tmax"), d.get("rain_prob"))
    if name == "route.plan_route":
        return "%s → %s：%s 公里 / %s 分钟" % (
            data.get("origin"), data.get("destination"), data.get("distance_km"), data.get("duration_min"))
    if name in ("itinerary.build_plan", "itinerary.revise"):
        s = data.get("summary") or {}
        n = sum(len(d.get("attractions") or []) for d in data.get("days") or [])
        return "%s %s 天，%s 个景点，约 %s 元" % (
            data.get("destination"), data.get("days_count"), n, s.get("total_cost"))
    if name == "poi.search_places":
        return "%s「%s」找到 %s 个地点" % (data.get("city"), data.get("keywords"), data.get("count"))
    if name == "hotel.search":
        items = data.get("items") or []
        return "%s：%s 元/晚（估算）" % (data.get("city"), (items[0] or {}).get("price_per_night") if items else "—")
    return "已返回结构化结果"


def _collect(cards, name, data):
    ctype = _CARDS.get(name)
    if not ctype:
        return
    if ctype == "poi":
        for card in cards:
            if card.get("type") == "poi":
                seen = {i.get("name") for i in card["data"]["items"]}
                for it in data.get("items") or []:
                    if it.get("name") and it["name"] not in seen:
                        card["data"]["items"].append(it)
                        seen.add(it["name"])
                card["data"]["items"] = card["data"]["items"][:12]
                card["data"]["count"] = len(card["data"]["items"])
                return
        cards.append({"type": "poi", "data": {
            "city": data.get("city"), "keywords": data.get("keywords") or "多个关键词",
            "items": (data.get("items") or [])[:12],
            "source": data.get("source"), "count": data.get("count") or 0}})
        return
    cards.append({"type": ctype, "data": data})


def respond(text, context=None, on_tool=None):
    """跑一轮对话：模型要工具就执行，直到它给出最终回答。

    on_tool(name, args, ok) 只用于往前端推进度，不影响结果。
    """
    if not (config.LLM_API_KEY and config.LLM_BASE_URL and config.LLM_MODEL):
        raise RuntimeError("没有配置模型 Key")

    tools = _tools_payload()
    messages = [{"role": "system", "content": _system_prompt()}]
    if context:
        messages.append({"role": "system", "content": context})
    messages.append({"role": "user", "content": text})

    steps, cards = [], []
    for _round in range(MAX_ROUNDS):
        data = _chat(messages, tools)
        msg = ((data.get("choices") or [{}])[0]).get("message") or {}
        calls = msg.get("tool_calls") or []
        if not calls:
            return (msg.get("content") or "").strip(), steps, cards

        messages.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
        for call in calls:
            fn = call.get("function") or {}
            exposed = fn.get("name") or ""
            name = _NAME_MAP.get(exposed) or exposed.replace(_PREFIX, "").replace("_", ".", 1)
            args = _args(fn.get("arguments"))
            started = time.time()
            payload = {}
            try:
                result, _cached = registry.call_tool(name, args)  # 第二值是缓存命中，不是错误标志
                payload = result.get("structuredContent") or {}
                is_err = bool(result.get("isError"))
                if is_err:
                    payload = {"error": _text_of(result) or "工具返回错误",
                               "instruction": "这项数据没取到。回答时必须如实说明，不要编造具体数值。"}
            except Exception as e:  # noqa: BLE001 单个工具失败不该中断整轮
                is_err = True
                payload = {"error": "%s: %s" % (type(e).__name__, e),
                           "instruction": "这项数据没取到。回答时必须如实说明，不要编造具体数值。"}
            step = {
                "title": "调用工具 %s" % name, "kind": "tool", "tool": name,
                "arguments": args, "ok": not is_err,
                "elapsed_ms": int((time.time() - started) * 1000),
                "summary": ("失败：" + str(payload.get("error"))[:120]) if is_err else _summarize(name, payload),
            }
            steps.append(step)
            if on_tool:
                try:
                    on_tool(step)
                except Exception:  # noqa: BLE001 进度回调失败不影响结果
                    pass
            if not is_err:
                _collect(cards, name, payload)
            messages.append({
                "role": "tool", "tool_call_id": call.get("id") or exposed,
                "content": json.dumps(payload or {}, ensure_ascii=False)[:MAX_TOOL_CHARS],
            })

    return "这一轮工具调用次数太多，先停在这里。你可以把需求说得更具体一点。", steps, cards
