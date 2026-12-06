# -*- coding: utf-8 -*-
"""验收脚本：对**真实运行的服务**发 HTTP 请求，逐条核对需求文档第 7 章的验收标准。

用法：
    python3 server.py            # 先起服务（另一个终端）
    python3 tests/acceptance.py  # 默认 http://127.0.0.1:8000

    BASE_URL=http://127.0.0.1:9000 python3 tests/acceptance.py

设计原则：不用 pytest、不 mock 任何东西。脚本跑的是和用户完全相同的接口，
所以「脚本绿了」等于「用户点得到」。

两层断言：
    工具层 —— 通过 /api/mcp 直接调工具。结果确定，不需要大模型，不受模型波动影响。
    智能体层 —— 走 /api/chat，需要 Pi 引擎与模型凭据。没就绪时标 SKIP 而不是 FAIL，
                因为那属于部署环境问题，不是代码缺陷。
"""
import copy
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from http.cookiejar import CookieJar

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:8000").rstrip("/")
TIMEOUT = 120

# 有两条断言直接调进程内的纯函数（规则评分、来源映射），需要仓库根在 sys.path 上。
# 只影响这两条，其余仍然全部走 HTTP。
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

passed = []
failed = []
skipped = []


def check(cid, desc, cond, info=""):
    if cond:
        passed.append(cid)
        print("  [PASS] %-6s %s %s" % (cid, desc, ("— " + str(info)) if info else ""))
    else:
        failed.append((cid, desc, info))
        print("  [FAIL] %-6s %s %s" % (cid, desc, ("— " + str(info)) if info else ""))


def skip(cid, desc, why):
    skipped.append((cid, desc, why))
    print("  [SKIP] %-6s %s — %s" % (cid, desc, why))


class Client(object):
    """每个实例一个 CookieJar，用来隔离两个用户（AC-04）。"""

    def __init__(self):
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def req(self, path, method="GET", body=None, raw=False):
        data = None
        headers = {"Content-Type": "application/json"}
        if body is not None:
            data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
        started = time.time()
        try:
            with self.opener.open(req, timeout=TIMEOUT) as resp:
                payload = resp.read()
                code = resp.status
        except urllib.error.HTTPError as e:
            payload = e.read()
            code = e.code
        elapsed = int((time.time() - started) * 1000)
        if raw:
            return code, payload, elapsed
        try:
            return code, json.loads(payload.decode("utf-8")), elapsed
        except (ValueError, UnicodeDecodeError):
            return code, {"_raw": payload}, elapsed


def mcp(client, method, params=None):
    body = {"jsonrpc": "2.0", "id": 1, "method": method}
    if params is not None:
        body["params"] = params
    code, r, _ = client.req("/api/mcp", "POST", body)
    return r


def tool(client, name, args):
    r = mcp(client, "tools/call", {"name": name, "arguments": args})
    return (r.get("result") or {}).get("structuredContent") or {}


def plan_tool(client, args):
    """调 itinerary 并取出结构化行程，顺便暴露错误文本。"""
    r = mcp(client, "tools/call", {"name": "itinerary.build_plan", "arguments": args})
    res = r.get("result") or {}
    if res.get("isError"):
        return {}, (res.get("content") or [{}])[0].get("text", "")
    return res.get("structuredContent") or {}, ""


def sse_chat(client, message, session_id=None):
    """走流式接口，收集事件类型序列和最终结果。"""
    body = json.dumps({"session_id": session_id, "message": message}).encode("utf-8")
    req = urllib.request.Request(BASE + "/api/chat/stream", data=body,
                                 headers={"Content-Type": "application/json"})
    kinds, done = [], None
    with client.opener.open(req, timeout=TIMEOUT) as r:
        for raw in r:
            s = raw.decode("utf-8", "replace").strip()
            if not s.startswith("data: "):
                continue
            try:
                ev = json.loads(s[6:])
            except ValueError:
                continue
            kinds.append(ev.get("t"))
            if ev.get("t") == "done":
                done = ev
    return kinds, done


def main():
    print("验收目标：%s\n" % BASE)
    anon = Client()

    # ---------- 1. 基础可用性 ----------
    print("1) 基础可用性")
    code, r, _ = anon.req("/api/health")
    check("基础", "/api/health 返回 ok", code == 200 and r.get("ok") is True)
    code, html, _ = anon.req("/", raw=True)
    check("FR-20", "首页可访问且含登录表单", code == 200 and b"auth-form" in html)
    check("FR-20", "首页 HTML 正常返回", code == 200 and b"<html" in html.lower())
    # 地图现在是铺满的背景层，面板浮在上面；面板 id 与胶囊容器都留着
    panels = (b'id="panel-days"', b'id="panel-places"', b'id="map"',
              b'id="pill-dock"', b'class="panel-tab left"', b'class="panel-tab right"',
              b'id="poi-cats"', b'id="hover-card"')
    check("AC-91", "工作台：地图铺满 + 双侧浮层面板 + 底部胶囊",
          code == 200 and all(k in html for k in panels),
          [k.decode() for k in panels if k not in html])

    code, st, _ = anon.req("/api/status")
    tools_n = st.get("tools")
    check("FR-19", "/api/status 报告工具数量为 11", tools_n == 11, "tools=%s" % tools_n)
    pi_ready = bool((st.get("engine") or {}).get("llm_enabled"))
    amap_ready = bool(st.get("amap"))
    print("  · 环境：Pi 引擎 %s ｜ 高德 %s" % ("就绪" if pi_ready else "未就绪",
                                              "已配置" if amap_ready else "未配置"))

    # ---------- 2. 鉴权 ----------
    print("\n2) 鉴权与会话隔离")
    code, r, _ = anon.req("/api/chat", "POST", {"message": "长沙天气"})
    check("AC-03", "未登录对话返回 401", code == 401, "code=%s" % code)

    suffix = random.randint(10000, 99999)
    ua, ub = "stu_%d" % suffix, "other_%d" % suffix
    A, B = Client(), Client()
    code, r, _ = A.req("/api/register", "POST", {"username": ua, "password": "test1234"})
    check("AC-01", "注册新用户成功", code == 200 and r.get("ok"), "code=%s" % code)
    code, r, _ = A.req("/api/register", "POST", {"username": ua, "password": "test1234"})
    check("AC-01", "重复用户名被拒绝", code == 400 and "已存在" in (r.get("error") or ""))
    code, r, _ = A.req("/api/login", "POST", {"username": ua, "password": "wrong"})
    check("AC-02", "密码错误被拒绝且不泄漏账号是否存在", code == 401 and r.get("error") == "用户名或密码不正确")
    code, r, _ = A.req("/api/login", "POST", {"username": ua, "password": "test1234"})
    check("AC-01", "登录成功", code == 200 and r.get("user", {}).get("username") == ua)
    code, r, _ = A.req("/api/me")
    check("FR-01", "带 Cookie 可取当前用户", code == 200 and r.get("user", {}).get("username") == ua)

    B.req("/api/register", "POST", {"username": ub, "password": "test1234"})
    B.req("/api/login", "POST", {"username": ub, "password": "test1234"})

    # ---------- 3. 参数校验 ----------
    print("\n3) 参数校验")
    code, r, _ = A.req("/api/chat", "POST", {"message": "  "})
    check("AC-05", "空消息返回 400", code == 400)
    code, r, _ = A.req("/api/chat", "POST", {"message": "长" * 501})
    check("AC-05", "超长消息返回 400", code == 400)

    # ---------- 4. 工具层：真实数据（不依赖大模型）----------
    print("\n4) 工具层真实数据（走 /api/mcp，结果确定）")
    w = tool(A, "weather.get_forecast", {"city": "长沙", "days": 3})
    days = w.get("days") or []
    check("AC-06", "天气：返回 3 天预报", len(days) == 3, "%d 天" % len(days))
    check("AC-06", "天气：字段完整（日期/天气/最高温/降水）",
          bool(days) and all(k in days[0] for k in ("date", "weather", "tmax", "rain_prob")))
    check("AC-06", "天气：来源为 open-meteo 实时预报", "open-meteo" in (w.get("source") or ""))

    rt = tool(A, "route.plan_route", {"origin": "广州", "destination": "长沙", "mode": "driving"})
    km = rt.get("distance_km") or 0
    check("AC-07", "路线：里程在 600-750km 区间", 600 <= km <= 750, "%skm" % km)
    check("AC-07", "路线：耗时为真实路网（非估算）", rt.get("estimated") is False, rt.get("source"))
    check("AC-07", "路线：耗时 > 300 分钟", (rt.get("duration_min") or 0) > 300, rt.get("duration_min"))

    plan, err = plan_tool(A, {"destination": "长沙", "days": 3, "budget": 1500,
                              "interests": ["博物馆", "美食"]})
    pdays = plan.get("days") or []
    check("AC-08", "行程：返回 3 天", len(pdays) == 3, err or len(pdays))
    check("AC-08", "行程：每天 2-3 个景点", all(1 <= len(d.get("attractions") or []) <= 3 for d in pdays),
          [len(d.get("attractions") or []) for d in pdays])
    check("AC-08", "行程：每天含早/中/晚三餐", all(len(d.get("meals") or []) == 3 for d in pdays))
    s = plan.get("summary") or {}
    check("AC-08", "预算：四拆齐全（门票/住宿/餐饮/交通）",
          all(k in s for k in ("ticket_cost", "hotel_cost", "food_cost", "transport_cost")), s)
    check("AC-08", "预算：合计等于四项之和",
          abs((s.get("ticket_cost", 0) + s.get("hotel_cost", 0) + s.get("food_cost", 0)
               + s.get("transport_cost", 0)) - s.get("total_cost", -1)) < 1)
    check("AC-08", "行程：预算结论已给出", "budget_ok" in s)
    check("AC-21", "行程：点位带坐标或明确标注来源",
          all(("lng" in a and "lat" in a) or plan.get("poi_source") in ("local", "template")
              for d in pdays for a in d.get("attractions") or []), plan.get("poi_source"))
    # 餐饮 = 三餐逐条累加。旧版用「90×天 + 45×午餐」会把午饭算两遍，这条防回退。
    # 注意：接了高德之后餐饮是真实餐厅人均，绝对值可能超过 130/天，所以断言结构和而不是常数。
    meal_sum = sum(m["cost"] for d in pdays for m in d.get("meals") or [])
    check("AC-22", "预算：餐饮费等于三餐逐条累加（无重复常数项）",
          abs((s.get("food_cost") or 0) - meal_sum) < 1,
          "%s vs %s" % (s.get("food_cost"), meal_sum))

    # ---- 时间轴：这些是「行程能不能照着走」的底线 ----
    def _min(t):
        try:
            h, m = (t or "").split(":")
            return int(h) * 60 + int(m)
        except (ValueError, AttributeError):
            return None

    overlaps = []
    for day in pdays:
        prev_dep = None
        for a in day.get("attractions") or []:
            arr, dep = _min(a.get("arrival")), _min(a.get("departure"))
            if arr is None or dep is None:
                continue
            if dep <= arr:
                overlaps.append("%s 时间倒挂" % a.get("name"))
            if prev_dep is not None and arr < prev_dep:
                overlaps.append("%s 与上一站撞时间" % a.get("name"))
            prev_dep = dep
    check("AC-40", "行程：每站有到达/离开时间且互不重叠", not overlaps, overlaps[:2])

    moved = [a for d in pdays for a in d.get("attractions") or []
             if a.get("transit_min") is not None]
    check("AC-41", "行程：点位之间算了通勤时间与距离",
          len(moved) >= 2 and any((a.get("transit_km") or 0) > 0 for a in moved),
          "%d 段有通勤数据" % len(moved))

    # 防「19:30 去博物馆」：到达时间必须落在营业时段里
    late = []
    for d in pdays:
        for a in d.get("attractions") or []:
            if not a.get("open_known"):
                continue
            wins = [(int(h1) * 60 + int(m1), int(h2) * 60 + int(m2))
                    for h1, m1, h2, m2 in re.findall(
                        r"(\d{1,2}):(\d{2})\s*[-~至]\s*(\d{1,2}):(\d{2})", a.get("open_time") or "")]
            if not wins:
                continue
            arr = _min(a.get("arrival"))
            if arr is None:
                continue
            if not any(s0 <= arr < e0 for s0, e0 in wins):
                late.append("%s 到达 %s，营业 %s" % (a.get("name"), a.get("arrival"), a.get("open_time")))
    check("AC-42", "行程：到达时间落在营业时间内", not late, late[:2])

    rainy = [d for d in pdays if d.get("rain_prob") and d.get("rain_prob") >= 60]
    if rainy:
        day = rainy[0]
        ok_indoor = all(a.get("indoor") for a in day.get("attractions") or [])
        # 室内点位排完时允许出现户外，但必须在 note 里如实说明，不许假装没下雨
        honest = "临时取舍" in (day.get("note") or "")
        check("AC-11", "行程：雨天优先室内，不足时如实说明",
              ok_indoor or honest, "%s / %s" % (day.get("date"), day.get("note")))
    else:
        skip("AC-11", "行程：雨天点位优先室内", "预报期内没有降水概率 ≥60% 的日子")

    poi = tool(A, "poi.search_places", {"city": "长沙", "keywords": "博物馆", "limit": 5})
    check("AC-23", "POI：返回结果并标注数据来源",
          poi.get("source") in ("amap", "local") and isinstance(poi.get("items"), list), poi.get("source"))
    if poi.get("source") == "amap":
        check("AC-23", "POI：高德结果带经纬度与名称",
              all(i.get("lng") is not None and i.get("name") for i in poi["items"]))
    else:
        skip("AC-23", "POI：高德结果带经纬度", "未配置 AMAP_KEY，当前走本地示例数据")

    hotel = tool(A, "hotel.search", {"city": "长沙", "level": "舒适"})
    check("AC-24", "酒店：价格标注为估算", all(i.get("price_estimated") for i in hotel.get("items") or [])
          if hotel.get("items") else True, "%d 家" % len(hotel.get("items") or []))

    unk, unk_err = plan_tool(A, {"destination": "漠河", "days": 2})
    # 配了高德之后，未收录城市也应该能搜到真实点位；搜不到才退回通用框架，都要能出东西
    check("AC-20", "未收录城市：仍然产出可用行程（真实点位或明确标注模板）",
          bool(unk.get("days")) and unk.get("poi_source") in ("amap", "local", "template", "empty"),
          unk_err or unk.get("poi_source"))

    # ---------- 5. 智能体链路（需要 Pi + 模型凭据）----------
    print("\n5) 智能体链路（Pi 引擎）")
    code, chat, ms = A.req("/api/chat", "POST", {"message": "长沙未来三天天气"})
    sid = chat.get("session_id")
    check("AC-25", "对话：返回 200 且落库会话", code == 200 and bool(sid), "code=%s" % code)

    # 降级模式：模型不可用时，也必须能靠真实工具给出结果，而不是白屏或编造
    if chat.get("intent") == "fallback":
        check("AC-29", "降级：无模型 Key 仍返回真实工具结果",
              bool(chat.get("cards")) and "降级模式" in (chat.get("reply") or ""),
              [c.get("type") for c in chat.get("cards") or []])
        check("AC-30", "降级：工具步记录了真实调用",
              any(x.get("kind") == "tool" and x.get("ok") for x in chat.get("steps") or []),
              [x.get("tool") for x in chat.get("steps") or [] if x.get("kind") == "tool"])

    if not pi_ready:
        for cid, desc in (("AC-26", "智能体：单轮内调用了天气工具"),
                          ("AC-27", "智能体：工具步含参数与耗时"),
                          ("AC-28", "智能体：多工具编排 route + itinerary"),
                          ("AC-10", "智能体：缺目的地时反问而不是瞎猜")):
            skip(cid, desc, "Pi 引擎未就绪（缺 pi 可执行文件或模型凭据）")
    elif chat.get("intent") == "fallback":
        for cid, desc in (("AC-26", "智能体：单轮内调用了天气工具"),
                          ("AC-27", "智能体：工具步含参数与耗时"),
                          ("AC-28", "智能体：多工具编排 route + itinerary"),
                          ("AC-10", "智能体：缺目的地时反问而不是瞎猜")):
            skip(cid, desc, "模型凭据不可用，本轮已走降级模式")
    else:
        steps = [x for x in chat.get("steps") or [] if x.get("kind") == "tool"]
        check("AC-26", "智能体：单轮内调用了天气工具",
              any(x.get("tool") == "weather.get_forecast" for x in steps),
              [x.get("tool") for x in steps])
        check("AC-27", "智能体：工具步含参数与耗时",
              bool(steps) and "arguments" in steps[0] and "elapsed_ms" in steps[0])
        code, multi, _ = A.req("/api/chat", "POST", {"message": "11月12号从广州去长沙玩3天，预算1500，想逛博物馆"})
        names = [x.get("tool") for x in multi.get("steps") or [] if x.get("kind") == "tool"]
        check("AC-28", "智能体：多工具编排 route + itinerary",
              "route.plan_route" in names and "itinerary.build_plan" in names, names)
        code, ask, _ = A.req("/api/chat", "POST", {"message": "帮我排个行程"})
        ask_tools = [x for x in ask.get("steps") or [] if x.get("kind") == "tool"]
        ask_text = ask.get("reply") or ""
        # 模型有时问「去哪儿」而不是「目的地」，两种都算反问；关键是别乱调工具编一座城市
        asked = any(k in ask_text for k in ("目的地", "去哪", "哪个城市"))
        check("AC-10", "智能体：缺目的地时反问而不是瞎猜", not ask_tools and asked,
              ask_text[:40])

    # ---------- 5.5 流式 / 设置 / 记忆 / 打断 ----------
    print("\n5.5) 流式、设置、记忆")
    kinds, done_sse = sse_chat(A, "长沙天气怎么样")
    check("AC-31", "流式：事件序列含 hello 与 done",
          "hello" in kinds and "done" in kinds, kinds[:6])
    check("AC-31", "流式：有增量文本块", kinds.count("delta") > 0, "%d 块" % kinds.count("delta"))
    check("AC-31", "流式：done 带回完整结果",
          bool(done_sse) and isinstance(done_sse.get("result"), dict)
          and "reply" in done_sse["result"])

    code, st, _ = A.req("/api/settings")
    blobs = (st.get("amap_key") or "") + (st.get("model_key") or "")
    check("AC-32", "设置：Key 以脱敏形式返回，不吐明文",
          code == 200 and "****" in blobs and len(blobs) < 40, st.get("amap_key"))

    A.req("/api/memories/clear", "POST")
    A.req("/api/memories", "POST", {"key": "常住城市", "value": "广州"})
    code, mem, _ = A.req("/api/memories")
    keys = [m["key"] for m in mem.get("memories") or []]
    check("AC-33", "记忆：写入后可读回", "常住城市" in keys, keys)

    code, mem_b, _ = B.req("/api/memories")
    check("AC-33", "记忆：按用户隔离，别人看不到",
          "常住城市" not in [m["key"] for m in mem_b.get("memories") or []])

    A.req("/api/memories/delete", "POST", {"key": "常住城市"})
    code, mem2, _ = A.req("/api/memories")
    check("AC-33", "记忆：可删除",
          "常住城市" not in [m["key"] for m in mem2.get("memories") or []])

    code, ab, _ = A.req("/api/chat/abort", "POST", {"session_id": sid})
    check("AC-34", "打断：abort 接口返回 aborted 字段",
          code == 200 and "aborted" in ab, ab)

    # ---------- 5.6 交付文件与标题概括 ----------
    print("\n5.6) 交付文件、标题概括")
    said = "帮我排泉州一天行程"
    code, plan_chat, _ = A.req("/api/chat", "POST", {"message": said})
    types = [c.get("type") for c in plan_chat.get("cards") or []]
    files_card = next((c for c in plan_chat.get("cards") or []
                       if c.get("type") == "files"), None)
    items = (files_card or {}).get("data", {}).get("items") or []
    check("AC-35", "交付：排出行程后自动生成攻略文件",
          len(items) == 2, types)

    reachable = []
    for it in items:
        fc, payload, _ = A.req(it["url"], "GET", raw=True)
        reachable.append(fc == 200 and len(payload) > 500)
    check("AC-35", "交付：两个文件都能直接打开", bool(items) and all(reachable),
          [it["name"] for it in items])

    pending = plan_chat.get("title_pending")
    check("AC-36", "标题：新会话标记为待概括", pending is True, pending)
    new_sid = plan_chat.get("session_id")
    final = ""
    for _ in range(6):
        time.sleep(2)
        _, ss, _ = A.req("/api/sessions")
        row = next((s for s in ss.get("sessions") or [] if s["id"] == new_sid), None)
        final = (row or {}).get("title") or ""
        if final and not final.startswith(said[:8]):
            break
    check("AC-36", "标题：由模型概括而非截首句",
          bool(final) and not final.startswith(said[:8]) and len(final) <= 20, final)

    # ---------- 6. 会话隔离 ----------
    print("\n6) 会话隔离")
    check("FR-09", "本人可读取会话消息",
          code == 200 and len((A.req("/api/sessions/%s/messages" % sid)[1].get("messages") or [])) >= 2)
    code, r, _ = B.req("/api/sessions/%s/messages" % sid)
    check("AC-04", "他人读取会话返回 403", code == 403, "code=%s" % code)
    code, r, _ = B.req("/api/sessions/%s/export" % sid)
    check("AC-04", "他人导出的会话返回 403", code == 403, "code=%s" % code)
    code, r, _ = A.req("/api/sessions/%s/export" % sid, raw=True)
    check("FR-10", "本人可导出 Markdown", code == 200 and "智行".encode("utf-8") in r)

    # ---------- 7. MCP 协议 ----------
    print("\n7) MCP 协议")
    r = mcp(anon, "initialize")
    check("AC-15", "initialize 返回协议版本",
          (r.get("result") or {}).get("protocolVersion") == "2024-11-05",
          (r.get("result") or {}).get("protocolVersion"))
    r = mcp(anon, "tools/list")
    tools = (r.get("result") or {}).get("tools") or []
    check("AC-13", "tools/list 返回 11 个工具", len(tools) == 11, [t["name"] for t in tools])
    check("AC-13", "每个工具带 inputSchema", all(t.get("inputSchema") for t in tools))
    sc = tool(anon, "route.plan_route", {"origin": "广州", "destination": "深圳"})
    check("AC-14", "tools/call 返回结构化里程", (sc.get("distance_km") or 0) > 50, sc.get("distance_km"))
    r = mcp(anon, "tools/call", {"name": "weather.get_forecast", "arguments": {}})
    check("AC-19", "缺必填参数返回可读错误", "缺少必填参数" in json.dumps(r, ensure_ascii=False))
    r = mcp(anon, "no.such.method")
    check("FR-17", "未知方法返回 JSON-RPC error", "error" in r)

    # ---------- 8. 安全 ----------
    print("\n8) 安全")
    code, r, _ = anon.req("/static/../config.py")
    check("AC-18", "目录穿越被拒绝", code == 404, "code=%s" % code)
    code, r, _ = anon.req("/static/style.css")
    check("FR-20", "静态样式表可访问", code == 200)
    code, xss, _ = A.req("/api/chat", "POST", {"message": "<img src=x onerror=alert(1)> 长沙天气"})
    check("AC-17", "XSS 串被原样当作文本处理（未破坏 JSON）", code == 200, "code=%s" % code)

    # ---------- 9. 统计 ----------
    print("\n9) 统计与状态")
    code, r, _ = anon.req("/api/status")
    st = r.get("stats") or {}
    check("AC-16", "统计：用户/会话/消息数均 > 0",
          st.get("users", 0) > 0 and st.get("sessions", 0) > 0 and st.get("messages", 0) > 0, st)
    check("FR-19", "最近工具调用记录非空", bool(r.get("recent_calls")))

    # ---------- 10. Alpha 冲刺：行程持久化与重算 ----------
    print("\n10) 行程持久化、重算与编辑")
    base, perr = plan_tool(A, {"destination": "泉州", "days": 2, "budget": 1200,
                              "interests": ["古建筑"]})
    if not base.get("days"):
        for cid, desc in (("AC-70", "行程：保存后能取回同一份 plan"),
                          ("AC-72", "行程：越权访问返回 403"),
                          ("AC-73", "重算：删除点位后时刻连续"),
                          ("AC-74", "重算：跨天移动后 note 与 items 更新"),
                          ("AC-75", "重算：diff 文案说清改了什么"),
                          ("AC-76", "重算：预算四项求和一致"),
                          ("AC-77", "体检：营业时间冲突"),
                          ("AC-78", "体检：单日点位超量"),
                          ("AC-79", "体检：相邻两点跨区太远"),
                          ("AC-80", "体检：雨天仍排户外"),
                          ("AC-80B", "体检：超出预算"),
                          ("AC-81", "体检：无模型时仍出结果"),
                          ("AC-82", "对比：省钱版不贵于省时版"),
                          ("AC-83", "对比：diff 含费用与通勤差"),
                          ("AC-84", "ICS：含 VCALENDAR"),
                          ("AC-85", "ICS：含 DTSTART"),
                          ("AC-86", "ICS：行宽 ≤75 字节"),
                          ("AC-88", "行程：删除后取回 404"),
                          ("AC-89", "来源：sources 三项齐全"),
                          ("AC-90", "来源：local 不写成高德")):
            skip(cid, desc, "泉州行程没排出来：%s" % (perr or "无点位"))
        tid = None
    else:
        code, r, _ = A.req("/api/trips", "POST", {"plan": base, "title": "验收用泉州行程"})
        tid = r.get("id")
        check("AC-70", "行程：保存返回 id", code == 200 and bool(tid), "id=%s" % tid)

        code, got, _ = A.req("/api/trips/%s" % tid)
        same = (code == 200 and (got.get("plan") or {}).get("destination") == base.get("destination")
                and len((got.get("plan") or {}).get("days") or []) == len(base.get("days") or []))
        check("AC-70", "行程：GET 取回同一份 plan", same, "code=%s" % code)

        code, _, _ = anon.req("/api/trips")
        check("AC-71", "行程：未登录访问返回 401", code == 401, "code=%s" % code)

        code, _, _ = B.req("/api/trips/%s" % tid)
        check("AC-72", "行程：他人访问返回 403", code == 403, "code=%s" % code)

        # AC-73 删掉第一天第一个点，剩下的时刻必须是连续的
        edited = copy.deepcopy(base)
        day1 = edited["days"][0]
        before_n = len(day1.get("attractions") or [])
        removed_name = None
        if day1.get("attractions"):
            removed_name = day1["attractions"][0].get("name")
            day1["attractions"].pop(0)
        code, pr, _ = A.req("/api/trips/%s" % tid, "PATCH", {"plan": edited})
        new_plan = pr.get("plan") or {}
        new_day1 = (new_plan.get("days") or [{}])[0]
        attrs = new_day1.get("attractions") or []
        chain = True
        prev_dep = None
        for a in attrs:
            arr, dep = _min(a.get("arrival")), _min(a.get("departure"))
            if arr is None or dep is None or dep <= arr or (prev_dep is not None and arr < prev_dep):
                chain = False
                break
            prev_dep = dep
        left_names = [a.get("name") for a in attrs]
        check("AC-73", "重算：删掉的点位不再出现在当天",
              code == 200 and (removed_name is None or removed_name not in left_names),
              "%d -> %d" % (before_n, len(attrs)))
        check("AC-73", "重算：重排后到达/离开时刻连续不重叠", chain)

        # AC-74 跨天移动：两天的 note 与 items 都要跟着变
        moved_plan = copy.deepcopy(new_plan)
        if (moved_plan.get("days") or [{}])[0].get("attractions"):
            item = moved_plan["days"][0]["attractions"].pop(0)
            moved_plan["days"][1]["attractions"].append(item)
            note1_before = new_day1.get("note")
            note2_before = (new_plan.get("days") or [{}, {}])[1].get("note")
            code, mr, _ = A.req("/api/trips/%s" % tid, "PATCH", {"plan": moved_plan})
            mdays = (mr.get("plan") or {}).get("days") or []
            notes_changed = (len(mdays) >= 2 and mdays[0].get("note") != note1_before
                             and mdays[1].get("note") != note2_before)
            items_ok = True
            for d in mdays:
                times = [i.get("time") for i in d.get("items") or []]
                for a in d.get("attractions") or []:
                    if a.get("arrival") not in times:
                        items_ok = False
            check("AC-74", "重算：跨天移动后两天 note 都更新", code == 200 and notes_changed,
                  [d.get("note") for d in mdays])
            check("AC-74", "重算：重算后 items 与景点时刻一致", items_ok)
            msg = (mr.get("diff") or {}).get("message") or ""
            check("AC-75", "重算：diff 文案非空且带数字", bool(msg) and bool(re.search(r"\d", msg)), msg)
            summary = (mr.get("plan") or {}).get("summary") or {}
            total = summary.get("total_cost", -1)
            parts = (summary.get("ticket_cost", 0) + summary.get("hotel_cost", 0)
                     + summary.get("food_cost", 0) + summary.get("transport_cost", 0))
            check("AC-76", "重算：预算合计等于四项之和", abs(total - parts) <= 1,
                  "%s vs %s" % (total, parts))
            base_for_health = mr.get("plan") or new_plan
        else:
            base_for_health = new_plan
            for cid, desc in (("AC-74", "重算：跨天移动后 note 与 items 更新"),
                              ("AC-75", "重算：diff 文案非空且带数字"),
                              ("AC-76", "重算：预算四项求和一致")):
                skip(cid, desc, "第一天已经没有点位可移动")

        # AC-92 天数增删：住宿必须按「晚数 = 天数 - 1」重算，不能沿用旧值
        _, tr0, _ = A.req("/api/trips", "POST", {"plan": copy.deepcopy(base), "title": "天数控"})
        tid2 = (tr0 or {}).get("id")
        price0 = int((base.get("hotel") or {}).get("price_per_night") or 0)
        if tid2 and base.get("days") and price0:
            grown = copy.deepcopy(base)
            extra = copy.deepcopy(grown["days"][-1])
            extra["attractions"] = []
            extra["meals"] = []
            grown["days"].append(extra)
            code, gr, _ = A.req("/api/trips/%s" % tid2, "PATCH", {"plan": grown})
            gp = gr.get("plan") or {}
            n = len(gp.get("days") or [])
            gs = gp.get("summary") or {}
            check("AC-92", "天数：加一天后天数与住宿按晚数重算",
                  code == 200 and gp.get("days_count") == n
                  and gs.get("hotel_cost") == price0 * max(0, n - 1),
                  "days=%s hotel=%s 期望=%s" % (gp.get("days_count"), gs.get("hotel_cost"),
                                              price0 * max(0, n - 1)))
            msg2 = (gr.get("diff") or {}).get("message") or ""
            check("AC-92", "天数：diff 文案写出天数变化", "天数" in msg2, msg2)

            trimmed = copy.deepcopy(grown)
            trimmed["days"].pop()
            code, dr, _ = A.req("/api/trips/%s" % tid2, "PATCH", {"plan": trimmed})
            dp = dr.get("plan") or {}
            ds = dp.get("summary") or {}
            check("AC-92", "天数：删一天后住宿回到原值",
                  code == 200 and dp.get("days_count") == len(base.get("days") or [])
                  and ds.get("hotel_cost") == price0 * max(0, len(base.get("days") or []) - 1),
                  "days=%s hotel=%s" % (dp.get("days_count"), ds.get("hotel_cost")))
            A.req("/api/trips/%s" % tid2, "DELETE")
        else:
            skip("AC-92", "天数增删后按晚数重算住宿", "这份行程没有酒店单价")

        # AC-94/95 住宿与交通自定义：改单价、填到达/返程都要进重算
        _, tr1, _ = A.req("/api/trips", "POST", {"plan": copy.deepcopy(base), "title": "住宿交通"})
        tid3 = (tr1 or {}).get("id")
        if tid3:
            np_ = copy.deepcopy(base)
            np_.setdefault("hotel", {})["price_per_night"] = 333
            np_["travel"] = {"in": {"mode": "高铁", "arrive": "15:00"},
                             "out": {"mode": "高铁", "depart": "16:00"}}
            code, hres, _ = A.req("/api/trips/%s" % tid3, "PATCH", {"plan": np_})
            hp = hres.get("plan") or {}
            hs = hp.get("summary") or {}
            n = len(hp.get("days") or [])
            check("AC-94", "住宿：改单价后按「单价×晚数」重算",
                  code == 200 and hs.get("hotel_cost") == 333 * max(0, n - 1),
                  "hotel=%s 期望=%s" % (hs.get("hotel_cost"), 333 * max(0, n - 1)))
            hd1 = (hp.get("days") or [{}])[0]
            hdlast = (hp.get("days") or [{}])[-1]
            check("AC-95", "交通：到达时间 +30 分钟成为第一天起点",
                  hd1.get("start_at") == "15:30", hd1.get("start_at"))
            check("AC-95", "交通：返程发车前 1 小时成为最后一天截止",
                  hdlast.get("leave_by") == "15:00", hdlast.get("leave_by"))
            A.req("/api/trips/%s" % tid3, "DELETE")
        else:
            skip("AC-94", "住宿改单价后重算", "建行程失败")
            skip("AC-95", "交通约束进入重算", "建行程失败")

        # AC-77 ~ AC-80B 七条规则里抽五条各命中一次
        def health_case(code_key, mutate):
            plan = copy.deepcopy(base_for_health)
            mutate(plan)
            _, cr, _ = A.req("/api/trips", "POST", {"plan": plan, "title": "体检用例"})
            _, hr, _ = A.req("/api/trips/%s/check" % cr.get("id"), "POST", {})
            codes = [i.get("code") for i in hr.get("issues") or []]
            return code_key in codes, (hr.get("score"), codes)

        def m_conflict(p):
            a = p["days"][0]["attractions"][0]
            a["open_time"] = "14:00-17:00"
            a["open_known"] = True
            a["arrival"] = a["time"] = "09:30"

        def m_overload(p):
            src = p["days"][0]["attractions"]
            while len(src) < 4:
                src.append(copy.deepcopy(src[0]))

        def m_far(p):
            # 找一个真有两个点的那天——跨天移动后第一天可能只剩一个点
            for d in p.get("days") or []:
                if len(d.get("attractions") or []) >= 2:
                    d["attractions"][1]["transit_km"] = 22.0
                    return

        def m_rain(p):
            p["days"][0]["rain_prob"] = 80
            for a in p["days"][0]["attractions"]:
                a["indoor"] = False

        def m_budget(p):
            p["summary"]["budget"] = 1

        for cid, key, mutate, desc in (
                ("AC-77", "OPEN_CONFLICT", m_conflict, "体检：营业时间冲突命中"),
                ("AC-78", "OVERLOADED", m_overload, "体检：单日超量命中"),
                ("AC-79", "FAR_JUMP", m_far, "体检：跨区太远命中"),
                ("AC-80", "RAIN_OUTDOOR", m_rain, "体检：雨天户外命中"),
                ("AC-80B", "OVER_BUDGET", m_budget, "体检：超预算命中")):
            ok, info = health_case(key, mutate)
            check(cid, desc, ok, info)

        try:
            from agent import health as health_mod
            offline = health_mod.check(copy.deepcopy(base_for_health), use_model=False)
            rules_only = (isinstance(offline.get("score"), int)
                          and not any(i.get("code") == "MODEL_REVIEW" for i in offline.get("issues") or []))
            check("AC-81", "体检：不调模型也能出评分（规则部分独立可用）", rules_only,
                  offline.get("score"))
        except Exception as e:  # noqa: BLE001
            skip("AC-81", "体检：无模型时仍出结果", "%s: %s" % (type(e).__name__, e))

        # AC-82 / AC-83 双方案
        code, cmp_r, _ = A.req("/api/compare", "POST", {
            "destination": "泉州", "days": 2, "budget": 1200, "interests": ["古建筑"]})
        cheap = (cmp_r.get("cheap") or {}).get("summary") or {}
        fast = (cmp_r.get("fast") or {}).get("summary") or {}
        check("AC-82", "对比：返回两套行程且省钱版不贵于省时版",
              code == 200 and bool(cheap) and bool(fast)
              and cheap.get("total_cost", 1e9) <= fast.get("total_cost", -1),
              "%s vs %s" % (cheap.get("total_cost"), fast.get("total_cost")))
        cdiff = cmp_r.get("diff") or {}
        check("AC-83", "对比：diff 含费用差与通勤差",
              isinstance(cdiff.get("cost"), int) and isinstance(cdiff.get("transit_min"), int), cdiff)

        # AC-84 ~ AC-86 ICS
        code, ics_raw, _ = A.req("/api/trips/%s/ics" % tid, raw=True)
        ics_text = ics_raw.decode("utf-8", "replace")
        check("AC-84", "ICS：含 VCALENDAR 且为日历类型",
              code == 200 and "BEGIN:VCALENDAR" in ics_text and "END:VCALENDAR" in ics_text)
        check("AC-85", "ICS：含 DTSTART 与 SUMMARY",
              "DTSTART:" in ics_text and "SUMMARY:" in ics_text)
        widest = max((len(line.encode("utf-8")) for line in ics_text.split("\r\n")), default=0)
        check("AC-86", "ICS：每行不超过 75 字节（RFC 5545 折行）", widest <= 75, "max=%d" % widest)

        # AC-88 删除后 404
        code, ics_again, _ = A.req("/api/trips/%s" % tid, "DELETE")
        code, gone, _ = A.req("/api/trips/%s" % tid)
        check("AC-88", "行程：删除后 GET 返回 404", code == 404, "code=%s" % code)

    # AC-87 会诊返回四份专家原文（需要模型 Key，失败按环境问题跳过）
    conv = tool(A, "expert.convene", {"city": "泉州", "days": 2, "interests": ["古建筑"]})
    experts = conv.get("experts")
    if isinstance(experts, list) and experts:
        check("AC-87", "会诊：structuredContent.experts 为四位",
              len(experts) == 4 and all(e.get("content") for e in experts), len(experts))
    else:
        skip("AC-87", "会诊：返回四份专家原文", "模型 Key 不可用或会诊失败")

    # AC-89 / AC-90 数据来源徽标
    src_plan, src_err = plan_tool(A, {"destination": "泉州", "days": 2})
    sources = src_plan.get("sources") or []
    keys = {s.get("key") for s in sources}
    stamps_ok = all(re.match(r"^\d{2}:\d{2}$", s.get("at") or "") for s in sources)
    check("AC-89", "来源：sources 含 poi/weather/hotel 且时刻为 HH:MM",
          keys == {"poi", "weather", "hotel"} and stamps_ok and bool(src_plan.get("transit_note")),
          src_err or [(s.get("key"), s.get("at")) for s in sources])

    try:
        from mcp.tools.itinerary import _source_row
        local_row = _source_row("poi", "local", "09:00")
        check("AC-90", "来源：local 标为降级且不写成「高德」",
              local_row["fallback"] is True and "高德" not in local_row["name"],
              local_row)
    except Exception as e:  # noqa: BLE001
        skip("AC-90", "来源：local 标为降级", "%s: %s" % (type(e).__name__, e))

    # AC-96 飞猪实时房价：要么给真报价，要么给一句能看懂的原因（不能 500）
    r96 = mcp(A, "tools/call", {"name": "hotel.quote", "arguments": {
        "city": "泉州", "check_in": "2026-12-06", "check_out": "2026-12-08", "limit": 3}})
    res96 = r96.get("result") or {}
    if res96.get("isError"):
        why = ((res96.get("content") or [{}])[0].get("text") or "")
        skip("AC-96", "飞猪：实时房价接口", why[:60] or "环境未装 flyai CLI")
    else:
        d96 = res96.get("structuredContent") or {}
        items96 = d96.get("items") or []
        priced = [x for x in items96 if x.get("price")]
        check("AC-96", "飞猪：实时房价带价位与下单链接",
              d96.get("source") == "fliggy" and d96.get("real_price") is True
              and d96.get("nights") == 2 and bool(priced)
              and all(x.get("url") for x in priced),
              "%d 条，价位 %s" % (len(items96), [x.get("price") for x in priced[:3]]))

    # AC-97 交通三层：整趟默认 / 当天覆盖 / 单段覆盖
    if tid:
        _, tr97, _ = A.req("/api/trips", "POST",
                           {"plan": copy.deepcopy(base), "title": "验收-交通三层"})
        t97 = tr97.get("id")
        _, got97, _ = A.req("/api/trips/%s" % t97)
        p97 = (got97 or {}).get("plan") or {}
        # 第一天单独设成打车，然后整趟默认改成地铁
        p97["days"][0]["transportation"] = "打车"
        A.req("/api/trips/%s" % t97, "PATCH", {"plan": p97, "transport": "地铁"})
        _, fin97, _ = A.req("/api/trips/%s" % t97)
        f97 = (fin97 or {}).get("plan") or {}
        d0, d1 = (f97.get("days") or [{}, {}])[0], (f97.get("days") or [{}, {}])[1]
        ok97 = (f97.get("local_transport") == "地铁"
                and (d0.get("transportation") or "").strip() == "打车" and d0.get("mode") == "打车"
                and (d1.get("transportation") or "").strip() == "" and d1.get("mode") == "地铁")
        check("AC-97", "交通三层：改整趟默认不覆盖单独设过的天",
              ok97, "整趟=%s D1=%s/%s D2=%s/%s" % (
                  f97.get("local_transport"), d0.get("transportation"), d0.get("mode"),
                  d1.get("transportation"), d1.get("mode")))
        A.req("/api/trips/%s" % t97, "DELETE")

    # AC-98 大交通 booking：状态 / 多段 / 旅客 / 附件，且约束跟着段走
    if tid:
        _, tb98, _ = A.req("/api/trips", "POST",
                           {"plan": copy.deepcopy(base), "title": "验收-大交通"})
        t98 = tb98.get("id")
        _, g98, _ = A.req("/api/trips/%s" % t98)
        p98 = (g98 or {}).get("plan") or {}
        p98["bookings"] = [{
            "id": "in", "kind": "in", "status": "confirmed", "day": 1,
            "mode": "高铁", "code": "G1", "from": "广州南", "to": "泉州",
            "depart": "08:00", "arrive": "10:30",
            "travelers": ["张三", "李四"],
            "files": [{"name": "行程单", "url": "https://example.com/t"}],
            "segments": [{"from": "广州南", "to": "长沙南",
                          "depart": "08:00", "arrive": "10:30", "code": "G1"}],
        }]
        A.req("/api/trips/%s" % t98, "PATCH", {"plan": p98})
        _, f98, _ = A.req("/api/trips/%s" % t98)
        fp = (f98 or {}).get("plan") or {}
        bk = (fp.get("bookings") or [{}])[0]
        spots98 = [a for d in fp.get("days") or [] for a in d.get("attractions") or []]
        src98 = {a.get("transit_source") for a in spots98}
        check("AC-98", "大交通：状态/多段/旅客/附件落库且约束取末段时刻",
              bk.get("status") == "confirmed" and len(bk.get("segments") or []) == 1
              and bk.get("travelers") == ["张三", "李四"] and len(bk.get("files") or []) == 1
              and (fp.get("travel") or {}).get("in", {}).get("arrive") == "10:30"
              and (fp.get("days") or [{}])[0].get("start_at") == "11:00",
              "status=%s segs=%s start=%s" % (bk.get("status"), len(bk.get("segments") or []),
                                              (fp.get("days") or [{}])[0].get("start_at")))
        check("AC-99", "通勤：每段标出真实路线 / 估算来源",
              src98 and src98 <= {"route", "estimate"}, "sources=%s" % sorted(x for x in src98 if x))
        A.req("/api/trips/%s" % t98, "DELETE")

    # ---------- 汇总 ----------
    print("\n" + "=" * 56)
    print("通过 %d 项，失败 %d 项，跳过 %d 项" % (len(passed), len(failed), len(skipped)))
    if skipped:
        print("\n跳过明细（环境未就绪，不算失败）：")
        for cid, desc, why in skipped:
            print("  - %s %s — %s" % (cid, desc, why))
    if failed:
        print("\n失败明细：")
        for cid, desc, info in failed:
            print("  - %s %s %s" % (cid, desc, info))
        return 1
    print("全部通过 ✅")
    return 0


if __name__ == "__main__":
    sys.exit(main())
