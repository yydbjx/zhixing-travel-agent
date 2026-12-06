   # 智行 · 出行规划智能体

> **你说一句，我做一路。**
> 广东工业大学 计算机学院 计科 24 级 78 班 · 软件工程 · 团队项目
> 需求文档：[docs/需求规格说明书.md](docs/需求规格说明书.md)　｜　[团队展示与选题报告](docs/团队展示与选题报告.md)　｜　[博客随笔](docs/博客随笔.md)

用户用自然语言说需求，智能体自己决定查什么、按什么顺序查，调用真实接口拿数据，最后交付一份**能直接发给同伴的攻略文件**——不是只在聊天框里贴一堆卡片。

但它交出去的不是「景点清单」，而是**一条能照着走的时间轴**：每一站都有到达和离开时刻、上一站过来的通勤分钟数；当天闭馆、到那儿已关门、要等超过一小时的点会被跳过并写清原因；排不下的时段就留白，不硬塞。世界知识、用户偏好、现实状态、当次计划四层各管一段，冲突时由系统做取舍，而不是把取舍推回给用户。

三件事是真的：**天气**（open-meteo 16 天预报）、**里程**（OSRM 真实路网）、**地点**（高德 POI，配 Key 后全国可搜）。每次调用了哪个工具、参数是什么、花了多少毫秒，都能展开「思考过程」核对。

![主界面](docs/screenshots/01-chat.png)

| | |
|---|---|
| [![登录](docs/screenshots/00-login.png)](docs/screenshots/00-login.png) | [![思考过程](docs/screenshots/02-steps.png)](docs/screenshots/02-steps.png) |
| 登录 / 注册 | 工具调用轨迹 |

---

## 目录

1. [项目概览](#1-项目概览)
2. [快速开始](#2-快速开始)
3. [配置参考](#3-配置参考)
4. [功能详解](#4-功能详解)
5. [架构](#5-架构)
6. [API 参考](#6-api-参考)
7. [MCP 工具](#7-mcp-工具)
8. [验收与质量](#8-验收与质量)
9. [ChinaTravel benchmark 评测尝试](#9-chinatravel-benchmark-评测尝试)
10. [开发指南](#10-开发指南)
11. [演示脚本](#11-演示脚本答辩用)
12. [目录结构](#12-目录结构)
13. [已知局限](#13-已知局限)
14. [常见问题](#14-常见问题)
15. [版本记录](#15-版本记录)
16. [声明](#16-声明)

---

## 1 项目概览

### 1.1 它解决什么问题

**旅行规划最容易被做错的地方，是把它当成「生成一份攻略」。**

攻略回答的是「哪里值得去」。可用户真正要的不是一份看起来完整的清单，而是一套能随偏好、预算、时间、同伴、天气和临场变化**不断收缩的选择系统**——它还得回答：为什么这一天先去这里而不是那里？为什么这家酒店比另一家更适合这趟出行？如果第三天下雨、如果航班延误两小时，该怎么改？

缺了这一层，行程会呈现一种很典型的状态：**信息全对，但照着走不通**。上午十点半逛完要干等到下午两点半；两个点隔三十公里也照排不误；晚上七点半还能给你排一座已经关门的博物馆。

所以智行拆的不是「先查什么、后查什么」，而是**四层上下文的职责边界**：

| 层 | 管什么 | 边界不清会怎样 |
|---|---|---|
| **世界知识** | 有哪些点位、在哪、什么类型、口碑如何、几点开门 | 只剩一本会说话的攻略书 |
| **用户偏好** | 预算敏感度、旅行强度、饮食禁忌、同行有老人小孩、讨不讨厌赶路 | 很懂你，但不知道明天会不会下雨 |
| **现实状态** | 天气、里程、房价档位、可订状态 | 变成搜索聚合器，没有节奏和取舍 |
| **当次计划** | 这一趟的日期、天数、人数、已选点位、已花预算、还没定的选择 | 要么反复问已经说过的话，要么把一次旅行的临时选择写成永久偏好 |

这个方向不是拍脑袋想出来的。Google 2025 年把 AI Mode 的 Canvas 扩展到旅行规划，把 Search、Flights、Maps、酒店、评论、网页内容和预订伙伴连在一条链路上——用户生成 itinerary 之后还能继续追问酒店位置、餐厅通勤、活动安排。旅行规划正在从「搜索结果集合」变成「持续组织计划的工作台」。

一次可靠的行程规划 = **世界知识的检索 + 用户偏好的排序 + 现实状态的校验 + 当次约束的收缩 + 可调整的行程策略**。

智行选的路是：用自然语言进来，用结构化数据出去，再收缩成一条**能照着走的时间轴**。模型负责理解意图和编排工具；事实性内容（天气、坐标、评分、里程、门票、营业时间）必须来自工具返回——工具没查到就说没查到，不用想象补。

两层保障让这句话不只是口号：**降级链路**保证没有模型也能跑真实工具，**独立复核**（`agent/checker.py`）用干净上下文再查一遍约束有没有真被满足，避免「自己排的自己说好」。

### 1.2 与参照项目的对比结论

我们逐行读了 [hello-agents 第 13 章的 trip-planner](https://github.com/datawhalechina/hello-agents/tree/main/code/chapter13/helloagents-trip-planner) 作为参照。结论和最初的直觉相反：

> **瓶颈不在 Agent 架构，在数据真实性。**

参照项目对外宣称的高德服务是空壳（`amap_service.py` 四个方法全部 `return []` / `{}` / `None`），真正出数据的路径是在 system prompt 里手写 `[TOOL_CALL:...]` 再用正则抠出来执行——那是提示词模拟工具协议，不是 function calling。它的兜底更严重：直接造 `北京景点1`、坐标按 `116.4 + i*0.01` 递增。

| 维度 | 参照项目 | 智行 |
|---|---|---|
| 数据来源 | LLM 填模板 + 兜底编造 | open-meteo / OSRM / 高德实时接口 |
| 工具协议 | 提示词 + 正则 | MCP 标准 JSON-RPC + Pi function calling |
| 失败处理 | 编 `北京景点1` | 标注「未取到」，降级数据集显式标「示例数据」 |
| 鉴权 / 持久化 | 无，结果存 sessionStorage | SQLite 账号 / 会话 / 消息 / 长期记忆，按用户隔离 |
| 依赖 | FastAPI + Vue + 多个包 | Python 标准库 + 原生 JS；Node 只给 Pi 用 |
| 呈现 | 高德 JS API 地图、图片、导出 | 独立攻略 HTML（含 Leaflet 地图）、docx、PNG、PDF |

它比我们好看的地方（分阶段进度条、可编辑行程、锚点导航）后来都补上了，见 §4。详细对比另见仓库外的 [对比分析与重构方案.md](../对比分析与重构方案.md)。

### 1.3 五条设计原则

| 原则 | 具体含义 | 代码里在哪体现 |
|---|---|---|
| **诚实优先** | 估算标估算，没取到说没取到，降级标来源 | `poi.py` 的 `source` 字段、`hotel.py` 的 `price_estimated`、`SYSTEM.md` 硬性规则 1/3/4 |
| **可执行优先** | 行程是时间轴不是列表：算通勤、看开没开门、排不下就留白并说明 | `mcp/tools/schedule.py`；`itinerary.py` 的时间轴循环 |
| **零 Python 依赖** | `python server.py` 一条命令能起，机房断网装不上 pip 也能演示 | `requirements.txt` 里一行依赖都没有，`mcp/net.py` 用 `urllib` |
| **工具层标准化** | 同一份工具表既能给 Pi 用，也能挂 Claude Desktop | `mcp/registry.py` 输出 MCP 标准 `inputSchema` |
| **一套输出结构** | Pi 链路和降级链路都产出 `(reply, steps, cards)`，前端不区分 | `agent/orchestrator.py` 的 `_pack()` |

### 1.4 规模与技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 后端 | Python 3.11+ 标准库 `ThreadingHTTPServer` | 单文件 `server.py`，路由 / 鉴权 / 静态 / SSE / MCP 网关 |
| 智能体 | 自研工具循环 `agent/local_agent.py` | 直接对 OpenAI 兼容端点发 `tools`，自己跑「要工具 → 执行 → 回填」；Pi 作为可选备选（`AGENT_ENGINE=pi`） |
| 工具协议 | MCP stdio（JSON-RPC 2.0） | 自实现 `initialize / tools/list / tools/call / ping` |
| 前端 | 原生 HTML / CSS / JS，无构建 | 三面板工作台 `planner.html` / `planner.css` / `planner.js`，旧对话页保留但不再路由 |
| 存储 | SQLite（WAL） | 5 张表，见 §5.5 |
| 外部服务 | open-meteo、OSRM、高德 Web 服务、百炼 OpenAI 兼容端点 | 全部 `urllib` 直连 |
| 代码量 | 约 **11000 行**（Python 6200 + 前端 3200 + 测试与文档） | 10 个 MCP 工具、35 个 HTTP 端点、98 项验收断言 |

---

## 2 快速开始

### 2.1 前置条件矩阵

| 需要 | 用来做什么 | 缺了会怎样 |
|---|---|---|
| **Node 22+** + `pi` | 智能体引擎（Pi agent harness） | 自动走**降级模式**：规则理解 + 真实工具调用，仍能出完整攻略文件 |
| **模型凭据** | Pi 调用大模型做决策 | 同上，回复末尾明确标注「不是 Pi 智能体」 |
| **`AMAP_KEY`** | 高德 POI 检索（全国地点 + 坐标） | POI 退回 `data/cities.json` 的 9 城示例，界面标注「示例数据」，**地图画不出来**（示例点位没有经纬度） |

也就是说：**没有 Node 和模型 Key 也能完整演示**，只是少了「模型自己决定调哪个工具」这一层。工具、数据、攻略文件、预算都是真的。这条降级路径是刻意留的——答辩现场额度挂了不至于开天窗。

Python 侧**零依赖**，`pip install` 什么都不用装（`requirements.txt` 是一份说明文件）。

### 2.2 五步安装

```bash
# 1) 装 Node 22+ 和 pi 引擎
npm i -g @earendil-works/pi-coding-agent@1.5.0
pi --version                       # 确认在 PATH 里

# 2) 配 Pi 的模型 provider（见 §2.4）
#    编辑 ~/.pi/agent/models.json，用 $环境变量 插值读 Key，不要把 Key 写死

# 3) 把智行的 MCP server 挂给 Pi（见 §2.4）
#    编辑 ~/.pi/agent/mcp.json，exposure 必须是 "direct"

# 4) 在项目根建 .env（见 §2.3 和 §3.2）

# 5) 起服务
cd zhixing-travel-agent
python server.py                   # Windows 用 python，Linux/macOS 用 python3
```

打开 <http://127.0.0.1:8000>，体验账号 `demo` / `demo1234`。

启动后终端会打印引擎状态、工具数量、体验账号。想让别人从手机访问：

```bash
BIND=0.0.0.0 python server.py
```

### 2.3 高德 Key 怎么申请

`poi.search_places` / `hotel.search` / `poi.geocode` 都走高德 Web 服务。申请步骤：

1. 打开 <https://lbs.amap.com/>，手机号注册个人开发者
2. 完成**实名认证**（个人用身份证），不做这步拿不到 Web 服务权限
3. 进控制台 <https://console.amap.com/dev/key/app>
4. 「应用管理 → 我的应用 → 创建新应用」，名称随便填
5. 点「添加 Key」，**服务平台必须选「Web服务」**

> ⚠️ 第 5 步最容易错：选成「Web端(JS API)」的 Key 不通用，后端调 `restapi.amap.com` 会直接鉴权失败。我们是服务端用 `urllib` 发 HTTP 请求，属于 Web 服务。

拿到 32 位 Key 后填进 `.env` 的 `AMAP_KEY`，重启服务生效。个人 Key 有日额度和 QPS 限制，`poi.py` 里做了关键词间 0.15 秒间隔和限流重试（`CUQPS_HAS_EXCEEDED_THE_LIMIT` 时等 0.8 秒）。

### 2.4 模型配置：Pi 的两个文件

**`~/.pi/agent/models.json`** —— 定义 provider 和可用模型。以阿里云百炼的 OpenAI 兼容端点为例：

```json
{
  "$schema": "https://pi.dev/schemas/models.schema.json",
  "providers": {
    "dashscope": {
      "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "api": "openai-completions",
      "apiKey": "$DASHSCOPE_API_KEY",
      "models": [
        { "id": "deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash (百炼)" },
        { "id": "deepseek-v4-pro", "name": "DeepSeek V4 Pro (百炼)" }
      ]
    }
  }
}
```

`apiKey` 写 `$DASHSCOPE_API_KEY`，Pi 会从环境变量插值读取——**Key 不落进任何配置文件**。也可以直接用 Pi 内置的 `anthropic` / `openai` 等 provider，配对应的 `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` 即可。

**`~/.pi/agent/mcp.json`** —— 把智行的工具挂给 Pi：

```json
{
  "mcpServers": {
    "zhixing": {
      "command": "python",
      "args": ["C:/path/to/zhixing-travel-agent/mcp/server_stdio.py"],
      "exposure": "direct",
      "description": "智行出行规划工具：城市地理编码、天气、城际路线、逐日行程"
    }
  }
}
```

> ⚠️ `exposure` 默认是 `codemode`，配合 `--no-builtin-tools` 会报 "MCP tools are only reachable from the codemode…"，**必须显式设为 `direct`**。
> 也可以命令行一把梭：`pi mcp add zhixing -- python /path/to/mcp/server_stdio.py`。

验证挂载：

```bash
pi mcp list
# zhixing: connected, 10 tools (direct, global)
```

Pi 会把工具名规范化：点号不合法，`weather.get_forecast` → `mcp__zhixing__weather_get_forecast`。`pi_bridge.py` 里有映射表还原成原名给前端显示。

### 2.5 装完的验证清单

| 检查 | 期望 |
|---|---|
| `curl localhost:8000/api/health` | `{"ok": true, "version": "1.0.0"}` |
| `curl localhost:8000/api/status` | `engine.llm_enabled = true`，`tools = 9` |
| `pi mcp list` | `connected, 10 tools (direct, global)` |
| 网页问「长沙未来三天天气」 | 出天气数据，`intent = pi` |
| 网页问「帮我排泉州 2 天行程」 | 出**文件卡片**，点开有 8 个区块的攻略 |
| `python tests/acceptance.py` | 67 项通过 |

---

## 3 配置参考

### 3.1 环境变量全表

全部可用环境变量覆盖，**不需要改源码**。`.env` 在启动时由 `config.py` 自动加载。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8000` | HTTP 端口 |
| `BIND` | `127.0.0.1` | 设 `0.0.0.0` 允许局域网访问 |
| `DB_PATH` | `data/zhixing.db` | SQLite 文件位置 |
| `DASHSCOPE_API_KEY` | 空 | 百炼 Key；可被 `LLM_API_KEY` 覆盖，也是 Pi `models.json` 的插值来源 |
| `LLM_API_KEY` | 空 | 通用模型 Key（优先于 `DASHSCOPE_API_KEY`） |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容端点；配百炼要改成 dashscope 地址 |
| `LLM_MODEL` | `deepseek-chat` | 记忆抽取、标题概括、专家会诊用的模型 |
| `LLM_PROVIDER` | `auto` | 保留字段 |
| `LLM_TIMEOUT` | `25` | 单次轻量模型调用超时（秒） |
| `AMAP_KEY` | 空 | 高德 Web 服务 Key，见 §3.1.1 |
| `FLYAI_API_KEY` | 空 | 飞猪（FlyAI）Key，查实时房价用，见 §3.1.1 |
| `PI_BIN` | `pi` | pi 可执行文件；没全局装可写 `node /path/to/cli.js` |
| `AGENT_ENGINE` | `local` | `local` 用自研工具循环；`pi` 回到 Pi（需那版 Pi 仍支持 MCP） |
| `PI_PROVIDER` | 空 | provider 名，如 `dashscope` / `anthropic` |
| `PI_MODEL` | 空 | 模型 ID，如 `deepseek-v4.1-flash` |
| `PI_SYSTEM_PROMPT` | 空 | 系统提示词文件路径；留空用项目根 `SYSTEM.md` |
| `PI_TIMEOUT` | `120` | 单轮对话等待上限（秒） |
| `PI_MAX_SESSIONS` | `6` | 同时存活的 Pi 子进程上限，LRU 淘汰 |
| `OSRM_URL` | `http://router.project-osrm.org/route/v1/driving` | 路网服务；用 http 是因为 macOS 自带 Python 3.9 链 LibreSSL |
| `HTTP_TIMEOUT` | `12` | 外部接口超时（秒） |
| `ALLOW_OFFLINE_FALLBACK` | `1` | 工具失败时是否允许用离线兜底数据 |
| `DISABLE_SIGNUP` | `0` | 设 `1` 关闭注册接口（公开部署必开） |
| `DEMO_PASSWORD` | `demo1234` | 体验账号密码（公开部署必改） |

### 3.1.1 三个 Key 从哪拿（附入口）

项目只需要三个 Key，全是免费或按量计费，个人都能申请。**任何一个不填都能启动**：缺高德就用 9 城示例数据、缺模型就走规则编排、缺飞猪只是查不到实时房价。

| Key | 用途 | 申请入口 | 怎么拿 |
|---|---|---|---|
| `AMAP_KEY` | 地点检索、地理编码、酒店 POI、地图瓦片 | [console.amap.com/dev/key/app](https://console.amap.com/dev/key/app) | 注册高德开放平台 → 控制台「应用管理」创建应用 → **添加 Key** → 服务平台选 **Web 服务**（不要选「Web端(JS API)」，那是另一套）→ 得到 32 位字符串。个人开发者每天有免费额度 |
| `DASHSCOPE_API_KEY` | 对话、工具编排、记忆抽取、会话标题 | [bailian.console.aliyun.com](https://bailian.console.aliyun.com/) | 阿里云账号登录百炼控制台 → 右上角「API-KEY」→ 创建我的 API-KEY（`sk-` 开头）。新账号每个模型有免费 token 额度；端点用 `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `FLYAI_API_KEY` | 飞猪实时房价（`hotel.quote`） | [flyai.open.fliggy.com](https://flyai.open.fliggy.com) | 飞猪/淘宝账号登录 → 页面上的「获取 API Key」→ 复制（`sk-` 开头）。**注册即送 5000 次不限期调用**，不用审批 |

飞猪这一项还有一条命令行等价路径（CLI 自己存 `~/.flyai/config.json`）：

```bash
npm i -g @fly-ai/flyai-cli
flyai config set FLYAI_API_KEY sk-你的key
```

两条路径都行：`.env` 里的 `FLYAI_API_KEY` 会以环境变量形式传给 CLI，优先于 CLI 自己的配置文件。

> 换模型（不是换 Key）时要注意：`LLM_MODEL` 必须是**百炼上已开通**的模型 ID，模型名写错会在第一轮对话时报 400。

### 3.2 `.env` 模板

项目根的 `.env` 已在 `.gitignore`，**不会入库**。照这个填：

```ini
# 模型（阿里云百炼 OpenAI 兼容端点）
DASHSCOPE_API_KEY=sk-xxxxxxxxxxxxxxxx
LLM_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
LLM_MODEL=deepseek-v4.1-flash
PI_PROVIDER=dashscope
PI_MODEL=deepseek-v4.1-flash

# 高德 Web 服务 Key
AMAP_KEY=你的32位key

# 飞猪（FlyAI）实时房价
FLYAI_API_KEY=sk-你的飞猪key
```

设置页（§4.10）能在运行时改 `DASHSCOPE_API_KEY` / `LLM_API_KEY` / `AMAP_KEY` / `FLYAI_API_KEY` / `LLM_MODEL` / `PI_MODEL`，写回 `.env` 并重建引擎进程，不用手改文件、不用重启。Key 只以 `7fce****4954` 形式回显。

### 3.3 部署

| 场景 | 做法 |
|---|---|
| 本机 / 答辩机房 | `python server.py`，最稳。没网也能演示降级模式 |
| 局域网（手机同屏） | `BIND=0.0.0.0 python server.py`，访问 `http://<本机IP>:8000` |
| **公网长期上线（推荐）** | **Docker + Cloudflare Tunnel**，完整 Pi 智能体、自动 HTTPS、不用公网 IP。见 [部署指南](docs/部署指南.md) |
| Render Blueprint | 仓库自带 `render.yaml`，连到 Render → New → Blueprint → 选仓库 |

推荐方案一句话：`cp .env.example .env` 填 Key 和 Tunnel token → `docker compose up -d --build`。
镜像同时装 Node 22 + pi + Python，启动时按容器内路径生成 Pi 的 `models.json` / `mcp.json`，
数据用两个 volume 持久化；宿主机不开任何端口，只有 cloudflared 能访问应用。

> ⚠️ **公开部署的安全前提**：链接发出去后任何人都能打开。务必在 `.env` 里改掉
> `DEMO_PASSWORD`、设 `DISABLE_SIGNUP=1`，并建议再加一层 Cloudflare Access。
> 否则等于把你的模型 Key 借给陌生人刷。详见部署指南「安全」一节。

> `render.yaml` 是早期留下的简易方案，只声明 Python 运行时、没装 Node 和 pi，
> 免费层会走降级模式。要完整智能体请用上面的 Docker 方案。

---

## 4 功能详解

### 4.1 对话能力矩阵

| 你说 | 它做 |
|---|---|
| 长沙未来三天天气 | `weather.get_forecast`，真实预报 + 带伞建议 |
| 从广州到长沙开车多久 | `route.plan_route`，OSRM 真实路网里程与耗时，长途会提示「该改高铁」 |
| 帮我排泉州 2 天行程，预算 1200，想看古建筑 | `itinerary.build_plan`，逐日安排 + 三餐 + 酒店 + 四项预算，**自动产出攻略 HTML / docx** |
| 这行程真能照着走吗 | 每站带到达 / 离开时刻、上一站过来的通勤分钟与公里；当天闭馆或到那儿已关门的点会被跳过，不当成排好了 |
| 做一份能直接照着走的完整攻略 | 先 `expert.convene` 四位专家会诊，再排行程，意见由主智能体消化进回答 |
| 帮我排个行程 | 不猜城市，直接追问目的地 |
| 我常住广州，预算一般 1500 | 抽成长期记忆，之后新会话也带着 |
| 不用问了，按老样子来 | 记住的是**取舍方式**（预算档、住宿底线、每天几点收工），第三次开始不必重说 |
| 那第二天呢 | 靠 Pi 的 `--session-id` 会话上下文接住，不用重说城市 |

排行程时会读未来天气：**那天下雨就换室内点位**；室内点位排完了会如实说「剩余请按天气取舍」，不假装排得下。

排程沿时间轴走，不是往三个固定格子里塞点：09:00 从酒店出发，通勤 31 分，09:31 到第一个点；逛 120 分钟，11:31 离开；午餐就近吃完，13:10 到下一个。景点当天闭馆、到那儿已经关门、要等超过 1 小时——都跳过并写进当天的 `note`，不假装排上了。详见 §4.12。

预算拆四项：**门票 / 住宿 / 餐饮 / 市内交通**。住宿价按档位估算并标注「估算」，门票取高德 `biz_ext.cost`（人均消费，餐饮类会被排除），多数景点该字段为空——不拿编出来的数字充准确。

### 4.2 三条链路，一套输出

```
                    ┌─ 有模型 Key（默认）→ agent/local_agent.py
                    │      发 tools 给模型，自己跑工具循环
用户输入 ───────────┼─ AGENT_ENGINE=pi 且那版 Pi 支持 MCP → Pi 智能体
                    └─ 都没就绪 → agent/fallback.py
                                  （规则理解 + 直接调工具）
                              ↓
                  都是 (reply, steps, cards)
                  前端不区分，只在回复末尾标注是否降级
```

**为什么默认不再走 Pi。** Pi 从 0.74 起官方移除了 MCP（README 原话：No MCP），模型拿不到我们的工具，只能把调用写成 `mcp__zhixing__weather_get_forecast` 这样的文字，看起来像在调、实际什么都没执行。等一个不存在的扩展不如自己做：工具注册表本来就在我们手里，直接对模型发 `tools`、拿 `tool_calls`、执行、回填，少一层子进程反而更稳。

本地循环的约束：最多 5 轮工具调用；单个工具失败会以「这项没取到」回填并要求模型如实说明，不允许编造；工具名沿用 `mcp__zhixing__` 前缀，`SYSTEM.md` 不用改。

降级触发条件：没有模型 Key、模型 401/403、本轮没有任何输出。模型硬报错后会**冷却 120 秒**，期间直接走规则编排，不再每轮白等一次失败。

降级模式不冒充智能体：回复末尾有一段 `> 当前为降级模式…`，步骤区第一条也是显式的「降级模式」卡片。

### 4.3 流式进度与思考轨迹

`POST /api/chat/stream` 是 SSE。后端把 Pi 的 JSONL 事件流实时转给浏览器：

| 事件 | 载荷 | 界面表现 |
|---|---|---|
| `hello` | `session_id` | 建立本轮会话 |
| `stage` | 文字 | 进度条文案，如「理解你的需求」 |
| `tool` (`phase=start/end`) | `name` / `args` / `ok` / `ms` | 「正在调用 weather.get_forecast（第 1 个工具）…」 |
| `delta` | 文本块 | 打字机逐字输出 |
| `done` | 完整 `result` + `session_id` | 渲染最终消息与文件卡片 |
| `error` | 错误信息 | 显示失败原因 |

**不是假的进度动画**——每个工具步都带真实参数、成功与否和耗时，点「思考过程」能逐条核对。

### 4.4 双击 ESC 打断

第一次按提示「再按一次 ESC 可以打断」，800ms 内再按就发 `POST /api/chat/abort`。后端对对应 Pi 会话发 RPC `abort` 命令，已输出的文字保留，末尾标「已打断」。打断过的进程下一轮自动重建，避免状态不干净。

### 4.5 长期记忆：越用越懂你

大模型 + MCP 查数据，如今是标配。真正的差距出现在**第二次、第三次用**的时候：它还记不记得你。

多数产品记的是标签——「喜欢博物馆」「喜欢日料」。这类信息价值有限，换不来更好的排序。旅行偏好真正的形状是**取舍方式**：

| 标签（没用的记忆） | 取舍方式（有用的记忆） |
|---|---|
| 喜欢博物馆 | 一天最多两个大景点，第三个要留空 |
| 预算 1500 | 预算紧张时先省住宿，不省餐饮 |
| 喜欢安静 | 不接受临街房型，愿意为位置多付 10% |
| 喜欢古镇 | 讨厌连续换酒店，能连住就连住 |

所以我们存的是**这位用户在冲突面前怎么选**。

**越用越懂你，长这样**：

| 第几次 | 用户说了什么 | 系统记下什么 | 下次的变化 |
|---|---|---|---|
| 第 1 次 | 「预算 1500 排泉州两天」 | 预算习惯：1500 档 | — |
| 第 2 次 | 「上次那家酒店临街太吵」 | 住宿偏好：拒绝临街、可加价 | 排酒店时先过滤临街房型 |
| 第 3 次 | 「不用问，按老样子来」 | 节奏偏好：一天两点、午后要歇 | 直接出方案，不再追问强度 |

到第三次，用户只需要说「老样子，去厦门」，系统就知道预算档、住宿底线、每天几点收工。

技术上不复杂，难在**克制**：

```
用户说「我常住广州，预算一般 1500」
        ↓ 规则预筛（命中「我住 / 我预算」等词才触发，省钱）
        ↓ 一次独立的轻量模型调用抽成 {key, value}
   SQLite memories 表（UNIQUE(user_id, key)，按用户隔离）
        ↓ 每轮对话前
   prompt 前缀 [我对你的长期了解] → Pi
```

- **抽取异步**，不拖慢回复；抽失败静默跳过——记忆是加分项，不能因为它把对话搞坏
- **设置页可见可删**：长期记忆标签页能看全部、手动增删、一键清空。记错了要能改
- **绑定场景，不写永久**：这次蜜月住高端，不代表以后都奢华；和朋友的偏好不能覆盖亲子出行。所以记忆要绑「独自 / 情侣 / 家庭 / 商务」，不能一条「预算习惯」永久生效

最后一条是这类系统最容易犯的错：把一次旅行的临时选择写成永久档案。**记忆的价值在「越用越准」，不在「记得越多」。**

### 4.6 会话管理与标题

- 侧边栏会话项悬停出现 `⋯`：重命名 / 导出 Markdown / 删除（二次确认）
- 标题不再截首句前 18 字。首轮答完后后台起线程，把「用户原话 + 回答开头」交给模型概括成 ≤12 字

```
帮我排泉州两天行程，预算1200，想看古建筑  →  泉州两日古建筑攻略
长沙未来三天天气怎么样                     →  长沙未来三天天气查询
从广州到长沙怎么走，开车要多久              →  广州到长沙自驾路线时长
```

约 2 秒写库，前端 6 秒后刷一次列表。模型失败就保留截断标题，**绝不因为起标题把对话搞挂**。

### 4.7 文件上传

输入框左侧 `+`，单文件 8MB 以内：

| 类型 | 处理方式 |
|---|---|
| png / jpg / webp / gif | 转 base64 调视觉模型描述（实测能认出地图上的道路和地名），把描述注入对话 |
| txt / md / csv / json | 直接读文本 |
| docx | 解 zip 读 `word/document.xml`，按 `<w:t>` 抽正文 |
| pdf | 解 FlateDecode 流抓 `Tj/TJ` 文本；扫描件抽不出会明确告知 |

**为什么不直接把图片塞给 Pi**：Pi 的 RPC `prompt` 只接受字符串，塞不进二进制。所以服务端先把图片转成文字描述再注入，Pi 那边一行没改。

### 4.8 专家会诊：四位专家，模型自己决定要不要开

固定流水线会让「长沙天气」也等一分钟，所以做成工具 `expert.convene`，由主智能体判断：

```
「泉州两天怎么玩」          → 直接 itinerary，约 20 秒
「做份完整攻略，能照着走」   → 会诊 + itinerary，约 80 秒
```

会诊内部四位专家（**景点 / 天气 / 酒店 / 美食**）并行发言：

- 数据由 Python 先查好（景点、天气、酒店、餐厅），专家只负责判断，不负责找数据
- 每个专家 = 一次独立模型调用 + 一个角色提示词，互不共享上下文
- 四位并行约 21 秒（串行要 60 秒）
- 美食专家单独检索餐厅候选，含名称、评分、人均消费、地址；提示词要求按早/午/晚分餐次、排除快餐便利店、说明人均口径
- 没有「行程规划师」：排程交给 `itinerary`，避免重复劳动

**为什么不用 4 个 Pi 子进程**：Pi 子进程会再拉起 MCP server，形成无限递归。所以专家是「角色 + 一次调用」，不是另一个 agent 进程。

**专家意见不出现在界面上。** 四份意见是给主智能体消化的素材，由它合并、权衡、改写成连贯回答。`SYSTEM.md` 明确禁止「景点专家说…」这类逐条转述，也禁止叙述执行过程（「我先查了天气」「召集专家会诊」）。用户要的是结论，不是会议纪要。

### 4.9 攻略文件：交付物才是成品

排出行程后，后端自动把这一轮的**全部数据**编成独立文件，作为一张文件卡片随回答返回，**不需要用户点导出**：

```
itinerary 卡片生成
      ↓ orchestrator._deliver(cards)   收集 weather / route / hotel / poi 一起传入
static/guides/trip-2day-<id>.html      独立网页攻略
static/guides/trip-2day-<id>.docx      Word 文档（手写 OOXML）
      ↓
cards 只保留 {"type": "files"}         会话里不再刷天气卡、酒店卡
```

HTML 攻略含 8 个区块：

| 区块 | 内容 |
|---|---|
| 出发前须知 | 温差、降水日、门票预约、住宿与交通口径，每条都能在数据里找到依据 |
| **点位地图** | Leaflet + 高德瓦片，按天分色编号 marker、虚线连线、Day 筛选、点清单定位并弹窗 |
| 逐日安排 | 时间 / 点位（含评分、地址）/ 门票 / 停留 / 距上一站直线距离，当天顺序一行 A → B → C |
| 天气 | 每日卡片，降水 ≥60% 标红，附「越往后越不准」提示 |
| 住宿 | 表格（名称 / 地址 / 评分 / 估算价 / 距首站），明确标注是估算 |
| 预算 | 四项拆分 + 占比 |
| 交通 | 城际（如有）+ 市内方式与费用 |
| 贴士 | 工具给的提醒 + 口径说明 |

地图用高德瓦片有个顺手的好处：POI 坐标和瓦片同为 **GCJ-02，不需要坐标转换**，标记和底图天然对齐（用 OSM 瓦片就得先转 WGS-84，差 100–600 米）。实测 10/10 瓦片加载成功，能看到中文地名。断网时只显示一行提示，其余区块不受影响。

文件名只用 ASCII：URL 里带中文会让不少 HTTP 客户端在编码处直接报错（踩过）。docx 是手写 OOXML（zip 里塞 `[Content_Types].xml` / `_rels/.rels` / `word/document.xml`），**不引 python-docx**，Word / WPS 可继续编辑。

放置逻辑：对话里给完结论就该有成品，多一步点击就多一次流失。生成失败只是少一张卡片，不影响这轮对话。

### 4.10 界面、主题与交互

主界面在 v1.2 换成了三面板工作台，不再是「一问一答 + 卡片」的对话框。

| 功能 | 说明 |
|---|---|
| **三面板** | 地图铺满整个工作区，左右面板是**浮在地图上的卡片**（16px 圆角 + 阴影）。收起只改面板自身宽度，地图既不 resize 也不重新 fitBounds，所以展开/收起时画面**零位移**——和 TREK 同一套结构。分隔条贴在面板内边缘，可拖、方向键微调、双击复位 |
| **收起按钮** | 对齐 TREK 的 PanelTab：36×36，打开时是贴在面板内边缘的「耳朵」（外压 8px、外露 28px、只圆外侧）；收起后变成强调色实心方块，退到距边 10px 处，图标随之翻转 |
| **底部胶囊** | 居中圆角容器，Enter 发送、Shift+Enter 换行；回复在胶囊上方浮层里流式显示，可收起，点「智」重开 |
| **明暗主题** | 右上角图标切换，亮色是**暖色调**（米白纸感 `#fbf6ef` + 焦糖橙 `#c9762b`）。选择存 localStorage |
| **设置** | 左上角菜单 → 设置：模型 Key / 高德 Key / 模型名 / 退出登录。Key 脱敏回显，写入 `.env` |
| **行程（左栏）** | 去程 / 返程是两张交通卡（去程在首、返程在尾），下面是「整趟」交通条；每天一张卡：卡头是 `D1 日期 · 天气 · 时刻标记`，第二行是住宿药丸 + **一排五格交通控件**，中间每条地点行是 `缩略图 + 名称 + 时间区间 · 类型 · 地址`，点与点之间插一条「线—胶囊—线」的通勤段，每天首站上方与末站下方各有一条酒店往返段，餐行点一下就能换一家 |
| **行程编辑** | 拖点位换序、跨天移动（拖到列表上下边缘会自动滚动）、`⋯` 菜单兜底、就地搜点；每天可折叠，点天头把地图聚焦到那天；防抖 700ms 自动保存，顶栏显示「已保存 14:03」 |
| **天数** | 拖天头整块重排（序号与日期跟着位置重算）；每天 `⋯` 支持上移 / 下移 / 在当天后面加一天 / 清空 / 删除；列表末尾有「＋ 加一天」。加删天后住宿按「天数 − 1 晚」重算，变更条会写「天数 3→4」 |
| **每日备注** | 每天一行自己的备注，点一下就能改，Enter 保存 / Esc 取消；存在 `day.user_note`，不会被重算覆盖 |
| **多选批量** | 左栏与右栏各有一个多选开关：右栏勾若干地点 → 一次「加入 D…」或「移出行程」；左栏勾若干点位 → 一次「移到 D…」或「删除」。全部走一次 PATCH，只算一次 diff |
| **改动可见** | 左栏顶部变更条列出新增 / 移除 / 换天 / 时刻变化，改过的卡片带角标；顶栏撤销（或 Ctrl+Z）可回退 20 步 |
| **右栏地点** | 添加按钮、搜索、多选、显示 / 分类 / 评分 / 排序四个筛选，地点 / 美食页签；行内评分、地址、已安排状态、真实照片；每行 `⋯`（详情 / 加入某天 / 地图上看 / 移出）与右键同菜单，也可拖到某天 |
| **地点详情** | 多图图集 + 缩略图切换，点图进灯箱（左右翻、Esc 关）；评分 / 人均 / 菜系；营业时间与电话；餐馆列「食客常点」（来自高德 `tag` 的真实菜品标签）；「看真实评价」直达高德详情页 |
| **住宿** | 行程顶部「住」这一条打开预订式表单：名称、地址（搜到酒店自动带坐标）、入住 / 退房日期、每晚价格、房型房号、确认号、链接、备注。价格按「单价 ×（天数−1）」进预算，坐标决定每天从哪儿出发 |
| **交通（大交通）** | 每段是一个 **booking**，卡片坐在它所属那天的顶上（去程默认 D1、返程最后一天），可以**拖到别的天**——约束也跟着走：拖到 D2，D2 从到站 + 30 分钟起排、D1 不再被它卡住。卡片显示「A 至 B + 起止时刻 + 方式·车次·座位 + 状态」，右侧地图钮在地图上看「车站 ⇢ 当天首站」这条线。表单含：状态（未订 / 已确认 / 已取消，取消的不参与排程）、方式（飞机/高铁/动车/火车/汽车/大巴/轮渡/其他）、班次、座位、两地、起止日期时间、票价、确认号、链接、**旅客**、**中转段（可增删，卡片逐段显示）**、**附件（名称\|链接）**、备注；两段式的票就填一条中转段，卡片会各占一行 |
| **市内交通** | **三层继承**，改哪层只影响哪层：①整趟默认——行程顶部那条「整趟」五格控件；②当天覆盖——每天天头的「市内」五格，单独设过会在右侧标「本天」，否则标「整趟」；③单段覆盖——点两站之间那颗通勤胶囊（方式 · 分钟 · 公里），单独指定后变成实底 + 小圆点。菜单最后一项永远是「跟随当天（X）」或「跟随整趟（Y）」，一键清掉该段的设置。步行 / 公交 / 地铁 / 打车 / 自驾各有一档速度与等候开销，改完按新方式重算每段时长、点位时刻与交通费；酒店到首站 / 末站回酒店这两段也能单独改 |
| **地图分类条** | 地图顶部一条浮动图标条（餐厅/咖啡/酒吧/住宿/景点/博物馆/自然/活动/烘焙/超市）。选中一类 → 按当前视野拉最多 50 个点，**全都铺到地图上**（近距离自动聚合成带数字的气泡），右栏同步列出同一批；拖动地图后出现「搜索此区域」按新视野重搜 |
| **地图标记** | 行程点位是照片圆点 + 当天第几站的数字角标（没照片时用天色的纯色圆点）；住宿是床图标方块；餐是刀叉圆点；探索出来的点用分类色。点任意标记都能打开该地点详情 |
| **标记悬停卡** | 鼠标停在地图标记上，跟着光标弹一张卡：缩略图、名称、评分、分类、地址；不接收指针，移开即收 |
| **地图联动** | 按天分色编号，点卡片 `panTo`，点 marker 高亮卡片 |
| **导出** | 攻略 HTML / docx、`.ics` 日历、只读分享链接 |
| **动效** | 面板宽度与边缘按钮同步过渡、每天折叠、浮层、提示、marker 都有动画；遵循 `prefers-reduced-motion` |
| **地图控件** | 隐藏 Leaflet 的缩放按钮（滚轮与双指仍可缩放）；分类条与 D1/D2 图例都固定在窗口正中，面板开合不动 |
| **胶囊位置** | 固定在窗口正中，不随左右面板开合移动；图例仍按地图可见区域居中 |
| **响应式** | 窄于 900px 切成 行程 / 地图 / 地点 三个标签页，面板让出底部胶囊与标签栏，顶栏操作收进「⋯」 |

> v1.1 的全屏工作台浮层和旧对话页随本次改版退役；PNG / PDF 截图导出、景点大图图集也一并下线，照片改为右栏行内缩略图。

### 4.11 Markdown 与安全

渲染器先 `escapeHtml` 再拼标签，所以模型输出里的 `<img onerror=...>` 会原样显示为文本。验收脚本 AC-17 专门断言这一点。

### 4.12 约束收缩：从「看起来完整」到「真能照着走」

§1.1 讲了四层各管什么，这一节讲**冲突发生时怎么办**——旅行规划的价值几乎全在这里。

#### 约束是有硬度的

用户一句话里，约束的硬度并不一样：

| 类型 | 例子 | 系统怎么对待 |
|---|---|---|
| **硬约束** | 日期、天数、人数、总预算 | 不满足就是不合格，必须收缩到满足为止 |
| **强软约束** | 同行有老人、饮食禁忌 | 转成过滤条件，做不到要明说原因 |
| **软偏好** | 兴趣标签、口碑、是否出片 | 只影响排序，冲突时可以让步 |

预算超了不是通知用户「你超了」一句了事，而是按固定顺序往下压：**降住宿档位 → 换掉收费点位 → 给出最低可行金额**。每一步记进 `adjustments`，说明改了什么、为什么改。这是「规划系统」和「拼装器」的分界线——把取舍做在系统里，而不是把取舍推回给用户。

#### 时间轴：每一步过四个判断

早期版本用三个固定时间槽（09:00 / 14:30 / 19:30）往格子里塞点。后果是：上午 10:30 逛完要干等到下午；两个点隔 30 公里也照排不误；19:30 还能给你排一座已经关门的寺庙。

现在排程沿时间轴推进：

```
09:00 酒店出发 → 通勤 31 分 → 09:31 到 A（营业 09:00–17:00 ✓）
      → 停留 120 分 → 11:31 离开 → 午餐 11:41 → 13:10 到 B …
```

| 判断 | 不过怎么办 |
|---|---|
| 当天闭馆（`open_time` 明写「周一闭馆」） | 跳过这个点 |
| 到那儿已关门，或要等超过 60 分钟 | 跳过，换下一个 |
| 离上一站超过 5 公里 | 先在 5 公里内找，找不到才放宽全城 |
| 同一天已排满 3 个点 | 停手，留白比硬塞好 |

配套细节：停留时长按类型给（博物馆 120 分、寺庙 45 分、公园 100 分），不再是全行程一个 120；通勤按交通方式算（步行 4.8 km/h、公交 15 km/h 含候车、自驾 25 km/h 含找车位），结果标「估算」不装精确；同一景区的多个 POI 按「坐标 250 米内 + 名字有 3 字公共片段」合并，否则一张表里会出现两个开元寺。

#### 空白要说出来

排不下的地方不瞒着，这几种都会写进当天的 `note`：

- 当天有雨、室内点位已排完，剩余请按天气临时取舍
- 有几个点因营业时间对不上被跳过
- 某段之后到下一顿有 2 小时空档，可以回酒店歇会儿或临时加点

空白是真空白，不是漏排。用户看到 `note` 才知道该不该自己补一手。

#### 为什么这四层不能揉成一个 prompt

揉在一起会立刻出问题：世界知识靠模型记忆顶替 → 编景点；用户偏好被一次旅行污染 → 蜜月住过一次五星，以后默认奢华；现实状态不重查 → 拿旧攻略的营业时间排今天；当次计划写进长期档案 → 这次跟朋友去，偏好覆盖了上次带父母的。

四层分开之后，一句话能落到哪一层是清楚的：

> 「预算 1200 排泉州两天，想住得离古城近点」
> → 1200 和两天进硬约束，泉州进世界知识，「离古城近」进软偏好排序，酒店档位和古城坐标进现实状态。

---

### 4.13 Alpha 冲刺：从「能排」到「能改、能验、能比」

前两轮证明了两件事：数据是真的，行程是能照着走的。但这两件事都有个前提——**用户接受系统排的那一版**。一旦他想调换顺序、临时加个点、或者想知道「这份计划到底靠不靠谱」，产品就接不住了。

Alpha 冲刺补的就是这一段。八个功能，一条主线：**把行程变成可编辑、可验证、可比较的对象**。

| 功能 | 入口 | 关键行为 |
|---|---|---|
| 三面板工作台 | 主界面 | 左行程 / 中地图 / 右地点，分隔条可拖动；拖拽换序、跨天移动、`⋯` 兜底、就地搜点、20 步撤销 |
| 对话驱动修改 | 底部胶囊 | 带 `trip_id` 的多轮对话；agent 调 `itinerary.revise` 在**现有行程**上增删换点，服务端逐项比对并高亮 |
| 重算与变更说明 | 保存时自动 | 服务端重推到达/离开时刻、通勤、三餐时间、预算四项，并回一句「D1 少 1 个点位，通勤多 22 分钟」 |
| 数据来源与时效 | 行程卡底部一行 | 景点/天气/酒店各来自哪、几点取的；降级数据用琥珀色标出，`local` 绝不写成「高德」 |
| 专家会诊实录 | 会诊后自动出卡 | 四位专家原文折叠展示，正文仍由主智能体合并取舍 |
| 双方案对比 | 行程卡「对比」 | 同一需求排「经济+公交」与「舒适+自驾」两版，并排给出差价与通勤差 |
| 行程体检 | 行程卡「体检」 | 七条确定性规则打分（A/B/C）+ 模型建议（不扣分） |
| 日历导出 | 导出发单「加入手机日历」 | RFC 5545 折行、唯一 UID、本地浮动时间，可直接导入手机日历 |
| 只读分享 | 导出发单「生成只读分享链接」 | 一程一链，免登录打开攻略页，页头标「只读分享」 |

**体检的七条规则**（权重固定，不调模型，同样行程每次结果一致）：

| 编号 | 判定 | 扣分 |
|---|---|---|
| `OPEN_CONFLICT` | 到达时间不在营业窗口内（`open_known` 为真才判） | 25 |
| `OVER_BUDGET` | 预计花费超过用户预算 | 20 |
| `RAIN_OUTDOOR` | 降水概率 ≥60% 仍排户外点位 | 15 |
| `NO_SPOTS` | 某天没有点位 | 15 |
| `OVERLOADED` | 单日点位 >3 | 10 |
| `FAR_JUMP` | 相邻两点直线距离 >15 km | 10 |
| `LONG_GAP` | 相邻两项间隔 >180 分钟 | 5 |

三个实现上的取舍：

- **时刻只在服务端算。** 前端拖完只改数组顺序，`PATCH` 里调 `recalc.recompute()` 重推时间轴。两边各算一套，迟早对不上。
- **diff 跟库里的旧版比，不跟请求体比。** 用户是先在前端删/挪、再一次性保存，只比请求体的话「删了一个点」根本看不见。
- **重算失败不写库。** 宁可这次保存不生效并返回 500，也不能落一份时刻错乱的行程。

验收脚本追加 22 条断言（AC-70 ~ AC-90），覆盖持久化、越权、重算连续性、diff 文案、预算求和、七条规则的命中、双方案、ICS 格式与折行、会诊原文、来源映射。当前 **90 项通过 / 0 失败 / 1 跳过**。

---

## 5 架构

### 5.1 分层图

```
浏览器（原生 HTML/CSS/JS，无构建）
        │ fetch + Cookie / SSE
server.py（标准库 ThreadingHTTPServer：路由 / 鉴权 / 静态 / MCP 网关 / SSE）
        │
        ├─ agent/orchestrator.py   把 Pi 事件流翻成 steps / cards / files
        │      ├─ pi_bridge.py     启动 Pi 子进程、会话池、JSONL 收发、abort
        │      ├─ fallback.py      降级链路（规则理解 + 直接调工具）
        │      ├─ memory.py        长期记忆抽取与注入
        │      ├─ checker.py       行程复核
        │      ├─ titler.py        会话标题概括
        │      ├─ attachments.py   上传文件解析
        │      └─ guide.py         攻略 HTML / docx 渲染
        │
        │ JSONL over stdin/stdout（--mode rpc）
   pi --session-id <sid> --session-dir data/pi-sessions --no-builtin-tools
        │ MCP stdio（Pi 内置 MCP 支持）
   mcp/server_stdio.py  ──  同一份工具表，外部 MCP 客户端也能挂
        │ registry.call_tool
   mcp/tools/  geo · poi · hotel · weather · route · itinerary · experts
        │
   外部服务 ──  open-meteo（天气/地名）· OSRM（路网）· 高德（POI/酒店）· 百炼（模型）
        │
   db.py  ──  SQLite：users / sessions / messages / tokens / memories
```

### 5.2 一次对话的生命周期

1. 浏览器 `POST /api/chat/stream`，body 带 `message` / `session_id` / `attachments`
2. `server.py` 校验 Cookie token、按 `user_id` 校验会话归属，落库用户消息
3. `orchestrator.respond()` 异步触发长期记忆抽取（不等待）
4. 探测 Pi 是否可用；不可用直接进 `fallback.respond()`
5. `pi_bridge.session(sid)` 取或建一个长驻 Pi 子进程（LRU 上限 6）
6. 组装 prompt：有长期记忆就加 `[我对你的长期了解]` 前缀
7. 发 RPC `prompt`，逐行读 JSONL 事件：`tool_execution_start/end` → steps，`text_delta` → 打字机
8. 工具结果里的 `structuredContent` 被翻译成 cards；Pi 规范化过的工具名还原成 `weather.get_forecast` 这种原名
9. 排出行程后 `_deliver()` 生成 HTML + docx，cards 收敛成一张文件卡片
10. 落库助手消息，`emit(done)`；`title_pending` 时前端 6 秒后刷新会话列表拿新标题

### 5.3 为什么用 Pi，以及它的代价

Pi 是 agent harness，负责工具调用循环、重试、上下文压缩、steering。我们让它跑在子进程里，通过官方内置 MCP 支持挂载自己的工具：

```bash
pi --mode rpc \
   --session-id s<id> \
   --session-dir data/pi-sessions \
   --no-builtin-tools \
   --provider dashscope --model deepseek-v4.1-flash
```

| 参数 | 为什么 |
|---|---|
| `--mode rpc` | JSONL over stdin/stdout，官方为「非 Node 集成」准备，Python 可直接驱动 |
| `--session-id` | 会话持久化。**不是** `--no-session`——多轮上下文（「那第二天呢」）由 Pi 自己维护，我们不用拼历史 |
| `--no-builtin-tools` | 关掉 Pi 自带的 read / write / edit / bash。它本职是编程助手，关掉后只剩业务工具，等于裁成领域 agent |
| 系统提示 | 通过 `--system-prompt <path>` 显式指向项目根 `SYSTEM.md`。**Pi 自动发现的上下文文件是 `AGENTS.md` / `CLAUDE.md`，不认 `SYSTEM.md`**——早期只把文件放在根目录，提示词其实一直没生效（2026-11-08 修复）。传路径而非中文文本，避免 Windows 下经 cmd 转义乱码；`PI_SYSTEM_PROMPT` 可覆盖 |

**代价说清楚**：`python server.py` 不再是唯一前置，还需要 Node、pi、模型凭据才能拿到「真正的智能体」体验。换来的是多轮工具编排、失败重试和上下文管理，而不是写死的 `if/elif`。

### 5.4 工具层：一份表，两种消费者

`mcp/registry.py` 里每个工具带标准 `inputSchema`，`describe_for_prompt()` 生成的 schema 天然等价于 OpenAI `tools`。同一个 `server_stdio.py` 既能被 Pi 挂载，也能被 Claude Desktop 挂载。这是当初没换框架的主要原因——基础已经具备，只差接上。

### 5.5 数据模型

SQLite（WAL，`busy_timeout=5000`），5 张表：

| 表 | 关键字段 | 用途 |
|---|---|---|
| `users` | `id, username UNIQUE, password_hash, salt, created_at` | 密码加盐哈希，不存明文 |
| `sessions` | `id, user_id, title, created_at, updated_at` | 会话；标题由模型概括 |
| `messages` | `id, session_id, role, content, steps_json, cards_json, created_at` | 消息连步骤和卡片一起存，回看时完整还原 |
| `tokens` | `token PRIMARY KEY, user_id, created_at` | Cookie 会话令牌 |
| `memories` | `id, user_id, key, value, source, created_at, updated_at, UNIQUE(user_id,key)` | 跨会话长期记忆，按用户隔离 |

`idx_messages_session` 索引加速按会话取消息。所有查询都带 `user_id` 条件，验收脚本有专门的会话隔离断言。

### 5.6 前端结构

`app.js` 是一个 IIFE，按职责分区：主题与状态 → API 封装 → Markdown 渲染 → 消息与卡片渲染 → 地图与图集 → 导出 → 设置与记忆 → 会话管理 → 流式发送 → 事件绑定。没有框架、没有构建、没有 npm 依赖，Leaflet / html2canvas / jsPDF 从 CDN 引入且失败时各自降级。

---

## 6 API 参考

### 6.1 端点全表

除 `/api/health` / `/api/status` / `/api/tools` / `/api/mcp` 和注册登录外，其余都需要 Cookie 鉴权。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/status` | 引擎状态、工具数、统计、最近调用轨迹 |
| GET | `/api/tools` | 工具表（含 inputSchema） |
| POST | `/api/mcp` | MCP JSON-RPC 网关，免登录 |
| POST | `/api/register` | 注册 |
| POST | `/api/login` | 登录，下发 Cookie |
| POST | `/api/logout` | 退出 |
| GET | `/api/me` | 当前用户 |
| GET | `/api/settings` | 读设置（Key 脱敏） |
| POST | `/api/settings` | 写设置到 `.env`，改模型会重建引擎 |
| GET | `/api/memories` | 读当前用户的长期记忆 |
| POST | `/api/memories` | 增一条长期记忆 |
| POST | `/api/memories/delete` | 删一条（按 key） |
| POST | `/api/memories/clear` | 清空当前用户全部记忆 |
| POST | `/api/chat` | 一次性返回完整结果（测试用） |
| POST | `/api/chat/stream` | **SSE 流式**，前端主链路 |
| POST | `/api/chat/abort` | 打断当前轮 |
| POST | `/api/upload` | 上传附件，返回解析后的文字 / 图片描述 |
| POST | `/api/guide` | 手动生成攻略 HTML 或 docx |
| GET | `/api/sessions` | 会话列表 |
| POST | `/api/sessions` | 新建会话 |
| GET | `/api/sessions/<id>/messages` | 会话消息（含 steps / cards） |
| GET | `/api/sessions/<id>/export` | 导出会话 Markdown |
| POST | `/api/sessions/<id>/rename` | 重命名 |
| DELETE | `/api/sessions/<id>` | 删除会话 |
| POST | `/api/trips` | 保存一份行程，返回 id（前端首次编辑时自动调用） |
| GET | `/api/trips` | 当前用户的行程列表 |
| GET | `/api/trips/<id>` | 取单份行程（含完整 plan） |
| PATCH | `/api/trips/<id>` | 保存新顺序，服务端重算时刻/通勤/预算，返回 `plan` + `diff` |
| DELETE | `/api/trips/<id>` | 删除行程（连带作废分享链接） |
| POST | `/api/trips/<id>/check` | 行程体检：规则评分 + 模型建议 |
| GET | `/api/trips/<id>/ics` | 导出 `.ics`（本地浮动时间，可直接导入手机日历） |
| POST | `/api/trips/<id>/share` | 生成只读分享链接 |
| GET | `/share/<token>` | 免登录只读攻略页（复用攻略模板） |
| POST | `/api/compare` | 同一需求排「省钱 / 省时」两版并给出差异 |

### 6.2 核心返回结构

```json
{
  "reply": "……（Markdown）",
  "intent": "pi | fallback | aborted",
  "steps": [
    { "title": "weather.get_forecast", "kind": "tool", "tool": "weather.get_forecast",
      "args": { "city": "长沙", "days": 3 }, "ok": true, "ms": 812,
      "summary": "长沙 3 天预报，已返回结构化结果" }
  ],
  "cards": [
    { "type": "files", "data": { "destination": "泉州", "days": 2,
      "items": [
        { "kind": "html", "label": "网页版攻略", "name": "trip-2day-4494.html",
          "url": "/static/guides/trip-2day-4494.html", "size": 19789 },
        { "kind": "docx", "label": "Word 文档", "name": "trip-2day-4494.docx",
          "url": "/static/guides/trip-2day-4494.docx", "size": 2332 }
      ], "note": "完整攻略（含2 天行程、天气、6 家酒店、点位地图）已生成……" } }
  ],
  "elapsed_ms": 20500,
  "engine": { "llm_enabled": true, "model": "deepseek-v4.1-flash", "label": "Pi agent harness（RPC）" },
  "session_id": 59,
  "title_pending": true
}
```

`steps[].kind` 取值：`tool` / `thought` / `compose` / `deliver` / `warn`。
`cards[].type` 历史上有 `weather` / `route` / `itinerary` / `hotel` / `poi` / `files`；**当前排完行程后只会返回 `files`**，明细都进文件了（旧会话回看时仍会渲染其它类型）。

### 6.3 SSE 事件

见 §4.3。每行 `data: {json}\n\n`，响应头带 `Connection: close`——`HTTP/1.1` 下没有 `Content-Length` 的流式响应必须显式关闭，否则客户端会一直等 EOF（踩过）。

### 6.4 错误约定

| 情况 | 表现 |
|---|---|
| 未登录 | 401，`{"error": "..."}` |
| 会话不属于当前用户 | 403 |
| 路径不存在 | 404 |
| 工具参数不合法 | MCP `isError: true` + 可读中文错误 |
| 模型 401/403 | 转成本地降级，冷却 120 秒 |
| 外部接口超时 | 工具如实报错，不用编的数据填 |

---

## 7 MCP 工具

### 7.1 十个工具

| 工具 | 作用 | 数据源 |
|---|---|---|
| `geocode.search_city` | 地名 → 经纬度 / 行政区 | open-meteo geocoding |
| `poi.search_places` | 按关键词搜城市内地点（名称 / 地址 / GCJ-02 坐标 / 评分 / 照片） | 高德 Web 服务；无 Key 时本地示例 |
| `poi.get_detail` | 单地点详情（营业时间 / 评分 / 人均 / 照片） | 高德 |
| `poi.geocode` | 地址 → GCJ-02 坐标 | 高德 |
| `hotel.search` | 酒店检索，价格按档位估算并标 `price_estimated` | 高德 + 档位估算 |
| `weather.get_forecast` | 未来 1–16 天天气 + 出行建议 | open-meteo forecast |
| `route.plan_route` | **城际**里程与耗时 | OSRM 真实路网 |
| `itinerary.build_plan` | 从零排逐日行程（时间轴：到达 / 离开 / 每段通勤 + 三餐 + 酒店 + 四项预算 + 坐标） | POI + 酒店 + 天气 |
| `itinerary.revise` | 在**现有行程**上增删换点：某天某时段换室内、删指定点位、按关键词补点；凭一次性 `edit_token` 只读自己那份行程 | 现有 plan + POI |
| `expert.convene` | 四位专家并行会诊，主智能体决定是否调用 | 上述数据 + 独立模型调用 |

> `route.plan_route` 只算**城市到城市**。底层地名库是城市级的，传「西街」「洛阳桥」这类小地名会解析到外省同名点，给出上千公里的错误结果——schema 描述里已写死限制。

### 7.2 直接调用

```bash
curl -s localhost:8000/api/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s localhost:8000/api/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
       "params":{"name":"poi.search_places",
                 "arguments":{"city":"泉州","keywords":"博物馆","limit":5}}}'
```

结果同时给 `content`（模型读的 JSON 文本）和 `structuredContent`（前端画卡片用），符合 MCP 规范。

### 7.3 挂到外部客户端

`mcp/server_stdio.py` 是标准 MCP 实现（`initialize` / `tools/list` / `tools/call` / `ping`）。把它按文件头说明写进 `claude_desktop_config.json` 或 `~/.pi/agent/mcp.json` 即可。Pi 必须设 `"exposure": "direct"`，见 §2.4。

---

## 8 验收与质量

### 8.1 跑法

```bash
# 终端 A
python server.py

# 终端 B（对真实运行的服务发断言，不是 mock）
python tests/acceptance.py
```

### 8.2 两层断言

| 层 | 通道 | 特点 |
|---|---|---|
| 工具层 | `/api/mcp` | 结果确定，不受模型波动影响。天气、路线、POI、酒店、行程、预算四拆、坐标存在性都在这层 |
| 智能体层 | `/api/chat` / `/api/chat/stream` | 需要 Pi + 模型凭据。没就绪时标 **SKIP** 而不是 FAIL——那是部署环境问题，不是代码缺陷 |

另有降级模式专项断言（AC-29 / AC-30）、流式事件、设置脱敏、记忆读写与用户隔离、打断、鉴权与会话隔离、MCP 协议、XSS、目录穿越等。

### 8.3 最近一次运行

2026-11-08，Windows / Python 3.13 / 阿里云百炼 `deepseek-v4.1-flash` / 高德 Key 已配：

```
通过 67 项，失败 0 项，跳过 1 项
全部通过 ✅
```

工具层 68 项全过，不受模型波动影响。新增的时间轴断言覆盖三件事：

| 断言 | 防的是什么 |
|---|---|
| AC-40 | 每站都有到达 / 离开时刻，且相邻两站不撞时间 |
| AC-41 | 点位之间真的算了通勤分钟数与公里数，不是直接排上去 |
| AC-42 | 到达时间落在该点位的营业时段内（防「19:30 去博物馆」） |

智能体层的三条（AC-26/27/28）依赖模型当轮的决策，偶发波动时会是 FAIL 而不是代码缺陷——重跑即可。

唯一跳过的是 AC-11「雨天优先室内」——那几天的预报里没有降水概率 ≥60% 的日子，属于环境自然跳过，不是功能缺失。

### 8.4 性能实测

| 场景 | 耗时 |
|---|---|
| Pi 单工具轮（天气） | 9–10 秒 |
| Pi 多步编排（天气 + POI + 酒店 + 行程） | 20–25 秒 |
| 专家会诊（四位并行） | 约 21 秒 |
| 「完整攻略」端到端（会诊 + 排程 + 多轮模型） | 60–110 秒 |
| 降级模式 | 1.8–3.2 秒 |
| 会话标题概括（后台） | 约 2 秒 |
| SSE 首字节 | Pi 首个事件到达即推 |

慢的根源是每调一次工具就要再问一次模型。`SYSTEM.md` 里已约束「排行程只调一次 itinerary，不许先搜摸底」，模型偶尔仍会多做一步。想更快只能换更快的模型。

### 8.5 安全

| 项 | 做法 |
|---|---|
| API Key | `.env` 在 `.gitignore`；`~/.pi/agent/models.json` 用 `$ENV` 插值；设置页只回显 `7fce****4954` |
| 密码 | 加盐哈希，不存明文；数据库文件不入库 |
| XSS | Markdown 渲染先转义再拼标签，AC-17 断言 |
| 目录穿越 | 静态文件路径规范化后校验，AC-18 断言 |
| 会话隔离 | 所有查询带 `user_id`，越权返回 403 |
| 上传 | 8MB 上限、扩展名白名单、docx/pdf 只解析不执行 |

---

## 9 ChinaTravel benchmark 评测尝试

> 本节记录从「可行性摸底」到「实际接入并跑 18 条」的完整来龙去脉。评测环境在仓库外的 `旅行智能体/_bench/ChinaTravel`，实验代码在 `feature/chinatravel` 分支，都不属于主产品的交付代码。

### 9.1 它是什么

[ChinaTravel](https://github.com/LAMDA-NeSy/ChinaTravel)（ICLR'26）是**封闭沙盒的结构化约束求解** benchmark，不是行程推荐评测：

- 10 个城市的静态数据库（3413 景点 / 4655 餐厅 / 3866 住宿 / 5345 趟列车 / 720 航班）
- Query 带可执行 DSL 硬约束（预算、人数、天数、房型、餐饮类型、交通方式…）
- Agent 必须输出精确到 `TrainID`、地铁换乘、时间不重叠、每项费用的 JSON plan
- 评测指标：Schema / Commonsense / Hard-constraint / FPR / Preference
- 数据集：`LAMDA-NeSy/ChinaTravel`（query）、`LAMDA-NeSy/ChinaTravel-Sandbox`（环境）

### 9.2 实测环境与踩坑

本机**已完整跑通一条并出分**。环境：Python 3.12.8 + uv venv。

| 坑 | 解法 |
|---|---|
| HF 主站不通（`000`） | `HF_ENDPOINT=https://hf-mirror.com`，sandbox zip 和 query 都从镜像拿 |
| `numpy==1.26.4` 与自动装的 `pyarrow 26`（要求 numpy≥2）冲突 | `uv pip install pyarrow==17.0.0` |
| 镜像上 `easy.csv` 的 `hard_logic_py` 是字符串，代码要求 list | `ast.literal_eval` 转 list，写成本地 `smoke` split（自定义 split 名走本地加载） |
| 模型接入 | 现有百炼 Key + OpenAI 兼容端点可用，`Act` agent 跑完 21 步工具调用 |
| `--agent Act` 最后 `plan()` 返回空 | 42K 字符 oneshot prompt + 推理模型长上下文；单独测 `json_mode` 正常。换 `RuleNeSy` 跑通 |

### 9.3 基准自带 baseline（1 条 smoke，仅验证评测链路）

```
python run_exp.py  --splits smoke --agent RuleNeSy --llm rule --lang zh     # EXIT=0
python eval_exp.py --splits smoke --method RuleNeSy_rule --lang zh          # EXIT=0

Schema Pass Rate:      100.0
Commonsense micro:     96.3
Logical micro / macro: 100.0 / 100.0
All pass ratio:        0.0        # 仅 1 条样本，不作成绩看
```

### 9.4 为什么智行直接接进去会 0 分

评测器要求 plan 里的**实体名精确匹配它的 sandbox**（"Query, plan, and DSL entity names must match the installed sandbox exactly"）。我们的高德 POI 叫「泉州大开元寺」，它库里可能叫「开元寺」；我们酒店价是按档位估的，它要具体房价；我们压根不查 `TrainID` 和地铁换乘。硬约束 grounding 这一关会全挂。

### 9.5 后来真的接进去了（`feature/chinatravel` 分支）

在实验分支上复用了 `pi_bridge.PiSession`（桥接层一行没改），工具层换成基准自带的
`agent_env.mcp_stdio`（21 个沙盒工具），输出改成严格 plan JSON，
再加一层 `normalize.py` 确定性补齐 `tickets` / `cars` 等记账字段。

在 `easy 12 + medium 3 + human 3` 的混合 18 条上实测：

| 指标 | 结果 |
|---|---|
| DR（交付合法 JSON） | 50.0% |
| EPR.micro / LPR.micro | 90.9% / 96.3% |
| **FPR（Final Pass Rate）** | **16.7%**（easy 子集 25.0%） |
| 单条成本 | ¥0.032（闲时）～ ¥0.064（忙时） |
| 单条耗时 | 约 118 秒 |

瓶颈是 **DR**：复杂题（多天、多约束）上模型有一半吐不出合法 JSON；
但只要交付成功，约束满足率超过 90%。和论文 Table 3 对照，easy 子集明显超过官方纯神经基线
（0～5.33），约为 NeSy 冠军（52.6～60.6）的一半。样本量与评测脚本都不同，**不是官方排名**。

完整跑法、token 明细、成本外推与论文基线对照见
[实验分支的 benchmark/README.md](https://github.com/zayuchips/zhixing-travel-agent/blob/feature/chinatravel/benchmark/README.md)。

> 主产品**没有合并**这套实验代码：它依赖另一个仓库、另一个 Python 版本和静态沙盒，
> 塞进来会破坏「零依赖、一条命令启动」。两边都需要的通用修复（`--system-prompt`、
> 抑制重复工具调用）已单独回合到 main。

---

## 10 开发指南

### 10.1 加一个新工具

在 `mcp/tools/` 新建文件，用装饰器注册，然后在 `mcp/tools/__init__.py` 的 import 列表里加上：

```python
# mcp/tools/foo.py
from ..registry import register

_SCHEMA = {
    "type": "object",
    "properties": {"city": {"type": "string", "description": "城市名"}},
    "required": ["city"],
}

@register("foo.bar", "一句话说清这个工具干什么、什么时候用", _SCHEMA)
def bar(city):
    # 返回 dict：会自动包装成 content + structuredContent
    return {"city": city, "items": []}
```

`@register` 的描述是**模型选工具的唯一依据**，要写清适用范围和反例（参考 `route.plan_route` 里那段"只算城际"的说明）。想让前端出卡片，还要在 `pi_bridge._CARD` 里加映射、在 `app.js` 的 `renderCards` 里加渲染分支。

改完跑 `python tests/acceptance.py`，工具数量断言（AC-13 / FR-19）会提醒你更新数字。

### 10.2 改提示词

`SYSTEM.md` 是 Pi 的系统提示（`pi_bridge._args()` 用 `--system-prompt` 显式传入），改完**重启服务**才生效（Pi 子进程启动时读）。硬性规则集中在前 20 行，写约束时尽量给反例而不是抽象要求——实测「不要叙述执行过程」配上「我先查了天气」这种具体例句，模型才真的不写。

> 曾踩过的坑：Pi 自动加载的是 `AGENTS.md` / `CLAUDE.md`。只把文件命名为 `SYSTEM.md` 放在项目根，Pi 根本不会读；之前反复调整约束却效果不稳，根因就在这里。

### 10.3 代码风格

- Python 标准库，不引第三方包
- 中文注释，只解释「为什么这么做」，不复述代码在做什么
- 前端原生 JS（ES5 风格 `var` / `function`），不引入框架
- 提交信息用 `feat: / fix: / style: / test: / docs:` 前缀，中文

### 10.4 调试线索

| 现象 | 先看哪 |
|---|---|
| 对话变降级 | 服务启动日志、模型 Key 是否过期、120 秒冷却是否还没过 |
| 卡片没出来 | 抓 Pi 原始事件流，看 `tool_execution_end.result.structuredContent`（Pi 会嵌套两层） |
| 地图空白 | 是不是旧会话（配 AMAP_KEY 之前生成的点位没有坐标）；瓦片 CDN 是否可达 |
| SSE 不结束 | 响应头有没有 `Connection: close` |
| 高德限流 | `CUQPS_HAS_EXCEEDED_THE_LIMIT`，`poi.py` 有 0.8 秒重试 |

---

## 11 演示脚本（答辩用）

3 分钟，按顺序走，每步都能对应一个设计点：

| 时间 | 操作 | 讲什么 |
|---|---|---|
| 0:00 | 打开页面，`demo` / `demo1234` | 零依赖启动；右上角切暖色主题 |
| 0:20 | 说「长沙未来三天天气」 | 点开思考过程：真实工具调用、参数、耗时；天气来自 open-meteo |
| 0:50 | 说「帮我排泉州 2 天行程，预算 1200，想看古建筑」 | 不是本地 9 城，高德实时 POI；等约 20 秒 |
| 1:20 | 点文件卡片打开 HTML 攻略 | 8 个区块；点位地图、编号 marker、按天连线；天气/酒店/预算全在文件里 |
| 1:50 | 说「做一份能直接照着走的完整攻略」 | 四位专家会诊，但界面上不列专家意见——主智能体消化成一段话 |
| 2:20 | 生成中连按两下 ESC | 打断；已输出内容保留 |
| 2:35 | 齿轮 → 长期记忆；说「我常住广州」再开新对话问「周边游」 | 跨会话记忆；Key 脱敏 |
| 2:50 | 断网或删掉模型 Key 再问一句 | 降级模式仍出完整攻略，且明确标注不是智能体 |

**兜底**：现场网络抖动时，关掉 Node/pi 或让模型 Key 失效，系统自动走降级，1–3 秒出结果，不会开天窗。

---

## 12 目录结构

```
zhixing-travel-agent/
├─ server.py                 唯一入口：HTTP 服务 / 路由 / SSE / MCP 网关
├─ config.py                 配置，全部可用环境变量或 .env 覆盖
├─ SYSTEM.md                 Pi 系统提示（领域角色 + 诚实约束）
├─ db.py                     SQLite：users/sessions/messages/tokens/memories
├─ llm/__init__.py           早期规则理解层的模型封装（历史保留）
├─ agent/
│  ├─ pi_bridge.py           Pi 子进程 / 会话池 / JSONL 收发 / abort
│  ├─ orchestrator.py        事件流 → steps / cards / files
│  ├─ fallback.py            降级链路（规则理解 + 真实工具）
│  ├─ nlu.py                 规则意图分类 + 槽位抽取
│  ├─ memory.py              长期记忆抽取与注入
│  ├─ checker.py             行程复核（干净上下文）
│  ├─ titler.py              会话标题模型概括
│  ├─ attachments.py         图片描述 / pdf / docx / 文本提取
│  └─ guide.py               攻略 HTML + docx 渲染（8 区块 / Leaflet 地图）
├─ mcp/
│  ├─ protocol.py            JSON-RPC 2.0 / MCP 消息
│  ├─ registry.py            工具注册表（校验 / 异常兜底 / 调用轨迹）
│  ├─ server_stdio.py        独立 MCP Server，可挂 Claude Desktop / Pi
│  ├─ net.py                 标准库 HTTP 客户端（超时 + 重试）
│  └─ tools/
│     ├─ geo.py              地名解析（含同名村庄纠错）
│     ├─ poi.py              高德 POI 搜索 / 详情 / 地理编码 + 限流重试
│     ├─ hotel.py            酒店检索（价格标注估算）
│     ├─ weather.py          天气（WMO 编码 → 中文）
│     ├─ route.py            城际路线（OSRM 真实路网）
│     ├─ schedule.py         排程纯计算（间距 / 通勤估算 / 营业时间 / 闭馆日）
│     ├─ itinerary.py        排程（时间轴推进 / 雨天换室内 / 同景区去重 / 四项预算）
│     └─ experts.py          四位专家并行会诊
├─ data/
│  ├─ cities.json            9 城 × 8 点位（无 Key 时的降级数据集）
│  ├─ zhixing.db             运行时生成（不入库）
│  ├─ pi-sessions/           Pi 会话记录（运行时，不入库）
│  └─ uploads/               用户上传（运行时，不入库）
├─ static/
│  ├─ index.html / style.css / app.js
│  └─ guides/                生成的攻略 HTML / docx（运行时，不入库）
├─ docs/
│  ├─ 需求规格说明书.md       按国标 SRS 结构写的需求文档
│  ├─ 团队展示与选题报告.md
│  ├─ 博客随笔.md
│  └─ screenshots/           4 张界面截图
├─ tests/acceptance.py       68 项验收断言
├─ render.yaml               Render Blueprint（简易方案，走降级模式）
├─ Dockerfile                Node 22 + pi + Python 单镜像
├─ docker-compose.yml        应用 + cloudflared 双服务、数据卷
├─ docker/entrypoint.sh      启动时按容器路径生成 Pi 配置
├─ .env.example              部署用环境变量模板（无真实 Key）
├─ .dockerignore             Key 与运行时数据不进镜像
├─ requirements.txt          空依赖（附说明）
├─ docs/部署指南.md           Cloudflare Tunnel 上线全流程
└─ .env                      本地凭据（不入库）
```

---

## 13 已知局限

1. **规则理解层的能力边界**：降级模式靠关键词与正则，很绕的说法会漏抽槽位。例如「我想找个地方躺几天」抽不出目的地，会反问而不是瞎猜。
2. **高德不提供门票与房价**：门票取 `biz_ext.cost`（人均消费，多数景点为空，餐饮类已排除），酒店价按档位估算。两者都在界面与接口里标注了口径。
3. **无 `AMAP_KEY` 时只有 9 城示例数据**：其余城市会先尝试检索，搜不到才退回通用框架并明确标注。有 Key 后覆盖全国，但未做分页与配额管理。
4. **市内通勤先试真实路网，拿不到才估算**：步行 / 自驾 / 打车会向 OSRM 查这段的真实路网里程与驾车耗时（带内存 + 磁盘缓存，一次重算最多新增 8 次请求，超了这一段就退估算）；公交 / 地铁没有路段数据，仍按「直线距离 × 路网系数 ÷ 平均速度 + 候车开销」算。**标记在每段胶囊上**：`估` = 按平均速度估的，没标的 = 真实路网。够判断「这段值不值得跑」，但仍不是导航。
5. **营业时间多数拿不到**：高德 `biz_ext.open_time` 对景点普遍为空。有值才校验（含「09:00-12:00,13:30-17:00」这种午休两段的写法），没值就显示「营业时间未取到」，并靠类型兜底（寺庙、博物馆不当夜间点位），不猜。
6. **周一闭馆只提示不硬判**：`open_time` 里明写「周一闭馆」的会跳过；没写的只在 `tips` 里提醒——硬判会误杀照常开放的地方。
7. **步行耗时按路程推算**：公开的 OSRM 演示服只认驾车路径，所以步行拿的是它的真实里程，再按 4.8 km/h 折算时间（标 `估`）；城际路线仍用 `route.plan_route` 的驾车真实耗时。
8. 天气最多 16 天，更远的日期显示「暂无预报」，不拿气候平均值猜测。
9. **多步编排偏慢**：每调一次工具就要再问一次模型，「完整攻略」可能等 60–110 秒。换更快的模型是唯一有效解。
10. **攻略里的地图需要联网**：Leaflet 和高德瓦片从 CDN / 瓦片服务加载。断网时文件照常可读，只是地图区显示一行提示。
11. **docx 是简版**：Word 里嵌不了交互地图，只有标题、段落和表格；要完整版式看 HTML。
12. 单实例 SQLite、无速率限制、无找回密码——定位是课程原型，不是生产系统。
13. `render.yaml` 未安装 Node 和 pi，免费层部署会走降级模式；完整上线请用 Docker + Cloudflare Tunnel，见 §3.3 和 [部署指南](docs/部署指南.md)。

---

## 14 常见问题

**Q：没模型 Key 能跑吗？**
能。自动走降级模式，规则理解 + 真实工具调用，1–3 秒出完整攻略文件，回复末尾会明确标注不是智能体。

**Q：配好 Key 后马上试，怎么还是降级？**
模型报 401/403 后有 120 秒冷却。等两分钟或重启服务。

**Q：地图空白 / 卡片里没有地图？**
旧会话是在配 `AMAP_KEY` 之前生成的，点位没有经纬度。新开一个对话排行程即可。攻略 HTML 里的地图同样依赖 POI 有坐标。

**Q：为什么排出来的景点是小吃街、学生街？**
早期版本 `INTEREST_KEYWORDS` 缺「古建筑」这类词条，会退回搜「景点」，高德把夜市也归进风景名胜类。现在补了 21 个词条并有 `MEAL_SPOT_HINTS` 过滤；如果兴趣是「美食」，夜市会保留（那本来就是目标）。

**Q：为什么 19:30 排了寺庙？**
早期三时段槽位不分类型。现在夜间槽会跳过寺庙 / 博物馆这类晚上关门的地方，全是关门点时才兜底排上。

**Q：Pi 报 "MCP tools are only reachable from the codemode"？**
`~/.pi/agent/mcp.json` 里 `exposure` 要设成 `"direct"`。

**Q：工具名怎么变成 `mcp__zhixing__weather_get_forecast` 了？**
Pi 会规范化工具名（点号不合法，转成下划线）。`pi_bridge.py` 有映射表还原成原名显示。

**Q：`structuredContent` 在事件流的哪一层？**
`result.structuredContent.structuredContent`，**嵌套两层**。`pi_bridge.payload()` 写了三重兜底，别只取一层。

**Q：能挂到 Claude Desktop 吗？**
能，`mcp/server_stdio.py` 是标准 MCP。按文件头说明写进 `claude_desktop_config.json`。

---

## 15 版本记录

| 日期 | 阶段 | 主要内容 |
|---|---|---|
| 2026-11-07 上午 | 拉取与对比 | 拉取两个仓库，逐行核对功能差距，产出对比分析文档 |
| 2026-11-07 下午 | 数据层 S1 | 新增 `poi.py` / `hotel.py`，接入高德；修餐饮重复计费、兴趣打分两档、雨天室内标记丢失 |
| 2026-11-07 晚 | 引擎 B 方案 | 全量换 Pi（`--mode rpc` + MCP），删掉 `if/elif`；加降级链路、SSE 进度、双击 ESC、长期记忆、设置页、多智能体 |
| 2026-11-08 凌晨 | 界面第一轮 | 明暗主题、卡片式输入区、会话管理、Markdown 渲染、高德瓦片地图、专家会诊 |
| 2026-11-08 上午 | 交付物 | 攻略文件编入全部明细、会话只留文件卡片、会话标题模型概括、夜间槽过滤 |
| 2026-11-08 上午 | 美食专家 | 会诊扩到四位；完成 ChinaTravel benchmark 可行性实测 |
| 2026-11-08 下午 | 提示词修复 | 发现 `SYSTEM.md` 从未被 Pi 加载（Pi 只认 `AGENTS.md`），改为 `--system-prompt <path>` 显式传入；修复后回复不再叙述执行过程，62 项验收仍全过。同期开出 `feature/chinatravel` 实验分支 |
| 2026-11-08 晚 | 可执行性 S1 | 新增 `mcp/tools/schedule.py`：景点间距、市内通勤估算、营业时间解析与校验。排程从三个固定时间槽（09:00/14:30/19:30）改成沿时间轴推进，停留时长按类型给；同景区 POI 按「坐标 250 米 + 名字公共片段」合并；餐厅夜市不再占景点名额，商业卖场（「XX 博物馆(店)」）剔出景点池；验收加 AC-40/41/42 |
| 2026-12-06 | **v2.9.0** | P2：大交通升级成 booking 实体（状态 / 旅客 / 附件 / 可增删的中转段逐段显示 / 拖到别的天，约束跟着移动 / 地图上看车站到首站）；市内通勤接入 OSRM 真实路网里程（步行/自驾/打车），带缓存与每次重算的请求上限，公交地铁仍估算并在胶囊上标「估」；验收 102 |
| 2026-12-06 | **v2.8.0** | 交通改成三层继承（整趟默认 → 当天覆盖 → 单段覆盖）：整趟与每天各一条五格分段控件，标出当前来源（整趟 / 本天）；通勤段从「hover 才出现一个改字」改成常态可见的「线—胶囊—线」控件，继承态虚描边、已指定态实底加圆点；新增酒店往返段（住处 → 首站 / 末站 → 住处，可单独设方式）；交通表单撤掉「市内交通」页，避免同一设置散在三处；验收 100 |
| 2026-12-06 | **v2.7.1** | 历史行程加管理菜单：置顶 / 重命名 / 分享 / 删除（二次确认）；整趟行程卡片改成「首点 去 末点」；大交通改成 TREK 式卡片（去程在首、返程在尾，点开编辑）；市内交通新增**地铁 / 打车**，每段通勤可单独指定（「改」按钮）；设置页支持飞猪 Key |
| 2026-12-06 | **v2.7.0** | 端到端联调（成都 5 天 4 晚）修一批排程问题：三餐按人均上限与口味挑、点名地点强制入围、地铁站/停车场/购物中心不进景点、同景区 120 米子点合并、候选池按类型配比、一天同类景点只放一个、预算紧时住宿自动降档；`itinerary.revise` 支持换某一餐且不再把餐厅当景点；回复长度 ≤500 字（原来会被截断） |
| 2026-12-06 | **v2.6.x** | 整趟行程开关（右下角圆钮 + 总里程汇总卡，按天列出起止与公里）、面板/卡片避让对话框；取消「收起整趟」按钮，再点圆钮收起 |
| 2026-12-06 | **v2.5.0** | 显示所有预订路线（左栏工具栏最右）：把大交通画成地图虚线，车站名按「高铁→站 / 飞机→机场」地理编码并缓存；点天头「只看这天」并浮出「仅显示 Dx ×」，点 × 回整趟视野 |
| 2026-12-06 | **v2.4.0** | 接入飞猪实时房价（`hotel.quote`，走 FlyAI 官方 CLI，带日期与下单链接），住宿表单加「飞猪实时价」；右栏候选池回到「景点 + 美食」各 50 条，地图分类条改为并入视野结果而非替换 |
| 2026-12-06 | **v2.3.0** | 行内去掉圆形详情按钮、天头去掉「N 个点」、上下箭头改竖排、滚动条改细；下拉菜单再点同一个按钮会收起；市内交通可逐段指定；验收 99 |
| 2026-12-06 | **v2.2.0** | 点位 / 餐厅 / 备注统一成一套行组件（共用 `seq` 顺序），餐厅补 poi_id/图片/评分，点行开详情，备注变成可排序的行，拖拽按落点插入 |
| 2026-12-05 | **v2.1.0** | 左栏行按 TREK 1:1 重做（抓手、圆头像、分类图标、时间药丸、悬停展开箭头/圆钮/⋯），撤掉「本次改动」提示条与行内角标 |
| 2026-12-05 | **v2.0.0** | 左栏按 TREK 重做：每天一张卡，卡头没变但第二行放住宿/去程/返程/市内交通药丸（空的位留「＋」），地点行改成「缩略图 + 名称 + 时间区间 · 类型 · 地址」，点与点之间插交通段，餐行点一下可换餐厅；地图标记改成「照片圆点 + 类型图标 + 数字角标」，住宿方块、餐刀叉、探索点分类色，点标记直接开详情；分类筛选改成按视野铺 50 个点 + 聚合气泡 + 搜索此区域；`poi.search_places` 支持 limit 50 与 near_lng/near_lat/radius_m |  
| 2026-12-05 | **v1.9.0** | 住宿与交通改成 TREK 式预订表单（住宿：名称/地址选点/入住退房/房价/房型/确认号/链接/备注；交通：方式·班次·座位·两地·时刻·票价·确认号·链接·备注）；市内交通并入表单第三页，移除左栏底部三个按钮；地图顶部加 10 个分类图标筛选条；标记悬停出跟随光标的地点卡；D1/D2 图例改为固定在窗口正中 |
| 2026-12-05 | **v1.8.0** | 撤掉地点详情里的「AI 参考」与「接口不提供点评」说明（高德确实不给点评正文，与其解释不如不说）；新增住宿自定义（名称/每晚价格/搜附近酒店换位置，进预算并决定出发点）与大交通自定义（去程/返程的方式、班次、站点、时刻）；重算支持「到站 +30 分钟起排」与「返程前 1 小时收队」，赶不上的点位列为 skipped；天头改两行避免挤压；验收 96 → 98 |
| 2026-12-05 | **v1.7.0** | 隐藏地图缩放按钮；胶囊固定在窗口正中，不再随面板开合移动；地点详情改成图集 + 灯箱，补评分/人均/菜系、营业与电话、「食客常点」菜名标签、口碑数字与真实评价外链，以及可选「AI 参考」（只喂高德字段、显式标注为生成内容）；`_normalize` 补 keytag / tags / open_week / reviews |
| 2026-12-05 | **v1.6.0** | 工作区改成 TREK 那套「地图铺满 + 面板浮层」，收起时地图零位移（不再 resize / 重新 fit）；收起按钮换成 PanelTab 形态；新增多选批量加入与移出、天数增删、日序拖拽重排、每日备注；拖拽从 HTML5 DnD 换成 pointer 事件（更可靠、可自动化验证），拖到列表边缘自动滚动；加删天后住宿按晚数重算；变更条与提示列出「没排上的点位」；验收 91 → 95 |
| 2026-12-04 | **v1.5.0** | Pi 0.74 移除 MCP，改走自研工具循环 `agent/local_agent.py`（`AGENT_ENGINE=local` 默认）；保留 Pi 作为可选备选；兼容 Pi 新版 `--session` 参数；面板收起改成宽度过渡 + 逐帧 `invalidateSize`；左右栏可收起留边缘标签；每天可折叠、点天头聚焦；右栏行菜单与地点详情；顶栏撤销 + Ctrl+Z；`Esc` 关浮层；步行/公交/自驾切换重算；角标压缩、浮层与卡片补动效 |
| 2026-12-04 | **v1.4.0** | 面板收起改成宽度过渡 + 逐帧 `invalidateSize`，中间地图不再「先塌再跳」；左右栏都能收起并留边缘标签；每天可折叠、点天头聚焦地图；右栏每行加 `⋯` 菜单与地点详情（含照片/营业/电话）、右键同菜单；顶栏撤销 + Ctrl+Z；`Esc` 关菜单/浮层/对话；底部可切换步行/公交/自驾并重算；角标压成 `→09:29`；浮层、卡片、marker、提示补动效并支持 reduced-motion |
| 2026-12-04 | **v1.3.0** | 双方案对比支持「点击采用」：点省钱版/省时版任意一列，写回当前行程、主视图切换、「本次改动」标出差异，可撤销。版本 1.3.0 |
| 2026-12-03 | **工作台改版 v1.2.0** | 主界面换成 TREK 式三面板（左行程 / 中地图 / 右地点），两条分隔条可拖动、窄屏切标签页；对话收进底部胶囊，回复流式显示；新增 `itinerary.revise` 让 agent 能在现有行程上增删换点（一次性 `edit_token` 限定权限），改动逐项高亮并可撤销；右栏对齐 TREK 地点面板（添加 / 搜索 / 四个筛选 / 地点·美食页签 / 拖入某天）；首次生成不再误报「新增 N 处」 |
| 2026-12-02 | **Alpha 冲刺 v1.1.0** | F1 行程持久化（`trips` 表 + 五个数据函数）、`recalc.recompute()` 重算引擎、`/api/trips` 五个接口与 PATCH 变更摘要；F2 行程工作台（拖拽 / 跨天 / 兜底菜单 / 撤销 / 就地加点 / 地图联动）；F3 `sources` 来源与时刻徽标（行程卡 + 攻略页共用）；F4 专家会诊实录卡；F5 双方案对比；F6 `agent/health.py` 七条规则体检；F7 RFC 5545 日历导出；F8 一程一链只读分享。验收加 22 条（AC-70 ~ AC-90） |

后续里程碑：预算收缩 → 三餐按景点周边检索 → Memory 接入排程 → 多人协同编辑。

当前验收：**102 项通过 / 0 失败 / 0 跳过**。

---

## 16 声明

本项目代码由本组独立实现，未复制同学仓库；参照项目仅用于功能对比，未取用其代码。使用的公开接口为 open-meteo、OSRM（免密钥公共服务）与高德开放平台（需自行申请 Key）。`data/cities.json` 的示例点位为小组自行整理的公开景点信息。

智能体引擎使用开源的 [Pi](https://github.com/earendil-works/pi)（MIT）；前端 Leaflet / html2canvas / jsPDF 通过 CDN 引入，各有失败降级。ChinaTravel benchmark（ICLR'26）仅用于可行性验证，代码与数据归原作者，未合入本项目。
