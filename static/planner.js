/* 智行 · 行程工作台
 *
 * 单一事实源是 S.plan：左栏、地图、右栏都从它渲染，改动先落内存再自动 PATCH。
 * 对话不直接操作 DOM，只把服务端返回的 trip 交给 applyTrip()，避免两套状态打架。
 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var DAY_COLORS = ["#c9762b", "#2e6e8e", "#6b7f3a", "#8a5a9e"];
  var CAT_COLORS = ["#c9762b", "#2e6e8e", "#6b7f3a", "#8a5a9e", "#a85a1d", "#93754f"];

  var S = {
    user: null, tripId: null, plan: null, sessionId: null,
    pool: [], poolSource: "", poolLoading: false, poolCity: "",
    sel: null, tab: "places", show: "all", cat: "all", minRate: 0, sort: "rating", q: "",
    change: null, hist: [], saveTimer: null, saving: false, pendingSave: false, savePromise: null, lastSaved: "",
    map: null, layer: null, markers: {}, legend: null,
    busy: false, booted: false, drag: null, mobile: "days",
    wLeft: 344, wRight: 320, lc: false, rc: false, collapsedDays: {},
    multi: { on: false, side: null, pick: {} }, press: null, justDragged: false,
    cats: {}, explore: {}, exploreMoved: false, exploreLoading: false,
    addDay: 1
  };

  /* ---------------- 基础工具 ---------------- */
  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || "GET", headers: {}, credentials: "same-origin" };
    if (opts.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (res) {
      return res.text().then(function (txt) {
        var data;
        try { data = txt ? JSON.parse(txt) : {}; } catch (e) { data = { _raw: txt }; }
        if (!res.ok) { throw new Error((data && data.error) || ("HTTP " + res.status)); }
        return data;
      });
    });
  }

  function hmNow() {
    var d = new Date();
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }

  function md(date) {
    return String(date || "").slice(5);
  }

  function minutes(t) {
    var m = /^(\d{1,2}):(\d{2})/.exec(t || "");
    return m ? (+m[1]) * 60 + (+m[2]) : 0;
  }

  function toast(msg) {
    $$(".toast").forEach(function (t) { t.remove(); });
    var el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add("out"); }, 2600);
    setTimeout(function () { el.remove(); }, 3200);
  }

  function setStatus(text) { $("pill-status").textContent = text || ""; }
  function setSaveState(text) { $("save-state").textContent = text || ""; }

  /* ---------------- 登录 ---------------- */
  function initAuth() {
    var mode = "login";
    $$(".atab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        $$(".atab").forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        mode = btn.dataset.tab;
        $("auth-submit").textContent = mode === "login" ? "登录" : "注册";
        $("auth-msg").innerHTML = mode === "login"
          ? '体验账号 <b>demo / demo1234</b>'
          : '注册后会自动登录';
      });
    });

    $("auth-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var u = $("username").value.trim();
      var p = $("password").value;
      if (!u || !p) { $("auth-msg").textContent = "用户名和密码都要填"; return; }
      $("auth-submit").disabled = true;
      var start = mode === "register"
        ? api("/api/register", { method: "POST", body: { username: u, password: p } })
        : Promise.resolve();
      start.then(function () {
        return api("/api/login", { method: "POST", body: { username: u, password: p } });
      }).then(function (r) {
        S.user = r.user;
        enterApp();
      }).catch(function (err) {
        $("auth-msg").textContent = err.message;
      }).then(function () { $("auth-submit").disabled = false; });
    });
  }

  function enterApp() {
    $("auth").classList.add("hidden");
    $("app").classList.remove("hidden");
    if (S.booted) { return; }
    S.booted = true;
    initTheme();
    initSplitter();
    initMap();
    bindUI();
    syncMobile();
    loadTrips().then(function (list) {
      if (list.length) { loadTrip(list[0].id); }
      else { renderAll(); }
    });
    setTimeout(function () { $("pill-input").focus(); }, 300);
  }

  function syncMobile() {
    var stage = $("stage");
    var narrow = window.innerWidth <= 900;
    if (narrow && !/m-(days|map|places)/.test(stage.className)) {
      stage.classList.add("m-" + S.mobile);
    }
    // 手机上对话把标签栏挡住了，切到窄屏先收起，用户点「智」还能再开
    if (narrow && !$("thread").hidden) { showThread(false); }
    if (!narrow) {
      stage.classList.remove("m-days", "m-map", "m-places");
    }
    if (S.map) { setTimeout(function () { S.map.invalidateSize(); }, 100); }
    if (typeof placeDock === "function") { placeDock(); }
  }

  /* ---------------- 主题 ---------------- */
  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem("zx-theme"); } catch (e) { saved = null; }
    if (!saved) { saved = "light"; }
    document.documentElement.setAttribute("data-theme", saved);
    $("theme-toggle").addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("zx-theme", next); } catch (e) { /* 隐私模式 */ }
    });
  }

  /* ---------------- 行程读取 ---------------- */
  function loadTrips() {
    return api("/api/trips").then(function (r) { return r.trips || []; })
      .catch(function () { return []; });
  }

  function loadTrip(id) {
    return api("/api/trips/" + id).then(function (t) {
      S.tripId = t.id;
      S.plan = t.plan || {};
      S.plan.__tripId = t.id;
      S.sessionId = t.session_id || null;
      S.sel = null; S.change = null; S.hist = []; S.dayScope = null;
      S.multi = { on: false, side: null, pick: {} };
      document.body.classList.remove("multi");
      S.lastSaved = String(t.updated_at || "").slice(11, 16);
      setSaveState(S.lastSaved ? "已保存 " + S.lastSaved : "");
      S.resetScroll = true;
      renderAll(true);
      loadPool();
      closeDrawer();
    }).catch(function (e) { toast("打开行程失败：" + e.message); });
  }

  function newTrip() {
    S.tripId = null; S.plan = null; S.sessionId = null;
    S.pool = []; S.change = null; S.sel = null; S.hist = [];
    S.multi = { on: false, side: null, pick: {} };
    document.body.classList.remove("multi");
    setSaveState("");
    renderAll();
    mapClear();
    closeDrawer();
    $("pill-input").focus();
  }

  /* ---------------- 渲染 ---------------- */
  function hasPlan() { return !!(S.plan && (S.plan.days || []).length); }

  function renderAll(fit) {
    var ok = hasPlan();
    $("empty-stage").hidden = ok;
    renderTop();
    renderDays();
    renderCost();
    renderPool();
    renderBulks();
    renderCats();
    renderScope();
    syncRoutesBtn();
    renderTripCtl();
    if (ok) { mapPaint(fit); } else { mapClear(); }
  }

  function renderTop() {
    if (!hasPlan()) {
      $("trip-title").textContent = "还没有行程";
      $("trip-sub").textContent = "在下面说一句，我来排";
      $("pill-input").placeholder = "说一句：泉州 2 天，预算 1200，想看古建筑";
      $("btn-undo").disabled = true;
      return;
    }
    var p = S.plan, s = p.summary || {};
    $("trip-title").textContent = p.destination + " · " + (p.days_count || (p.days || []).length) + " 天";
    var bits = [];
    if (p.start_date) { bits.push(p.start_date + " 起"); }
    if (s.budget) { bits.push("预算 ¥" + s.budget); }
    bits.push("已排 ¥" + (s.total_cost || 0));
    $("trip-sub").textContent = bits.join(" · ");
    $("pill-input").placeholder = "说一句：把第二天下午换成室内";
    $("btn-undo").disabled = !S.hist.length;
  }

  function renderDays() {
    var body = $("days-body");
    var keepTop = body.scrollTop;
    if (!hasPlan()) {
      body.innerHTML = '<div class="list-hint">还没有行程。<br>在下面的胶囊里说一句，比如「泉州 2 天，预算 1200」。</div>';
      $("days-meta").textContent = "";
      return;
    }
    var days = S.plan.days || [];
    var total = 0;
    days.forEach(function (d) { total += (d.attractions || []).filter(function (a) { return !a.skipped; }).length; });
    $("days-meta").textContent = days.length + " 天 · " + total + " 点";

    body.innerHTML = modeBar({}, "trip") + days.map(function (day, di) {
      var rows = dayRows(day);
      var multi = S.multi.on && S.multi.side === "days";
      var seenSpot = false;

      var inner = rows.map(function (r, seq) {
        var it = r.it;
        var isMeal = r.k === "m";
        var isNote = r.k === "n";
        var cat = isNote ? { color: "#a9812f", d: ICON_NOTE }
          : isMeal ? catMeta({ category: "美食" }) : catMeta(it);
        var photo = (it.photos || [])[0];
        var thumb = photo
          ? '<span class="row-th"><img src="' + escapeHtml(photo) + '" alt="" loading="lazy"' +
            ' onerror="this.parentNode.classList.add(\'ph\');this.remove()"></span>'
          : '<span class="row-th ph" style="--c:' + cat.color + '">' +
            svgIcon(isNote ? ICON_NOTE : isMeal ? ICON_FORK : cat.d, 15) + "</span>";

        var timePill = "";
        if (isMeal) {
          timePill = '<span class="dp-pill">' + clockGlyph() + escapeHtml(it.time || "") + "</span>";
        } else if (!isNote) {
          timePill = '<span class="dp-pill">' + clockGlyph() +
            escapeHtml((it.arrival || it.time || "") + (it.departure ? "–" + it.departure : "")) + "</span>";
        }

        var pills = [];
        if (isMeal) {
          pills.push('<span class="dp-pill">' + escapeHtml(it.slot || "用餐") +
            " · 人均 ¥" + (it.cost || 0) + "</span>");
        } else if (!isNote) {
          if (it.ticket_price > 0) { pills.push('<span class="dp-pill">门票 ¥' + it.ticket_price + "</span>"); }
          var openTxt = (it.open_time || "").trim();
          if (openTxt && !/24\s*小时/.test(openTxt)) {
            pills.push('<span class="dp-pill">' + escapeHtml(openTxt) + "</span>");
          }
        }
        if (!isNote && it.rating) {
          pills.push('<span class="dp-pill ok">★ ' + it.rating + "</span>");
        }

        // 点位之间那截通勤：本身就是一个控件（线—胶囊—线），点开改这一段
        var leg = "";
        if (!isMeal && !isNote) {
          if (seenSpot && (it.transit_min || it.transit_km)) {
            var segOwn = (it.transit_manual || "").trim();
            var segMode = legMode(it, day);
            var fromDay = (day.transportation || "").trim();
            leg = '<button class="leg ' + (segOwn ? "own" : "inh") + '" data-leg="' +
              day.index + ":" + seq + '" title="' + escapeHtml(segOwn
                ? "这一段单独用「" + segMode + "」，点一下改"
                : "跟随" + (fromDay ? " D" + day.index : "整趟") + "（" + segMode + "），点一下可单独改") + '">' +
              '<span class="leg-pill">' + legGlyph(it.transit_mode || segMode) +
                '<b>' + escapeHtml(it.transit_mode || segMode) + "</b>" +
                '<span class="leg-min">' + (it.transit_min || 0) + " 分钟</span>" +
                (it.transit_km ? '<em>' + it.transit_km + " km</em>" : "") +
                (it.transit_estimated ? '<i class="leg-est" title="按平均速度估算，不是实时路线">估</i>' : "") +
                (segOwn ? '<i class="leg-dot" aria-hidden="true"></i>' : "") +
                caretGlyph() +
              "</span></button>";
          }
          seenSpot = true;
        }

        var sel = !isMeal && !isNote && S.sel && S.sel.day === day.index && S.sel.idx === r.i;
        var pickKey = "s" + day.index + ":" + r.i;
        var cls = (isNote ? "note-row" : isMeal ? "meal-row" : "spot") +
          (sel ? " sel" : "") +
          (multi && !isNote && S.multi.pick[pickKey] ? " picked" : "") +
          (multi && !isNote ? " picking" : "");

        return leg + '<article class="' + cls + '" tabindex="0" data-day="' + day.index +
          '" data-seq="' + seq + '"' + (r.k === "a" ? ' data-idx="' + r.i + '"' : "") + ">" +
          '<span class="dp-grip" aria-hidden="true" title="拖动调整顺序">' + gripGlyph() + "</span>" +
          (multi && !isNote ? '<i class="tick' + (S.multi.pick[pickKey] ? " on" : "") + '">✓</i>' : "") +
          thumb +
          '<div class="row-main">' +
            '<div class="row-line1"><span class="row-cat" style="--c:' + cat.color + '">' +
              svgIcon(isNote ? ICON_NOTE : isMeal ? ICON_FORK : cat.d, 11) + '</span>' +
              '<b class="row-name' + (isNote ? " note" : "") + '">' + escapeHtml(
                isNote ? (it.text || "空备注") : (it.name || "未定")) + "</b></div>" +
            (timePill || it.address
              ? '<div class="row-sub">' + timePill +
                (it.address && !isNote ? '<span class="row-desc">' + escapeHtml(it.address) + "</span>" : "") + "</div>"
              : "") +
            (pills.length ? '<div class="row-pills">' + pills.join("") + "</div>" : "") +
          "</div>" +
          '<div class="row-acts">' +
            '<div class="dp-reorder">' +
              '<button data-nudge="' + day.index + ":" + seq + ':-1"' + (seq === 0 ? " disabled" : "") +
                ' title="上移" aria-label="上移">' + chevGlyph(1) + "</button>" +
              '<button data-nudge="' + day.index + ":" + seq + ':1"' + (seq === rows.length - 1 ? " disabled" : "") +
                ' title="下移" aria-label="下移">' + chevGlyph(0) + "</button>" +
            "</div>" +
            '<button class="row-more" data-rowmenu="' + day.index + ":" + seq +
              '" aria-label="更多">⋯</button>' +
          "</div></article>";
      }).join("");

      var hotelTop = hlegHtml(day, "in");
      var hotelBot = hlegHtml(day, "out");
      var bk = dayBookingHtml(day, di, days.length);

      var collapsed = S.collapsedDays[day.index] ? " collapsed" : "";
      var last = di === days.length - 1;

      return '<section class="day' + collapsed + '" data-day="' + day.index + '">' +
        '<header class="day-h" data-dayhead="' + day.index + '" title="拖动可调整天数顺序">' +
        '<button class="day-chev" data-daytoggle="' + day.index + '" aria-label="折叠这天">▾</button>' +
        '<div class="dh-main">' +
          '<div class="dh-line1"><span class="dnum' + (di ? " d" + Math.min(di + 1, 4) : "") +
            '">D' + day.index + "</span>" +
            '<span class="ddate">' + escapeHtml(md(day.date)) + " " + escapeHtml(day.weekday || "") + "</span></div>" +
          '<div class="dh-line2"><span class="dw">' + escapeHtml(day.weather || "") +
            (day.tmax != null ? " " + day.tmin + "~" + day.tmax + "℃" : "") + "</span>" +
            (day.start_at ? '<i class="day-flag">' + escapeHtml(day.start_at) + " 起</i>" : "") +
            (day.leave_by ? '<i class="day-flag">' + escapeHtml(day.leave_by) + " 前离开</i>" : "") +
          "</div>" +
        "</div>" +
        '<button class="day-more" data-daymenu="' + day.index + '" aria-label="这天更多">⋯</button>' +
        "</header>" +
        dayPills(day, di, days.length) +
        '<div class="day-body">' + bk.top +
        '<div class="items" data-drop="' + day.index + '">' +
        hotelTop + inner + hotelBot +
        '<button class="add-inline" data-add="' + day.index + '">＋ 添加地点</button>' +
        '<button class="add-inline" data-noteadd="' + day.index + '">＋ 加一句备注</button></div>' +
        bk.bottom + "</div>" +
        (last ? '<button class="day-add" data-addday="' + day.index + '">＋ 加一天</button>' : "") +
        "</section>";
    }).join("");

    body.scrollTop = S.resetScroll ? 0 : keepTop;
    S.resetScroll = false;
    paintSelection();
  }

  /* 大交通卡片：TREK 那种「XX 至 XX + 时刻 + 车次」的整块
     去程放最上面、返程放最后一天下面；没填就只在首/尾给一个「＋ 加去程」的窄卡 */
  /* ---------------- 大交通：booking（可拖天 / 带状态 / 可多段） ----------------
     以前只有 travel.in / travel.out 两份表单值，所以卡片是死的。现在每段是
     一个 booking：状态（未订 / 已确认）、旅客、附件、中转段，还能拖到别的天。 */
  var BK_MODES = ["飞机", "高铁", "动车", "火车", "汽车", "大巴", "轮渡", "其他"];
  var BK_STATUS = { todo: "未订", confirmed: "已确认", cancelled: "已取消" };

  function bookingType(mode) {
    if (/飞机|航班/.test(mode || "")) { return "flight"; }
    if (/汽车|大巴/.test(mode || "")) { return "bus"; }
    if (/轮渡|船/.test(mode || "")) { return "ferry"; }
    return "train";
  }

  /* 老行程还没被重算过时，从 travel.in/out 现拼一份；保存时会落成 booking */
  function bookingsOf() {
    if (!S.plan) { return []; }
    if (!Array.isArray(S.plan.bookings)) {
      var days = S.plan.days || [];
      var first = days.length ? days[0].index : 1;
      var last = days.length ? days[days.length - 1].index : 1;
      var out = [];
      ["in", "out"].forEach(function (kind) {
        var l = legOf(kind);
        if (!l || !(l.code || l.depart || l.arrive)) { return; }
        out.push({
          id: kind, kind: kind, type: bookingType(l.mode), status: "todo",
          day: kind === "in" ? first : last,
          mode: l.mode || "高铁", code: l.code || "", seat: l.seat || "",
          from: l.from || "", to: l.to || "",
          depart_date: l.depart_date || "", depart: l.depart || "",
          arrive_date: l.arrive_date || "", arrive: l.arrive || "",
          price: l.price || 0, confirm: l.confirm || "", url: l.url || "",
          note: l.note || "", travelers: [], files: [], segments: []
        });
      });
      S.plan.bookings = out;
    }
    return S.plan.bookings;
  }

  function bookingOf(id) {
    return bookingsOf().filter(function (b) { return b.id === id; })[0] || null;
  }

  function bookingCard(b) {
    var isIn = b.kind === "in";
    var icon = legGlyph(b.mode === "飞机" ? "飞机" : (b.mode || "高铁"));
    var from = b.from || (isIn ? "出发地" : (S.plan.destination || "这里"));
    var to = b.to || (isIn ? (S.plan.destination || "目的地") : "出发地");
    var span = (b.depart || "") + (b.arrive ? " – " + b.arrive : "");
    var meta = [b.mode, b.code, b.seat].filter(Boolean).join(" · ");
    var segs = (b.segments || []).map(function (sg) {
      return '<span class="tl-seg">' + escapeHtml(sg.from || "?") + " " +
        escapeHtml(sg.depart || "—") + " → " + escapeHtml(sg.to || "?") + " " +
        escapeHtml(sg.arrive || "—") + (sg.code ? " · " + escapeHtml(sg.code) : "") + "</span>";
    }).join("");
    var status = b.status || "todo";
    return '<div class="trip-leg ' + (isIn ? "in" : "out") + " s-" + status +
      '" data-bk="' + escapeHtml(b.id) + '" tabindex="0" role="button"' +
      ' title="点开编辑；拖动可放到别的天">' +
      '<span class="tl-ic">' + icon + "</span>" +
      '<span class="tl-main"><b>' + escapeHtml(from + " 至 " + to) + "</b>" +
      (span ? '<span class="dp-pill time tl-time">' + clockGlyph() + escapeHtml(span) + "</span>" : "") +
      (meta ? '<small class="tl-meta">' + escapeHtml(meta) + "</small>" : "") +
      segs + "</span>" +
      '<span class="tl-status ' + status + '">' + (BK_STATUS[status] || "未订") + "</span>" +
      '<button class="tl-map" data-mapbk="' + escapeHtml(b.id) +
      '" title="在地图上看这条线路" aria-label="地图定位">' + routeGlyph() + "</button></div>";
  }

  function emptyBookingCard(kind) {
    return '<button class="trip-leg empty" data-newbk="' + kind + '">' +
      '<span class="tl-ic">' + legGlyph("高铁") + "</span>" +
      '<span class="tl-main"><b>' + (kind === "in" ? "加去程" : "加返程") + "</b>" +
      '<small>点这里填航班 / 车次</small></span><span class="tl-go">＋</span></button>';
  }

  /* 一天里的大交通卡：去程坐在自己那天最上面，其余段坐在最下面 */
  function dayBookingHtml(day, di, total) {
    var list = bookingsOf();
    var inHere = list.filter(function (b) { return b.kind === "in" && b.day === day.index; });
    var outHere = list.filter(function (b) { return b.kind !== "in" && b.day === day.index; });
    var hasIn = list.some(function (b) { return b.kind === "in"; });
    var hasOut = list.some(function (b) { return b.kind === "out"; });
    var top = inHere.map(bookingCard).join("") + (di === 0 && !hasIn ? emptyBookingCard("in") : "");
    var bottom = outHere.map(bookingCard).join("") +
      (di === total - 1 && !hasOut ? emptyBookingCard("out") : "");
    return {
      top: top ? '<div class="day-bk in">' + top + "</div>" : "",
      bottom: bottom ? '<div class="day-bk out">' + bottom + "</div>" : ""
    };
  }

  /* 每天第二行的小药丸：住宿、市内交通（去程/返程已经做成大交通卡片）
     空位上放一个「＋」，否则清空住宿之后就没有入口再加回来 */
  function dayPills(day, di, total) {
    var pills = [];
    var h = hotelOf();
    var t = travelOf();
    var first = di === 0;
    var last = di === total - 1;

    if (h.name) {
      var state = first && last ? "住这" : (first ? "入住" : (last ? "退房" : "住这"));
      pills.push('<button class="dpill stay' + (state === "退房" ? " out" : "") +
        '" data-edit="stay" title="编辑住宿">' + bedGlyph() +
        "<span>" + escapeHtml(h.name) + "</span><em>" + state + "</em></button>");
    } else if (first) {
      pills.push('<button class="dpill add" data-edit="stay">' + bedGlyph() + " 加住宿</button>");
    }

    // 交通不再是「一颗药丸点开弹层第三页」，而是一排五格，当前值高亮
    return '<div class="dh-pills">' + pills.join("") + modeBar(day) + "</div>";
  }

  /* 酒店 ↔ 行程的往返段。TREK 的 HotelRouteConnector：住在哪、走过去多久。
     没住宿坐标或者当天没有点位时，后端不给这两段，这里也就不画。 */
  function hlegHtml(day, which) {
    var hl = day.hotel_leg;
    if (!hl) { return ""; }
    var leg = which === "in" ? hl.to_first : hl.from_last;
    if (!leg) { return ""; }
    var name = hl.name || "住宿";
    var label = which === "in" ? name + " → 今天第一站" : "今天最后一站 → " + name;
    return '<button class="hleg' + (hl.manual ? " own" : "") + '" data-hleg="' +
      day.index + ":" + which + '" title="' +
      escapeHtml("往返" + name + "按「" + hl.mode + "」算，点一下可单独改") + '">' +
      bedGlyph() + '<span class="hleg-txt">' + escapeHtml(label) + "</span>" +
      '<span class="hleg-meta">' + escapeHtml(hl.mode) + " " + leg.min + " 分钟" +
      (leg.km ? " · " + leg.km + " km" : "") + "</span>" + caretGlyph() + "</button>";
  }

  /* 五格分段控件。kind=trip 改整趟默认，否则改这一天的覆盖 */
  function modeBar(day, kind) {
    var isTrip = kind === "trip";
    var cur = isTrip ? tripMode() : dayMode(day);
    var own = isTrip ? true : !!(day.transportation || "").trim();
    return '<div class="mode-bar' + (isTrip ? " trip" : "") + '"' +
      (isTrip ? ' data-tripmode="1"' : ' data-daymode="' + day.index + '"') + ">" +
      '<span class="mb-lab">' + (isTrip ? "整趟" : "市内") + "</span>" +
      '<div class="mb-seg">' + LOCAL_MODES.map(function (m) {
        return '<button data-mode="' + m + '"' + (m === cur ? ' class="on"' : "") + ">" + m + "</button>";
      }).join("") + "</div>" +
      (isTrip ? "" : '<i class="mb-src' + (own ? " own" : "") + '" title="' +
        (own ? "这一天单独设过，不跟整趟一起变" : "跟着整趟默认") + '">' +
        (own ? "本天" : "整趟") + "</i>") +
      "</div>";
  }

  function svgIcon(path, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 13) + '" height="' + (size || 13) +
      '" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"' +
      ' stroke-linejoin="round">' + path + "</svg>";
  }
  function bedGlyph() { return svgIcon(ICON_BED, 13); }
  function trainGlyph() {
    return svgIcon('<rect x="6" y="3" width="12" height="12" rx="3"/><path d="M6 10h12M9 18l-2 3M15 18l2 3M9 15h.01M15 15h.01"/>', 13);
  }
  function legGlyph(mode) {
    var p = /自驾|汽车/.test(mode || "") ? '<circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/><path d="M4 17V9l3-4h7l3 4v8"/>'
      : /步行/.test(mode || "") ? '<circle cx="13" cy="4.5" r="1.8"/><path d="M12 8l-2 5 3 3v4M10 13l-3 1M15 21l-2-5"/>'
      : '<rect x="4" y="5" width="16" height="11" rx="2.5"/><path d="M4 11h16M7 19v-2M17 19v-2"/>';
    return svgIcon(p, 12);
  }
  /* 行上的小图标：抓手、时间、上/下移、换一家、详情 */
  function gripGlyph() {
    var d = "";
    [[9, 6], [15, 6], [9, 12], [15, 12], [9, 18], [15, 18]].forEach(function (p) {
      d += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="1.4"/>';
    });
    return '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">' + d + "</svg>";
  }
  function chevGlyph(up) {
    return svgIcon(up ? '<path d="M6 14.5l6-6 6 6"/>' : '<path d="M6 9.5l6 6 6-6"/>', 13);
  }
  function clockGlyph() {
    return svgIcon('<circle cx="12" cy="12" r="8.2"/><path d="M12 7.6V12l2.8 1.8"/>', 10);
  }
  function swapGlyph() {
    return svgIcon('<path d="M4 9h12l-2.6-2.6M20 15H8l2.6 2.6"/>', 12);
  }
  function infoGlyph() {
    return svgIcon('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2M12 7.8h.01"/>', 12);
  }
  function caretGlyph() {
    return svgIcon('<path d="M6 9.5l6 6 6-6"/>', 9);
  }

  function routeGlyph() {
    return svgIcon('<circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="6" r="2.4"/><path d="M8.4 18H13a4 4 0 0 0 4-4V8.4"/>', 13);
  }
  function pencilGlyph() {
    return svgIcon('<path d="M4 20h4l10-10-4-4L4 16z"/><path d="M14.5 5.5l4 4"/>', 12);
  }
  var ICON_NOTE = '<path d="M5 4h14v12l-4 4H5z"/><path d="M15 20v-4h4"/><path d="M8 9h8M8 12.5h5"/>';

  /* 一天的行：点位 / 餐 / 备注共用同一条 seq，同一个行组件。
     只认 seq 不认时刻，用户把餐厅拖到哪儿，顺序就留在哪儿。 */
  function dayRows(day) {
    var rows = [];
    (day.attractions || []).forEach(function (a, i) { if (!a.skipped) { rows.push({ k: "a", i: i, it: a }); } });
    (day.meals || []).forEach(function (m, i) { rows.push({ k: "m", i: i, it: m }); });
    (day.notes || []).forEach(function (n, i) { rows.push({ k: "n", i: i, it: n }); });
    if (rows.some(function (r) { return r.it.seq == null; })) {
      // 老数据没有 seq：按时刻补一份，备注排最后
      rows.forEach(function (r) {
        r.at = r.k === "n" ? 1e6 : minutes(r.it.arrival || r.it.time || "");
      });
      rows.sort(function (x, y) { return x.at - y.at; });
      rows.forEach(function (r, pos) { r.it.seq = pos; });
    }
    rows.sort(function (x, y) { return (x.it.seq || 0) - (y.it.seq || 0); });
    return rows;
  }

  function resequence(day) {
    dayRows(day).forEach(function (r, i) { r.it.seq = i; });
  }

  function rowAt(dayIdx, seq) {
    var day = dayOf(dayIdx);
    return day ? (dayRows(day)[+seq] || null) : null;
  }

  /* 把高德那串「风景名胜;公园」落到我们自己的分类色上，行首才有对的小图标 */
  function catMeta(a) {
    var t = String((a && (a.category || a.slot)) || "");
    var key = /餐|美食|小吃|烧烤|火锅|夜市/.test(t) ? "restaurant"
      : /咖啡/.test(t) ? "cafe"
        : /酒吧|酒馆/.test(t) ? "bar"
          : /住宿|酒店|民宿|客栈|公寓/.test(t) ? "hotel"
            : /博物馆|展览|美术馆|科技馆|纪念馆/.test(t) ? "museum"
              : /公园|自然|湿地|森林|湖|海|山|瀑布|沙滩/.test(t) ? "nature"
                : /超市|购物|市场|商场|便利店/.test(t) ? "grocery"
                  : /娱乐|游乐|影|剧场|演出/.test(t) ? "activity"
                    : /面包|烘焙|甜品|蛋糕/.test(t) ? "bakery"
                      : "sights";
    for (var i = 0; i < CATS.length; i++) {
      if (CATS[i].key === key) { return CATS[i]; }
    }
    return CATS[0];
  }

  function renderCost() {
    var bar = $("cost-bar");
    if (!hasPlan()) { bar.innerHTML = ""; return; }
    var s = S.plan.summary || {};
    var total = s.total_cost || 0;
    var budget = s.budget || 0;
    var pct = budget ? Math.min(100, Math.round(total / budget * 100)) : 0;
    bar.innerHTML = '<div class="cost-row"><b>¥' + total + "</b>" +
      (budget ? "<span>/ 预算 ¥" + budget + "</span><span>" + pct + "%</span>" : "<span>未设预算</span>") +
      "</div>" +
      (budget ? '<div class="cost-bar"><i style="width:' + pct + '%"></i></div>' : "") +
      '<div class="cost-parts"><span>门票 ¥' + (s.ticket_cost || 0) + "</span>" +
      "<span>住宿 ¥" + (s.hotel_cost || 0) + "</span>" +
      "<span>餐饮 ¥" + (s.food_cost || 0) + "</span>" +
      "<span>交通 ¥" + (s.transport_cost || 0) + "</span></div>";
  }

  /* ---------------- 地图 ---------------- */
  var ICON_FORK = '<path d="M5 3v8M8 3v8M6.5 11v10M17 3c-1.5 2-2 4-2 6s.5 2 2 2v10"/>';
  var ICON_BED = '<path d="M3 19v-9M3 12h18v7M21 19v-7a3 3 0 0 0-3-3h-7v3"/><circle cx="7.5" cy="9.5" r="2"/>';

  function initMap() {
    if (typeof L === "undefined") { return; }
    try {
      S.routesOn = localStorage.getItem("zx-routes") === "1";
      S.wholeTrip = localStorage.getItem("zx-wholetrip") === "1";
    } catch (e) { S.routesOn = false; S.wholeTrip = false; }
    S.map = L.map("map", { zoomControl: false, attributionControl: true }).setView([30, 112], 4);
    S.map.on("movestart zoomstart", hideHoverCard);
    L.tileLayer("https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
      { subdomains: "1234", maxZoom: 18, attribution: "© 高德地图" }).addTo(S.map);
    S.layer = L.layerGroup().addTo(S.map);
    S.routeLayer = L.layerGroup().addTo(S.map);   // 预订路线（去程/返程）
    // 探索结果动辄 50 个，全铺开会糊成一片，按距离聚合；放大到 16 级自动散开
    S.exploreLayer = (typeof L.markerClusterGroup === "function")
      ? L.markerClusterGroup({ maxClusterRadius: 46, showCoverageOnHover: false,
          spiderfyOnMaxZoom: true, disableClusteringAtZoom: 16 }).addTo(S.map)
      : L.layerGroup().addTo(S.map);
    // 地图一动，之前搜的那批点就不是「这片区域」的了，提示可以重搜
    S.map.on("moveend", function () {
      if (activeCats().length) { S.exploreMoved = true; renderAreaBtn(); }
    });
    setTimeout(function () { if (S.map) { S.map.invalidateSize(); } }, 120);
  }

  function spotLatLng(a) {
    return [a.lat, a.lng];
  }

  /* 圆形标记：有照片就用照片，没有就用类型图标 + 底色 */
  function pinHtml(opts) {
    var cls = "pin" + (opts.photo ? " has-photo" : "") + (opts.square ? " square" : "") +
      (opts.cls ? " " + opts.cls : "") + (opts.sel ? " sel" : "");
    var inner = opts.photo
      ? '<img src="' + escapeHtml(opts.photo) + '" alt="" loading="lazy"' +
        ' onerror="this.parentNode.classList.remove(\'has-photo\');this.remove()">'
      : (opts.icon ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"' +
        ' stroke-linecap="round" stroke-linejoin="round">' + opts.icon + "</svg>" : "");
    var badge = opts.num != null ? '<i class="pin-num">' + opts.num + "</i>" : "";
    return '<span class="' + cls + '" style="--c:' + (opts.color || "#c9762b") +
      (opts.bg ? ";--bg:" + opts.bg : "") + '">' + inner + badge + "</span>";
  }

  function markerFor(latlng, html, size, anchor) {
    return L.marker(latlng, {
      icon: L.divIcon({ className: "", iconSize: [size, size], iconAnchor: [anchor, anchor], html: html }),
      riseOnHover: true
    });
  }

  function bindHover(marker, data) {
    marker.on("mouseover", function (ev) { showHoverCard(data, ev.originalEvent); });
    marker.on("mousemove", function (ev) {
      placeHoverCard(ev.originalEvent.clientX, ev.originalEvent.clientY);
    });
    marker.on("mouseout", hideHoverCard);
  }

  /* 行程里的点位、餐、住宿 */
  function mapPaint(fit) {
    if (!S.map || !S.layer) { return; }
    S.layer.clearLayers();
    S.markers = {};
    var bounds = [];
    var legend = [];

    var hotel = hotelOf();
    if (hotel && hotel.lng != null && hotel.lat != null) {
      var hm = markerFor([hotel.lat, hotel.lng],
        pinHtml({ icon: ICON_BED, color: "#2E6E8E", square: true, cls: "stay" }), 32, 16)
        .addTo(S.layer);
      bindHover(hm, { name: hotel.name || "住宿", category: "住宿", address: hotel.address || "" });
      hm.on("click", function () { openStaySheet(); });
      bounds.push([hotel.lat, hotel.lng]);
    }

    (S.plan.days || []).forEach(function (day, di) {
      var color = DAY_COLORS[di % DAY_COLORS.length];
      var pts = [];
      var n = 0;
      (day.attractions || []).forEach(function (a, ai) {
        if (a.skipped || a.lng == null || a.lat == null) { return; }
        n += 1;
        var sel = S.sel && S.sel.day === day.index && S.sel.idx === ai;
        var m = markerFor(spotLatLng(a), pinHtml({
          photo: (a.photos || [])[0], color: color, num: n, sel: sel
        }), 30, 15).addTo(S.layer);
        m.on("click", function () { select(day.index, ai, true); openPlaceDetail(spotAsPoi(a)); });
        bindHover(m, a);
        S.markers[day.index + ":" + ai] = m;
        pts.push(spotLatLng(a));
        bounds.push(spotLatLng(a));
      });
      (day.meals || []).forEach(function (meal, mi) {
        if (meal.lng == null || meal.lat == null) { return; }
        var mm = markerFor([meal.lat, meal.lng],
          pinHtml({ icon: ICON_FORK, color: "#EF4444", cls: "meal" }), 22, 11).addTo(S.layer);
        bindHover(mm, { name: meal.name, category: "餐 · " + (meal.slot || ""), address: meal.address || "" });
        mm.on("click", function () {
          if (meal.poi_id) { openPlaceDetail(spotAsPoi(meal)); }
          else { openMealSwap(day.index, mi); }
        });
      });
      if (pts.length > 1) {
        L.polyline(pts, { color: color, weight: 3, opacity: 0.75, dashArray: "6 6" }).addTo(S.layer);
      }
      legend.push('<span><i style="background:' + color + '"></i>D' + day.index + "</span>");
    });
    $("map-legend").innerHTML = legend.join("");
    if (fit && bounds.length) { S.map.fitBounds(bounds, { padding: [40, 40] }); }
    drawRoutes();
  }

  /* ---------------- 整趟行程：右下角开关 + 里程汇总卡 ---------------- */
  function wholeTripData() {
    var rows = [], total = 0;
    (S.plan.days || []).forEach(function (d, i) {
      var km = 0;
      (d.attractions || []).forEach(function (a) {
        if (!a.skipped) { km += Number(a.transit_km) || 0; }
      });
      km = Math.round(km * 10) / 10;
      total += km;
      // 段落名学 TREK：不是「这天主题」，是这段路从哪儿走到哪儿
      var stops = (d.attractions || []).filter(function (a) { return !a.skipped && a.name; });
      var seg = stops.length > 1
        ? stops[0].name + " 去 " + stops[stops.length - 1].name
        : (stops.length === 1 ? stops[0].name : (d.theme || md(d.date)));
      rows.push({ color: DAY_COLORS[i % DAY_COLORS.length],
                  label: "D" + d.index + " · " + seg,
                  km: km, mode: dayMode(d) });
    });
    return { rows: rows, total: Math.round(total * 10) / 10 };
  }

  function renderTripCard() {
    var card = $("trip-card");
    if (!card) { return; }
    var d = wholeTripData();
    card.innerHTML = '<div class="tc-head"><span>总里程</span><b>' + d.total + " km</b></div>" +
      d.rows.map(function (r) {
        return '<div class="tc-row"><i class="dot" style="background:' + r.color + '"></i>' +
          '<span class="tc-name">' + escapeHtml(r.label) + "</span>" +
          legGlyph(r.mode) + "<em>" + r.km + " km</em></div>";
      }).join("");
  }

  function drawWholeTrip() {
    if (!S.map) { return; }
    if (!S.wholeLayer) { S.wholeLayer = L.layerGroup().addTo(S.map); }
    S.wholeLayer.clearLayers();
    if (!S.wholeTrip || !hasPlan()) { return; }
    (S.plan.days || []).forEach(function (d, i) {
      var pts = (d.attractions || []).filter(function (a) { return a.lng != null && !a.skipped; })
        .map(spotLatLng);
      if (pts.length > 1) {
        L.polyline(pts, { color: DAY_COLORS[i % DAY_COLORS.length], weight: 4, opacity: .92 })
          .addTo(S.wholeLayer);
      }
    });
  }

  function setWholeTrip(on) {
    S.wholeTrip = !!on;
    try { localStorage.setItem("zx-wholetrip", S.wholeTrip ? "1" : "0"); } catch (e) { /* 忽略 */ }
    renderTripCtl();
    if (S.wholeTrip) { fitAll(); }
  }

  function renderTripCtl() {
    var btn = $("trip-btn");
    if (!btn) { return; }
    var on = !!S.wholeTrip && hasPlan();
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.title = on ? "收起整趟路线" : "显示整趟行程";
    $("trip-card").hidden = !on;
    if (on) { renderTripCard(); drawWholeTrip(); }
    else if (S.wholeLayer) { S.wholeLayer.clearLayers(); }
  }

  /* ---------------- 预订路线：去程 / 返程 ----------------
     TREK 的「显示所有预订路线」：把带端点的预订画成地图上的线。
     我们的预订是大交通（去程/返程），车站/机场的名字有、坐标没有，
     所以按「高铁→站 / 飞机→机场」补个后缀去地理编码，结果存 localStorage。 */
  function geoCache() {
    if (!S.geo) {
      try { S.geo = JSON.parse(localStorage.getItem("zx-geo") || "{}"); }
      catch (e) { S.geo = {}; }
    }
    return S.geo;
  }

  function geocodeName(name, city, cb) {
    var cache = geoCache();
    if (cache[name]) { cb(cache[name]); return; }
    api("/api/mcp", { method: "POST", body: {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "poi.geocode", arguments: { address: name, city: city } }
    } }).then(function (r) {
      var d = (r.result || {}).structuredContent || {};
      if (d.lng == null) { cb(null); return; }
      cache[name] = [d.lng, d.lat];
      try { localStorage.setItem("zx-geo", JSON.stringify(cache)); } catch (e) { /* 忽略 */ }
      cb(cache[name]);
    }).catch(function () { cb(null); });
  }

  function stationName(leg, which) {
    // 去程找「到站」，返程找「出发站」；高铁接「站」，飞机接「机场」
    var city = which === "in" ? leg.to : leg.from;
    if (!city) { return null; }
    var mode = leg.mode || "";
    var tail = /飞机|航班|航空/.test(mode) ? "机场" : /高铁|动车|火车|城际|普速/.test(mode) ? "站" : "";
    return city + tail;
  }

  function drawRoutes() {
    if (!S.map || !S.routeLayer) { return; }
    S.routeLayer.clearLayers();
    var gen = (S.routeGen = (S.routeGen || 0) + 1);
    if (!S.routesOn || !hasPlan()) { syncRoutesBtn(); return; }
    var t = S.plan.travel || {};
    var days = S.plan.days || [];
    var city = S.plan.destination;

    var firstStop = null;
    ((days[0] || {}).attractions || []).forEach(function (a) {
      if (!firstStop && a.lng != null && !a.skipped) { firstStop = a; }
    });
    var lastDay = days[days.length - 1];
    var lastStop = null;
    if (lastDay) {
      (lastDay.attractions || []).forEach(function (a) {
        if (a.lng != null && !a.skipped) { lastStop = a; }
      });
    }
    var hotel = hotelOf();
    var arriveAt = firstStop ? spotLatLng(firstStop)
      : (hotel.lng != null ? [hotel.lat, hotel.lng] : null);
    var leaveFrom = lastStop ? spotLatLng(lastStop)
      : (hotel.lng != null ? [hotel.lat, hotel.lng] : null);

    function link(from, to, color, label) {
      if (!from || !to) { return; }
      L.polyline([from, to], { color: color, weight: 3, opacity: .8,
        dashArray: "1 8", lineCap: "round" })
        .addTo(S.routeLayer)
        .bindTooltip(label, { sticky: true, className: "route-tip" });
    }

    var inLeg = t.in || {}, outLeg = t.out || {};
    if (inLeg.code || inLeg.arrive) {
      var nameIn = stationName(inLeg, "in");
      geocodeName(nameIn, city, function (pt) {
        if (!S.routesOn || gen !== S.routeGen || !pt) { return; }
        link(pt, arriveAt, "#2e6e8e", "去程 " + (inLeg.code || "") + "："
          + nameIn + " → " + (arriveAt === null ? "" : (firstStop ? firstStop.name : (hotel.name || "住宿"))));
      });
    }
    if (outLeg.code || outLeg.depart) {
      var nameOut = stationName(outLeg, "out");
      geocodeName(nameOut, city, function (pt) {
        if (!S.routesOn || gen !== S.routeGen || !pt) { return; }
        link(leaveFrom, pt, "#8a5a9e", "返程 " + (outLeg.code || "") + "："
          + (lastStop ? lastStop.name : (hotel.name || "住宿")) + " → " + nameOut);
      });
    }
    syncRoutesBtn();
  }

  function routesAvailable() {
    if (!hasPlan()) { return false; }
    var t = S.plan.travel || {};
    return Boolean((t.in && (t.in.code || t.in.arrive)) || (t.out && (t.out.code || t.out.depart)));
  }

  function syncRoutesBtn() {
    var btn = $("btn-routes");
    if (!btn) { return; }
    btn.hidden = !routesAvailable();
    btn.classList.toggle("on", !!S.routesOn);
    btn.setAttribute("aria-pressed", S.routesOn ? "true" : "false");
    btn.title = S.routesOn ? "隐藏所有预订路线" : "显示所有预订路线";
  }


  /* 点位 / 餐 对象转成详情需要的形状 */
  function spotAsPoi(a) {
    // 餐没有 category，但详情里要按餐饮处理（菜系、人均、营业时间）
    var isMeal = /breakfast|lunch|dinner/.test(a.type || "");
    return {
      id: a.poi_id || a.id || "", name: a.name,
      type: a.category || (isMeal ? "美食" : ""), keytag: "", address: a.address || "",
      lng: a.lng, lat: a.lat, photos: a.photos || [],
      rating: a.rating, cost: a.ticket_price || a.cost, open_time: a.open_time
    };
  }

  function mapClear() {
    if (S.layer) { S.layer.clearLayers(); }
    if (S.exploreLayer) { S.exploreLayer.clearLayers(); }
    $("map-legend").innerHTML = "";
  }

  /* ---------------- 探索图层：把一类地点铺满地图 ---------------- */
  function viewCircle() {
    var c = S.map.getCenter();
    var b = S.map.getBounds();
    var r = Math.round(S.map.distance(b.getNorthWest(), c));
    return { lng: c.lng, lat: c.lat, r: Math.max(800, Math.min(50000, r)) };
  }

  function exploreUnion() {
    var out = [], seen = {};
    activeCats().forEach(function (k) {
      (S.explore[k] || []).forEach(function (p) {
        if (!p.name || seen[p.name]) { return; }
        seen[p.name] = 1;
        out.push(p);
      });
    });
    return out;
  }

  function drawExplore() {
    if (!S.exploreLayer) { return; }
    S.exploreLayer.clearLayers();
    activeCats().forEach(function (key) {
      var cat = CATS.filter(function (c) { return c.key === key; })[0];
      if (!cat) { return; }
      (S.explore[key] || []).forEach(function (p) {
        if (p.lng == null || p.lat == null) { return; }
        var m = markerFor([p.lat, p.lng], pinHtml({
          photo: (p.photos || [])[0], icon: cat.d, color: cat.color, cls: "explore"
        }), 26, 13).addTo(S.exploreLayer);
        m.on("click", function () {
          if (!S.pool.some(function (x) { return x.name === p.name; })) { S.pool.push(p); }
          openPlaceDetail(p);
        });
        bindHover(m, p);
      });
    });
    renderAreaBtn();
  }

  function renderAreaBtn() {
    var btn = $("poi-area");
    if (!btn) { return; }
    var show = S.exploreMoved && activeCats().length > 0;
    btn.hidden = !show;
  }

  function fetchExplore(cb) {
    if (!S.map || !hasPlan()) { if (cb) { cb(); } return; }
    var cats = activeCats();
    if (!cats.length) { drawExplore(); if (cb) { cb(); } return; }
    var c = viewCircle();
    var left = cats.length;
    S.exploreLoading = true;
    renderAreaBtn();
    cats.forEach(function (key) {
      var cat = CATS.filter(function (x) { return x.key === key; })[0];
      if (!cat) { left -= 1; return; }
      api("/api/mcp", { method: "POST", body: {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "poi.search_places", arguments: {
          city: S.plan.destination, keywords: cat.kw, limit: 50,
          near_lng: c.lng, near_lat: c.lat, radius_m: c.r
        } }
      } }).then(function (r) {
        var d = (r.result || {}).structuredContent || {};
        // 打上来源分类：这批就是按这一类搜出来的，不该再被启发式分类剔掉
        (d.items || []).forEach(function (it) { it.__cat = key; });
        S.explore[key] = d.items || [];
      }).catch(function () {
        S.explore[key] = S.explore[key] || [];
      }).then(function () {
        left -= 1;
        if (left <= 0) {
          S.exploreLoading = false;
          S.exploreMoved = false;
          drawExplore();
          renderPool();
          if (cb) { cb(); }
        }
      });
    });
  }

  function setTransport(mode) {
    if (!S.tripId || !hasPlan()) { return; }
    pushHist();
    api("/api/trips/" + S.tripId, {
      method: "PATCH",
      body: { plan: cleanPlan(S.plan), transport: mode }
    }).then(function (r) {
      S.plan = r.plan;
      S.plan.__tripId = S.tripId;
      S.sel = null;
      S.change = { items: r.change, message: (r.diff || {}).message, at: Date.now() };
      S.lastSaved = hmNow();
      setSaveState("已保存 " + S.lastSaved);
      renderAll();
      toast("整趟默认改成「" + mode + "」，单独设过的天和段没动");
    }).catch(function (e) { toast("切换失败：" + e.message); });
  }

  /* 改某一天的方式：和整趟一样就退回「继承」，否则记成本天覆盖 */
  function setDayMode(dayIdx, mode) {
    var day = dayOf(dayIdx);
    if (!day) { return; }
    var inherit = mode === tripMode();
    edit(function () {
      day.transportation = inherit ? "" : mode;
    }, true);
    toast(inherit ? "D" + dayIdx + " 回到跟随整趟"
                  : "D" + dayIdx + " 单独用「" + mode + "」，其它天不动");
  }

  /* ---------------- 选中态 ---------------- */
  function select(day, idx, pan) {
    S.sel = (day == null) ? null : { day: +day, idx: +idx };
    paintSelection();
    if (pan && S.sel) {
      var a = spotOf(S.sel.day, S.sel.idx);
      if (a && a.lng != null && S.map) { S.map.panTo(spotLatLng(a)); }
    }
  }

  function spotOf(dayIdx, idx) {
    var day = (S.plan.days || []).filter(function (d) { return d.index === +dayIdx; })[0];
    return day ? (day.attractions || [])[idx] : null;
  }

  function paintSelection() {
    $$(".spot").forEach(function (el) {
      el.classList.toggle("sel", !!S.sel && +el.dataset.day === S.sel.day && +el.dataset.idx === S.sel.idx);
    });
    Object.keys(S.markers).forEach(function (k) {
      var m = S.markers[k];
      var node = m.getElement && m.getElement();
      var pin = node && node.querySelector(".pin");
      if (pin) { pin.classList.toggle("sel", !!S.sel && k === S.sel.day + ":" + S.sel.idx); }
    });
  }

  function fitDay(idx) {
    if (!S.map) { return; }
    var day = dayOf(idx);
    if (!day) { return; }
    var pts = (day.attractions || [])
      .filter(function (a) { return a.lng != null && a.lat != null; })
      .map(spotLatLng);
    if (!pts.length) { toast("这天的点位没有坐标"); return; }
    S.map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 15 });
    S.sel = null;
    paintSelection();
  }

  /* 整趟视野：全部点位 + 住宿一起取景（TREK 的「显示整趟行程」） */
  function fitAll() {
    if (!S.map || !hasPlan()) { return; }
    var pts = [];
    (S.plan.days || []).forEach(function (d) {
      (d.attractions || []).forEach(function (a) {
        if (a.lng != null) { pts.push(spotLatLng(a)); }
      });
      (d.meals || []).forEach(function (m) {
        if (m.lng != null) { pts.push([m.lat, m.lng]); }
      });
    });
    var h = hotelOf();
    if (h.lng != null) { pts.push([h.lat, h.lng]); }
    if (pts.length) { S.map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 14 }); }
  }

  /* 只看某天：地图对准这天，右栏也只列这天的点位；点 chip 的 × 回整趟 */
  function setScope(dayIdx) {
    S.dayScope = dayIdx == null ? null : +dayIdx;
    renderScope();
    renderPool();
    if (S.dayScope == null) { fitAll(); } else { fitDay(S.dayScope); }
  }

  function renderScope() {
    var chip = $("scope-chip");
    if (!chip) { return; }
    if (S.dayScope == null || !dayOf(S.dayScope)) { chip.hidden = true; return; }
    chip.hidden = false;
    $("scope-chip-text").textContent = "仅显示 D" + S.dayScope;
  }

  /* ---------------- 标记悬停卡（跟随光标，不接指针） ---------------- */
  function hoverHtml(a) {
    var photo = (a.photos || [])[0];
    var cat = ((a.category || "").split(";").filter(Boolean).pop()) || "";
    var thumb = photo
      ? '<img src="' + escapeHtml(photo) + '" alt="" onerror="this.style.display=\'none\'">'
      : '<span class="hc-ph"></span>';
    return thumb +
      '<div class="hc-body">' +
      '<div class="hc-name"><b>' + escapeHtml(a.name || "") + "</b>" +
      (a.rating ? '<span class="hc-star">★ ' + a.rating + "</span>" : "") + "</div>" +
      (cat ? '<span class="hc-cat">' + escapeHtml(cat) + "</span>" : "") +
      (a.address ? '<span class="hc-addr">' + escapeHtml(a.address) + "</span>" : "") +
      "</div>";
  }

  function placeHoverCard(x, y) {
    var el = $("hover-card");
    if (!el) { return; }
    var w = el.offsetWidth || 240;
    var h = el.offsetHeight || 60;
    var left = x + 16;
    var top = y - h / 2;
    if (left + w > window.innerWidth - 12) { left = x - w - 16; }
    top = Math.max(12, Math.min(top, window.innerHeight - h - 12));
    el.style.left = Math.max(12, left) + "px";
    el.style.top = top + "px";
  }

  function showHoverCard(spot, ev) {
    var el = $("hover-card");
    if (!el || !spot) { return; }
    el.innerHTML = hoverHtml(spot);
    el.hidden = false;
    placeHoverCard(ev.clientX, ev.clientY);
  }

  function hideHoverCard() {
    var el = $("hover-card");
    if (el) { el.hidden = true; }
  }

  /* ---------------- 地图顶部：地点分类 ---------------- */
  var CATS = [
    { key: "restaurant", label: "餐厅", kw: "餐厅", color: "#EF4444",
      d: '<path d="M5 3v8M8 3v8M6.5 11v10M17 3c-1.5 2-2 4-2 6s.5 2 2 2v10"/>' },
    { key: "cafe", label: "咖啡", kw: "咖啡", color: "#B45309",
      d: '<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 9h2a2.5 2.5 0 0 1 0 5h-2"/><path d="M4 21h13"/>' },
    { key: "bar", label: "酒吧", kw: "酒吧", color: "#A855F7",
      d: '<path d="M7 3h10l-5 9z"/><path d="M12 12v7"/><path d="M8 21h8"/>' },
    { key: "hotel", label: "住宿", kw: "酒店", color: "#2E6E8E",
      d: '<path d="M3 19v-9M3 12h18v7M21 19v-7a3 3 0 0 0-3-3h-7v3"/><circle cx="7.5" cy="9.5" r="2"/>' },
    { key: "sights", label: "景点", kw: "景点", color: "#EC4899",
      d: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><circle cx="12" cy="13.5" r="3.2"/><path d="M8 7l1.6-2.4h4.8L16 7"/>' },
    { key: "museum", label: "博物馆", kw: "博物馆", color: "#6366F1",
      d: '<path d="M3 9l9-5 9 5z"/><path d="M5 9v7M9.5 9v7M14.5 9v7M19 9v7"/><path d="M3 20h18"/>' },
    { key: "nature", label: "自然", kw: "公园", color: "#16A34A",
      d: '<path d="M12 3l5 7h-3l4 6H6l4-6H7z"/><path d="M12 16v5"/>' },
    { key: "activity", label: "活动", kw: "娱乐", color: "#F59E0B",
      d: '<path d="M4 8a3 3 0 0 1 3-3h10a3 3 0 0 1 2.9 3.7l-1.2 7A3 3 0 0 1 15.8 18H8.2a3 3 0 0 1-2.9-2.3L4.1 8.7"/><path d="M8 10.5v3M6.5 12h3M15 11h.01M17.5 13h.01"/>' },
    { key: "bakery", label: "烘焙", kw: "面包", color: "#D97706",
      d: '<path d="M4 15a5 5 0 0 1 2-4c1-3 4-5 7-4.5s5 3.5 5 7.5l-2 4H7z"/><path d="M9 8.5l1 3M13 8l1 3"/>' },
    { key: "grocery", label: "超市", kw: "超市", color: "#0D9488",
      d: '<path d="M4 9h16l-1.6 9.4a2 2 0 0 1-2 1.6H7.6a2 2 0 0 1-2-1.6z"/><path d="M8.5 9l3-6M15.5 9l-3-6"/>' }
  ];

  function catKeyOf(p) {
    var t = ((p && p.type) || "") + "|" + ((p && p.name) || "") + "|" + ((p && p.keytag) || "");
    if (/咖啡|茶饮|奶茶|茶馆/.test(t)) { return "cafe"; }
    if (/面包|烘焙|蛋糕/.test(t)) { return "bakery"; }
    if (/酒吧|酒馆|清吧/.test(t)) { return "bar"; }
    if (/住宿|酒店|宾馆|民宿|旅馆/.test(t)) { return "hotel"; }
    if (/超市|便利店|商场/.test(t)) { return "grocery"; }
    if (/博物馆|展览馆|美术馆|纪念馆/.test(t)) { return "museum"; }
    if (/公园|湿地|森林|湖泊|山|自然/.test(t)) { return "nature"; }
    if (/影院|剧场|娱乐|游乐|KTV|演出/.test(t)) { return "activity"; }
    if (/餐饮|餐厅|美食|小吃|饭店|酒楼|火锅/.test(t)) { return "restaurant"; }
    if (/风景|景点|古迹|寺|庙|故居|古城|遗址/.test(t)) { return "sights"; }
    return "other";
  }

  function activeCats() { return Object.keys(S.cats); }

  function renderCats() {
    var box = $("poi-cats");
    if (!box) { return; }
    box.innerHTML = CATS.map(function (c) {
      var on = !!S.cats[c.key];
      return '<button class="poi-cat' + (on ? " on" : "") + '" data-cat="' + c.key + '"' +
        ' aria-pressed="' + (on ? "true" : "false") + '" title="' + c.label + '"' +
        (on ? ' style="background:' + c.color + '"' : "") + ">" +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"' +
        ' stroke-linecap="round" stroke-linejoin="round">' + c.d + "</svg>" +
        '<span class="cat-tip">' + c.label + "</span></button>";
    }).join("");
  }

  function toggleCat(key) {
    if (S.cats[key]) { delete S.cats[key]; } else { S.cats[key] = 1; }
    renderCats();
    if (!S.cats[key]) {
      delete S.explore[key];
      drawExplore();
      renderPool();
      return;
    }
    if (!hasPlan()) { renderPool(); return; }
    // 第一次选中就先拉一次；已经有数据的不重复请求
    if (!S.explore[key] || S.exploreMoved) { fetchExplore(); }
    else { drawExplore(); renderPool(); }
  }

  /* ---------------- 右栏：地点池 ---------------- */
  function isFood(p) {
    var t = (p.type || "") + (p.name || "");
    return /餐饮|美食|小吃|咖啡|面馆|餐厅/.test(t);
  }

  function catOf(p) {
    var parts = (p.type || "").split(";").filter(Boolean);
    return parts.length ? parts[parts.length - 1] : "其他";
  }

  function colorOf(p) {
    var c = catOf(p);
    var h = 0;
    for (var i = 0; i < c.length; i++) { h = (h * 31 + c.charCodeAt(i)) % 997; }
    return CAT_COLORS[h % CAT_COLORS.length];
  }

  function plannedAt(name) {
    var found = null;
    (S.plan && S.plan.days || []).forEach(function (d) {
      (d.attractions || []).forEach(function (a) {
        if (a.name === name) { found = "D" + d.index + " " + (a.arrival || a.time || ""); }
      });
    });
    return found;
  }

  /* 城市池 + 当前视野里按分类搜到的点，同名去重（城市池优先）。
     分类条点亮时不再「只显示视野里的」，而是在原有基础上补货。 */
  function poolBase() {
    var out = [], seen = {};
    function push(list) {
      (list || []).forEach(function (p) {
        if (!p.name || seen[p.name]) { return; }
        seen[p.name] = 1;
        out.push(p);
      });
    }
    // 只看某天时，这天的点位必须出现——哪怕它们不在候选池里
    if (S.dayScope != null) {
      var sd = dayOf(S.dayScope);
      (sd ? sd.attractions || [] : []).forEach(function (a) {
        if (a.skipped) { return; }
        push([{
          name: a.name, type: a.category || "", address: a.address || "",
          lng: a.lng, lat: a.lat, photos: a.photos || [], rating: a.rating,
          cost: a.ticket_price, open_time: a.open_time
        }]);
      });
    }
    push(S.pool);
    push(exploreUnion());
    return out;
  }

  function poolList() {
    var q = S.q.trim().toLowerCase();
    // 只看某天：拿这一天的点位名单做白名单
    var scopeNames = null;
    if (S.dayScope != null) {
      var sd = dayOf(S.dayScope);
      scopeNames = {};
      (sd ? sd.attractions || [] : []).forEach(function (a) { scopeNames[a.name] = 1; });
    }
    var list = poolBase().filter(function (p) {
      if (S.tab === "food" && !isFood(p)) { return false; }
      var at = plannedAt(p.name);
      if (S.show === "unplanned" && at) { return false; }
      if (S.show === "planned" && !at) { return false; }
      if (scopeNames && !scopeNames[p.name]) { return false; }
      if (S.cat !== "all" && catOf(p) !== S.cat) { return false; }
      var on = activeCats();
      if (on.length && on.indexOf(p.__cat || catKeyOf(p)) < 0) { return false; }
      if (S.minRate && (p.rating || 0) < S.minRate) { return false; }
      if (q && (p.name || "").toLowerCase().indexOf(q) < 0 && (p.address || "").toLowerCase().indexOf(q) < 0) { return false; }
      return true;
    });
    var base = poolBase();
    var food = base.filter(isFood).length;
    $("n-places").textContent = base.length;
    $("n-food").textContent = food;
    $("f-show-n").textContent = list.length;
    list.sort(function (a, b) {
      if (S.sort === "name") { return String(a.name).localeCompare(String(b.name), "zh"); }
      if (S.sort === "unplanned") {
        return (plannedAt(a.name) ? 1 : 0) - (plannedAt(b.name) ? 1 : 0);
      }
      return (b.rating || 0) - (a.rating || 0);
    });
    return list;
  }

  function renderPool() {
    var box = $("places-list");
    if (!hasPlan()) {
      box.innerHTML = '<div class="list-hint">排出行程后，这里会列出这座城市的候选地点。</div>';
      return;
    }
    if (S.exploreLoading && activeCats().length && !exploreUnion().length) {
      box.innerHTML = '<div class="list-hint">正在按这片区域搜「' +
        escapeHtml(CATS.filter(function (c) { return S.cats[c.key]; })[0].label) + '」…</div>';
      return;
    }
    if (S.poolLoading && !S.pool.length && !activeCats().length) {
      box.innerHTML = '<div class="list-hint">正在取「' + escapeHtml(S.plan.destination) + '」的候选点位…</div>';
      return;
    }
    var list = poolList();
    if (!list.length) {
      box.innerHTML = '<div class="list-hint">' + (S.dayScope != null
        ? "D" + S.dayScope + " 之外没有别的点位。<br>点上面的 × 显示整趟行程。"
        : "没有符合条件的地点。<br>换个关键词，或把筛选放宽。") + "</div>";
      return;
    }
    var multi = S.multi.on && S.multi.side === "pool";
    box.innerHTML = list.map(function (p) {
      var at = plannedAt(p.name);
      var sel = S.sel && S.sel.name === p.name;
      var pickKey = "p" + p.name;
      var photo = (p.photos || [])[0];
      var avatar = photo
        ? '<span class="avatar" style="--c:' + colorOf(p) + '"><img src="' + escapeHtml(photo) +
          '" alt="" loading="lazy" onerror="this.style.display=\'none\'"></span>'
        : '<span class="avatar" style="--c:' + colorOf(p) + '">' + escapeHtml((p.name || "?").slice(0, 1)) + "</span>";
      return '<div class="prow' + (at ? " planned" : "") + (sel ? " sel" : "") +
        (multi ? " picking" : "") + (multi && S.multi.pick[pickKey] ? " picked" : "") +
        '" data-name="' + escapeHtml(p.name) + '">' +
        (multi ? '<i class="tick' + (S.multi.pick[pickKey] ? " on" : "") + '">✓</i>' : "") +
        avatar +
        "<div><div class=\"nm\">" + escapeHtml(p.name) +
        (p.rating ? '<span class="rating">★' + p.rating + "</span>" : "") + "</div>" +
        '<div class="sub">' + escapeHtml(catOf(p)) + (p.address ? " · " + escapeHtml(p.address) : "") + "</div></div>" +
        '<div class="acts">' + (at ? '<span class="st">' + escapeHtml(at) + "</span>"
          : '<button class="plus" data-plus="' + escapeHtml(p.name) + '" title="加入行程">＋</button>') +
        '<button class="row-more" data-pmore="' + escapeHtml(p.name) + '" aria-label="更多">⋯</button></div></div>';
    }).join("");
  }

  function loadPool() {
    if (!hasPlan()) { S.pool = []; renderPool(); return; }
    var city = S.plan.destination;
    if (S.poolCity === city && S.pool.length) { renderPool(); return; }
    S.poolCity = city;
    S.pool = [];
    S.poolLoading = true;
    renderPool();
    // 候选池就两类：景点、美食（公园/博物馆本来也算景点）。
    // 每类拉满 50 条（高德单页 25，工具会自动翻两页），比原来 10 条厚得多
    var kws = ["景点", "美食"];

    (function next(i) {
      if (i >= kws.length) { S.poolLoading = false; renderPool(); return; }
      searchPlaces(city, kws[i], 50).then(function (items) {
        var seen = {};
        S.pool.forEach(function (p) { seen[p.name] = 1; });
        items.forEach(function (p) {
          if (p.name && !seen[p.name]) { seen[p.name] = 1; S.pool.push(p); }
        });
        renderPool();
        next(i + 1);
      }).catch(function () { next(i + 1); });
    })(0);
  }

  function searchPlaces(city, kw, limit) {
    return api("/api/mcp", {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "tools/call",
              params: { name: "poi.search_places", arguments: { city: city, keywords: kw, limit: limit } } }
    }).then(function (r) {
      var d = (r.result || {}).structuredContent || {};
      S.poolSource = d.source || S.poolSource;
      return d.items || [];
    });
  }

  /* ---------------- 编辑与保存 ---------------- */
  function cleanPlan(plan) {
    var c = clone(plan);
    delete c.__tripId;
    delete c.diff;
    return c;
  }

  function pushHist() {
    if (!S.plan) { return; }
    S.hist.push(clone(S.plan));
    if (S.hist.length > 20) { S.hist.shift(); }
  }

  function edit(fn, immediate) {
    if (!S.plan) { return; }
    pushHist();
    fn();
    S.change = null;
    renderAll();
    setSaveState("未保存");
    clearTimeout(S.saveTimer);
    // 调动顺序要立刻落库：等服务端重算完把时刻贴回来，别让用户以为「拖了没反应」
    if (immediate) { saveNow(); } else { S.saveTimer = setTimeout(saveNow, 700); }
  }

  function saveNow() {
    if (!S.tripId || !S.plan) { return Promise.resolve(); }
    if (S.saving) { S.pendingSave = true; return S.savePromise || Promise.resolve(); }
    S.saving = true;
    setSaveState("保存中…");
    S.savePromise = api("/api/trips/" + S.tripId, { method: "PATCH", body: { plan: cleanPlan(S.plan) } })
      .then(function (r) {
        S.plan = r.plan;
        S.plan.__tripId = S.tripId;
        S.lastSaved = hmNow();
        setSaveState("已保存 " + S.lastSaved);
        if (r.change) {
          var d = r.diff || {};
          S.change = { items: r.change, message: d.message, skipped: d.skipped || [], at: Date.now() };
          if ((d.skipped || []).length) {
            toast(d.skipped.length + " 个点位没排上（营业时间或时间不够），已从当天移出");
          }
        }
        renderAll();
      })
      .catch(function (e) {
        setSaveState("保存失败");
        toast("保存失败：" + e.message);
      })
      .then(function () {
        S.saving = false;
        S.savePromise = null;
        if (S.pendingSave) { S.pendingSave = false; saveNow(); }
      });
    return S.savePromise;
  }

  function flushSave() {
    clearTimeout(S.saveTimer);
    if (S.saving && S.savePromise) { return S.savePromise; }
    if ($("save-state").textContent.indexOf("未保存") < 0) { return Promise.resolve(); }
    return saveNow();
  }

  function undo() {
    if (!S.hist.length) { toast("没有可撤销的改动"); return; }
    S.plan = S.hist.pop();
    S.plan.__tripId = S.tripId;
    S.change = null;
    S.sel = null;
    renderAll();
    saveNow();
    toast("已撤销上一步");
  }

  /* 三个数组（点位 / 餐 / 备注）按 seq 重排一遍。
     别的地方（攻略、日历、体检）还在按数组顺序读，所以数组本身也要跟着排好。 */
  function syncArrays(day, rows) {
    rows = rows || dayRows(day);
    rows.forEach(function (r, i) { r.it.seq = i; });
    day.attractions = rows.filter(function (r) { return r.k === "a"; }).map(function (r) { return r.it; });
    day.meals = rows.filter(function (r) { return r.k === "m"; }).map(function (r) { return r.it; });
    if (day.notes) {
      day.notes = rows.filter(function (r) { return r.k === "n"; }).map(function (r) { return r.it; });
    }
    return rows;
  }

  function moveRow(fromDay, fromSeq, toDay, toSeq) {
    var src = dayOf(fromDay), dst = dayOf(toDay);
    if (!src || !dst) { return; }

    // 同一天：就是行序里挪一格，别去动数组，省得 seq 撞在一起
    if (+fromDay === +toDay) {
      var rows = dayRows(src);
      var moved = rows[fromSeq];
      if (!moved) { return; }
      edit(function () {
        rows.splice(fromSeq, 1);
        rows.splice(Math.max(0, Math.min(toSeq, rows.length)), 0, moved);
        syncArrays(src, rows);
        S.sel = moved.k === "a" ? { day: +fromDay, idx: src.attractions.indexOf(moved.it) } : null;
      }, true);
      return;
    }

    edit(function () {
      var row = dayRows(src)[fromSeq];
      if (!row) { return; }
      var key = row.k === "a" ? "attractions" : row.k === "m" ? "meals" : "notes";
      var arr = src[key] || [];
      var at = arr.indexOf(row.it);
      if (at >= 0) { arr.splice(at, 1); }
      syncArrays(src);

      (dst[key] = dst[key] || []).push(row.it);
      row.it.seq = 9999;               // 先压到最后，再按落点插进去
      var drows = dayRows(dst);
      var pos = -1;
      drows.forEach(function (r, i) { if (r.it === row.it) { pos = i; } });
      if (pos >= 0) { drows.splice(pos, 1); }
      drows.splice(Math.max(0, Math.min(toSeq, drows.length)), 0, row);
      syncArrays(dst, drows);
      S.sel = row.k === "a" ? { day: +toDay, idx: (dst.attractions || []).indexOf(row.it) } : null;
    }, true);
  }

  /* 行上的上/下箭头：同一套 seq，点位、餐、备注都能挪 */
  function nudgeRow(dayIdx, seq, delta) {
    var day = dayOf(dayIdx);
    if (!day) { return; }
    var rows = dayRows(day);
    var to = seq + delta;
    if (to < 0 || to >= rows.length) { return; }
    edit(function () {
      var moved = rows.splice(seq, 1)[0];
      rows.splice(to, 0, moved);
      syncArrays(day, rows);
      S.sel = moved.k === "a" ? { day: +dayIdx, idx: day.attractions.indexOf(moved.it) } : null;
    }, true);
  }

  function dayOf(idx) {
    return (S.plan.days || []).filter(function (d) { return d.index === +idx; })[0];
  }

  function poiToSpot(p, day) {
    var openTime = p.open_time || "";
    return {
      time: "", arrival: "", departure: "", slot: "",
      name: p.name, poi_id: p.id || "", category: p.type || "", address: p.address || "",
      lng: p.lng, lat: p.lat, coord: p.coord || "none",
      rating: p.rating, photos: p.photos || [],
      open_time: openTime, open_known: /\d{1,2}:\d{2}/.test(openTime),
      visit_duration: 90,
      ticket_price: (p.type || "").indexOf("餐饮") >= 0 ? 0 : (p.cost || 0),
      indoor: false, transit_km: 0, transit_min: 0,
      transit_mode: dayMode(day), wait_min: 0
    };
  }

  function addToDay(name, dayIdx) {
    var p = S.pool.filter(function (x) { return x.name === name; })[0];
    var day = dayOf(dayIdx);
    if (!p || !day) { return; }
    edit(function () {
      var spot = poiToSpot(p, day);
      spot.seq = dayRows(day).length;
      day.attractions.push(spot);
      syncArrays(day);
      S.sel = { day: +dayIdx, idx: day.attractions.indexOf(spot) };
    });
    toast("已加到 D" + dayIdx + "，正在重算时刻");
  }

  /* ---------------- 拖拽 ---------------- */
  /* ---------------- 住宿与交通：按预订条目的方式编辑 ---------------- */
  function hotelOf() { return (S.plan && S.plan.hotel) || {}; }
  function travelOf() { return (S.plan && S.plan.travel) || {}; }
  function legOf(key) { return travelOf()[key] || {}; }
  function money(n) { return "¥" + Math.round(Number(n) || 0).toLocaleString("zh-CN"); }

  function nightsOf() { return Math.max(0, (S.plan.days || []).length - 1); }

  /* 交通三层：整趟默认 → 当天覆盖 → 单段覆盖。空字符串都表示「继承上一层」 */
  function tripMode() {
    var m = ((S.plan && S.plan.local_transport) || "").trim();
    if (m) { return m; }
    var days = (S.plan && S.plan.days) || [];
    var d0 = days.filter(function (d) { return (d.transportation || "").trim(); })[0];
    return (d0 && d0.transportation) || "公交";
  }

  function dayMode(day) {
    return ((day && day.transportation) || "").trim() || tripMode();
  }

  function legMode(it, day) {
    return ((it && it.transit_manual) || "").trim() || dayMode(day);
  }

  /* 表单里一个字段 */
  function field(label, id, value, opts) {
    opts = opts || {};
    return '<label class="bk-field' + (opts.wide ? " wide" : "") + '"><span>' + label + "</span>" +
      '<input id="' + id + '" type="' + (opts.type || "text") + '"' +
      (opts.type === "number" ? ' min="0" step="1"' : "") +
      ' value="' + escapeHtml(value == null ? "" : String(value)) + '"' +
      ' placeholder="' + escapeHtml(opts.ph || "") + '"></label>';
  }

  function areaField(label, id, value, ph) {
    return '<label class="bk-field wide"><span>' + label + "</span>" +
      '<textarea id="' + id + '" rows="2" placeholder="' + escapeHtml(ph || "") + '">' +
      escapeHtml(value || "") + "</textarea></label>";
  }

  function readForm(mask, ids) {
    var out = {};
    ids.forEach(function (id) {
      var el = mask.querySelector("#" + id);
      if (el) { out[id] = (el.value || "").trim(); }
    });
    return out;
  }

  /* ---------------- 住宿 ---------------- */
  function openStaySheet() {
    var h = hotelOf();
    var nights = nightsOf();
    var mask = sheet("住宿", '<div class="bk">' +
      '<div class="bk-grid">' +
        field("酒店 / 民宿名称", "bk-stay-name", h.name, { ph: "如 泉州西街某民宿", wide: true }) +
        field("地址", "bk-stay-addr", h.address, { ph: "详细地址（选点后自动填）", wide: true }) +
        field("入住日期", "bk-stay-in", h.check_in || (S.plan.start_date || ""), { type: "date" }) +
        field("退房日期", "bk-stay-out", h.check_out || "", { type: "date" }) +
        field("每晚价格（元）", "bk-stay-price", Number(h.price_per_night) || "", { type: "number", ph: "450" }) +
        field("房型 / 房号", "bk-stay-room", h.room, { ph: "大床房 / 1208" }) +
        field("确认号", "bk-stay-confirm", h.confirm, { ph: "订单号" }) +
        field("链接", "bk-stay-url", h.url, { ph: "https://" }) +
      "</div>" +
      areaField("备注", "bk-stay-note", h.note, "早餐、停车、入住时间等") +
      '<div class="bk-search">' +
        '<select id="bk-stay-level"><option>经济</option><option>舒适</option><option>豪华</option></select>' +
        '<button class="bk-go" id="bk-stay-go">' +
          '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"' +
          ' stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle>' +
          '<path d="M20 20l-3.5-3.5"></path></svg>搜附近酒店</button>' +
        '<button class="bk-go live" id="bk-stay-live" title="按入住日期查飞猪实时房价">飞猪实时价</button>' +
      "</div>" +
      '<div class="bk-results" id="bk-stay-results"></div>' +
      '<p class="bk-hint" id="bk-stay-hint">价格是你自己填的，不是实时房价。位置决定每天从哪儿出发。</p>' +
      '<div class="bk-foot"><button class="primary" id="bk-stay-save">保存</button>' +
      '<button class="ghost danger" id="bk-stay-clear">清空住宿</button></div>' +
      "</div>");

    if (h.level) { mask.querySelector("#bk-stay-level").value = h.level; }
    var picked = { lng: h.lng, lat: h.lat, address: h.address || "" };
    mask._priceFrom = hotelOf().price_source || "manual";
    var results = mask.querySelector("#bk-stay-results");
    var hint = mask.querySelector("#bk-stay-hint");

    function syncHint() {
      var price = Number(mask.querySelector("#bk-stay-price").value) || 0;
      var live = mask._priceFrom === "fliggy";
      if (live) {
        var ln = mask._liveNights || nights;
        hint.textContent = price
          ? "飞猪实时价 " + money(price) + "/晚，共 " + ln + " 晚合计 " + money(price * ln) + "。"
          : "已选飞猪房源，价格以飞猪下单页为准。";
        return;
      }
      hint.textContent = price
        ? "价格是你自己填的，不是实时房价。合计 " + money(price * nights) + "（" + nights + " 晚）。"
        : "价格是你自己填的，不是实时房价。位置决定每天从哪儿出发。";
    }
    mask.querySelector("#bk-stay-price").addEventListener("input", syncHint);
    syncHint();

    /* 飞猪实时价：价格是真的，但必须带日期——日期没填就先让人填 */
    mask.querySelector("#bk-stay-live").addEventListener("click", function () {
      var ci = mask.querySelector("#bk-stay-in").value;
      var co = mask.querySelector("#bk-stay-out").value;
      if (!ci || !co) { toast("先填入住和退房日期，实时价要按日期查"); return; }
      results.innerHTML = '<div class="list-hint">正在查飞猪实时价…</div>';
      api("/api/mcp", { method: "POST", body: {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "hotel.quote", arguments: {
          city: S.plan.destination, check_in: ci, check_out: co, limit: 8
        } }
      } }).then(function (r) {
        var res = r.result || {};
        if (res.isError) {
          results.innerHTML = '<div class="list-hint">没查到实时价：' +
            escapeHtml(((res.content || [])[0] || {}).text || "飞猪接口不可用") + "</div>";
          return;
        }
        var d = res.structuredContent || {};
        var items = d.items || [];
        if (!items.length) { results.innerHTML = '<div class="list-hint">这几天没有可订房型。</div>'; return; }
        results.innerHTML = items.map(function (it, i) {
          var thumb = it.photo
            ? '<img class="meal-th" src="' + escapeHtml(it.photo) + '" alt="" loading="lazy">'
            : '<span class="meal-th ph">' + escapeHtml((it.name || "?").slice(0, 1)) + "</span>";
          var meta = [];
          if (it.score) { meta.push("★ " + it.score); }
          if (it.star) { meta.push(it.star); }
          if (it.nearby) { meta.push(it.nearby); }
          return '<button class="bk-row stay-opt" data-live="' + i + '">' + thumb +
            '<span class="meal-main"><b>' + escapeHtml(it.name) + "</b>" +
            "<small>" + escapeHtml(meta.join(" · ") || it.address || "") + "</small></span>" +
            '<span class="rating">' + escapeHtml(it.price_text || "") + "</span></button>";
        }).join("");
        mask._live = items;
        mask._liveNights = d.nights || nights;
        hint.textContent = "以上是飞猪 " + d.check_in + " 至 " + d.check_out + "、共 " +
          mask._liveNights + " 晚的实时报价，点一条就填进来。";
      }).catch(function (e) {
        results.innerHTML = '<div class="list-hint">查询失败：' + escapeHtml(e.message) + "</div>";
      });
    });

    mask.querySelector("#bk-stay-go").addEventListener("click", function () {
      results.innerHTML = '<div class="list-hint">正在搜…</div>';
      api("/api/mcp", { method: "POST", body: {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "hotel.search", arguments: {
          city: S.plan.destination, level: mask.querySelector("#bk-stay-level").value, limit: 6
        } }
      } }).then(function (r) {
        var items = ((r.result || {}).structuredContent || {}).items || [];
        if (!items.length) { results.innerHTML = '<div class="list-hint">没搜到，换个档次试试。</div>'; return; }
        results.innerHTML = items.map(function (it, i) {
          return '<button class="bk-row" data-i="' + i + '"><b>' + escapeHtml(it.name) + "</b>" +
            "<small>" + escapeHtml(it.address || "") + " · " + money(it.price_per_night) + "/晚" +
            (it.distance_km != null ? " · 距参考点 " + it.distance_km + "km" : "") + "</small></button>";
        }).join("");
        mask._items = items;
      }).catch(function (e) {
        results.innerHTML = '<div class="list-hint">搜索失败：' + escapeHtml(e.message) + "</div>";
      });
    });

    results.addEventListener("click", function (e) {
      var row = e.target.closest(".bk-row");
      if (!row) { return; }
      if (row.dataset.live != null) {
        var live = (mask._live || [])[+row.dataset.live];
        if (!live) { return; }
        mask.querySelector("#bk-stay-name").value = live.name;
        mask.querySelector("#bk-stay-addr").value = live.address || "";
        if (live.price) { mask.querySelector("#bk-stay-price").value = live.price; }
        if (live.url) { mask.querySelector("#bk-stay-url").value = live.url; }
        picked = { lng: live.lng, lat: live.lat, address: live.address || "" };
        mask.querySelectorAll(".bk-row").forEach(function (r) { r.classList.toggle("on", r === row); });
        mask._priceFrom = "fliggy";
        syncHint();
        return;
      }
      var it = (mask._items || [])[+row.dataset.i];
      if (!it) { return; }
      mask.querySelector("#bk-stay-name").value = it.name;
      mask.querySelector("#bk-stay-addr").value = it.address || "";
      mask.querySelector("#bk-stay-price").value = it.price_per_night;
      picked = { lng: it.lng, lat: it.lat, address: it.address || "" };
      results.querySelectorAll(".bk-row").forEach(function (r) { r.classList.toggle("on", r === row); });
      syncHint();
    });

    mask.querySelector("#bk-stay-save").addEventListener("click", function () {
      var f = readForm(mask, ["bk-stay-name", "bk-stay-addr", "bk-stay-in", "bk-stay-out",
        "bk-stay-price", "bk-stay-room", "bk-stay-confirm", "bk-stay-url", "bk-stay-note"]);
      if (f["bk-stay-in"] && f["bk-stay-out"] && f["bk-stay-out"] <= f["bk-stay-in"]) {
        toast("退房日期要晚于入住日期");
        return;
      }
      var price = Math.max(0, Math.round(Number(f["bk-stay-price"]) || 0));
      edit(function () {
        S.plan.hotel = Object.assign({}, hotelOf(), {
          name: f["bk-stay-name"], address: f["bk-stay-addr"] || picked.address,
          lng: picked.lng, lat: picked.lat,
          check_in: f["bk-stay-in"], check_out: f["bk-stay-out"],
          price_per_night: price, room: f["bk-stay-room"], confirm: f["bk-stay-confirm"],
          url: f["bk-stay-url"], note: f["bk-stay-note"],
          level: mask.querySelector("#bk-stay-level").value,
          price_estimated: mask._priceFrom !== "fliggy",
          price_source: mask._priceFrom === "fliggy" ? "fliggy" : "manual"
        });
      });
      mask.remove();
      toast("住宿已更新，预算与出发点正在重算");
    });

    mask.querySelector("#bk-stay-clear").addEventListener("click", function () {
      edit(function () { S.plan.hotel = {}; });
      mask.remove();
      toast("已清空住宿");
    });
  }

  /* ---------------- 交通（去程 / 返程 / 市内） ---------------- */
  var LEG_MODES = ["飞机", "高铁", "动车", "火车", "汽车", "大巴", "轮渡", "其他"];
  var LOCAL_MODES = ["步行", "公交", "地铁", "打车", "自驾"];

  /* 新建一段（先落一个空 booking，再打开表单） */
  function newBooking(kind) {
    var days = (S.plan && S.plan.days) || [];
    var day = kind === "in" ? (days[0] || {}).index : (days[days.length - 1] || {}).index;
    var b = {
      id: "bk" + Date.now(), kind: kind, type: "train", status: "todo", day: day || 1,
      mode: "高铁", code: "", seat: "",
      from: kind === "out" ? (S.plan.destination || "") : "",
      to: kind === "in" ? (S.plan.destination || "") : "",
      depart_date: "", depart: "", arrive_date: "", arrive: "",
      price: 0, confirm: "", url: "", note: "", travelers: [], files: [], segments: []
    };
    edit(function () { bookingsOf().push(b); }, true);
    openBookingSheet(b.id);
  }

  function openBookingSheet(id) {
    var b = bookingOf(id);
    if (!b) { return; }
    var isIn = b.kind === "in";
    var segs = (b.segments || []).map(function (x) {
      return { from: x.from || "", to: x.to || "", code: x.code || "",
               depart: x.depart || "", arrive: x.arrive || "", seat: x.seat || "" };
    });

    var mask = sheet("交通 · " + (isIn ? "去程" : b.kind === "out" ? "返程" : "行程段"),
      '<div class="bk"><div class="bk-grid">' +
      '<label class="bk-field wide"><span>状态</span><div class="bk-pills" data-bkfield="status">' +
        ["todo", "confirmed", "cancelled"].map(function (k) {
          return '<button type="button" data-v="' + k + '"' +
            (k === (b.status || "todo") ? ' class="on"' : "") + ">" + BK_STATUS[k] + "</button>";
        }).join("") + "</div></label>" +
      '<label class="bk-field wide"><span>方式</span><div class="bk-pills" data-bkfield="mode">' +
        BK_MODES.map(function (m) {
          return '<button type="button" data-v="' + m + '"' +
            (m === (b.mode || "高铁") ? ' class="on"' : "") + ">" + m + "</button>";
        }).join("") + "</div></label>" +
      field("航班 / 车次", "bk-code", b.code, { ph: "G1609" }) +
      field("座位", "bk-seat", b.seat, { ph: "08车12A" }) +
      field("出发地", "bk-from", b.from, { ph: "广州南" }) +
      field("到达地", "bk-to", b.to, { ph: "泉州" }) +
      field("出发日期", "bk-ddate", b.depart_date || (isIn ? (S.plan.start_date || "") : ""), { type: "date" }) +
      field("出发时间", "bk-dtime", b.depart, { type: "time" }) +
      field("到达日期", "bk-adate", b.arrive_date || "", { type: "date" }) +
      field("到达时间", "bk-atime", b.arrive, { type: "time" }) +
      field("票价（元）", "bk-price", b.price, { type: "number", ph: "298" }) +
      field("确认号", "bk-confirm", b.confirm, { ph: "订单号" }) +
      field("链接", "bk-url", b.url, { ph: "https://", wide: true }) +
      field("旅客", "bk-travelers", (b.travelers || []).join("、"), { ph: "用顿号或逗号分开", wide: true }) +
      '<label class="bk-field wide"><span>中转段（一张票多段时填，卡片会逐段显示）</span>' +
        '<div class="bk-segs" id="bk-segs"></div>' +
        '<button type="button" class="bk-addseg" id="bk-addseg">＋ 加一段中转</button></label>' +
      areaField("附件（每行：名称|链接）", "bk-files",
        (b.files || []).map(function (f) { return (f.name || "") + "|" + (f.url || ""); }).join("\n"),
        "行程单|https://…") +
      areaField("备注", "bk-note", b.note, "几号站台、是否中转") +
      "</div>" +
      '<div class="bk-foot"><button class="ghost danger" id="bk-del">删除这趟</button>' +
      '<button class="primary" id="bk-save">保存</button></div></div>');

    var state = { status: b.status || "todo", mode: b.mode || "高铁" };
    var segBox = mask.querySelector("#bk-segs");

    function paintSegs() {
      segBox.innerHTML = segs.length ? segs.map(function (sg, i) {
        return '<div class="seg-row" data-i="' + i + '">' +
          '<input data-f="from" placeholder="从" value="' + escapeHtml(sg.from) + '">' +
          '<input data-f="to" placeholder="到" value="' + escapeHtml(sg.to) + '">' +
          '<input data-f="code" placeholder="车次" value="' + escapeHtml(sg.code) + '">' +
          '<input data-f="depart" type="time" value="' + escapeHtml(sg.depart) + '">' +
          '<input data-f="arrive" type="time" value="' + escapeHtml(sg.arrive) + '">' +
          '<input data-f="seat" placeholder="座位" value="' + escapeHtml(sg.seat) + '">' +
          '<button type="button" class="seg-del" data-del="' + i + '" aria-label="删掉这段">✕</button>' +
          "</div>";
      }).join("") : '<div class="list-hint" style="padding:4px 0">还没有中转段。</div>';
    }
    paintSegs();

    function collectSegs() {
      return Array.prototype.map.call(segBox.querySelectorAll(".seg-row"), function (row) {
        var out = {};
        row.querySelectorAll("input").forEach(function (inp) { out[inp.dataset.f] = (inp.value || "").trim(); });
        return out;
      }).filter(function (x) { return x.from || x.to || x.code; });
    }

    mask.addEventListener("click", function (e) {
      var pill = e.target.closest(".bk-pills button");
      if (pill) {
        var box = pill.closest("[data-bkfield]");
        state[box.dataset.bkfield] = pill.dataset.v;
        box.querySelectorAll("button").forEach(function (x) { x.classList.toggle("on", x === pill); });
        return;
      }
      var del = e.target.closest(".seg-del");
      if (del) { segs.splice(+del.dataset.del, 1); paintSegs(); return; }
      if (e.target.closest("#bk-addseg")) {
        segs.push({ from: "", to: "", code: "", depart: "", arrive: "", seat: "" });
        paintSegs();
      }
    });

    var delBtn = mask.querySelector("#bk-del");
    delBtn.addEventListener("click", function () {
      if (!delBtn._armed) {
        delBtn._armed = true;
        delBtn.textContent = "再点一次删除";
        setTimeout(function () { delBtn._armed = false; delBtn.textContent = "删除这趟"; }, 4000);
        return;
      }
      mask.remove();
      edit(function () {
        var list = bookingsOf();
        var at = list.findIndex(function (x) { return x.id === id; });
        if (at >= 0) { list.splice(at, 1); }
      }, true);
      toast("这趟交通已删除");
    });

    mask.querySelector("#bk-save").addEventListener("click", function () {
      var f = readForm(mask, ["bk-code", "bk-seat", "bk-from", "bk-to", "bk-ddate", "bk-dtime",
        "bk-adate", "bk-atime", "bk-price", "bk-confirm", "bk-url", "bk-travelers"]);
      var dep = f["bk-dtime"], arr = f["bk-atime"], dd = f["bk-ddate"], ad = f["bk-adate"];
      if (dep && arr && (ad && dd ? (ad + " " + arr) : arr) <= (ad && dd ? (dd + " " + dep) : dep)) {
        toast("到达时间要晚于出发时间");
        return;
      }
      var noteEl = mask.querySelector("#bk-note");
      var fileEl = mask.querySelector("#bk-files");
      var files = (fileEl ? fileEl.value : "").split("\n").map(function (line) {
        var t = line.split("|");
        return { name: (t[0] || "").trim(), url: (t[1] || "").trim() };
      }).filter(function (x) { return x.name || x.url; });
      var travelers = (f["bk-travelers"] || "").split(/[、,，\s]+/).filter(Boolean);
      var segsOut = collectSegs();

      edit(function () {
        var cur = bookingOf(id);
        if (!cur) { return; }
        cur.status = state.status;
        cur.mode = state.mode;
        cur.type = bookingType(state.mode);
        cur.code = f["bk-code"]; cur.seat = f["bk-seat"];
        cur.from = f["bk-from"]; cur.to = f["bk-to"];
        cur.depart_date = dd; cur.depart = dep;
        cur.arrive_date = ad; cur.arrive = arr;
        cur.price = Math.max(0, Math.round(Number(f["bk-price"]) || 0));
        cur.confirm = f["bk-confirm"]; cur.url = f["bk-url"];
        cur.note = noteEl ? noteEl.value.trim() : "";
        cur.travelers = travelers;
        cur.files = files;
        cur.segments = segsOut;
      });
      mask.remove();
      toast(state.status === "confirmed" ? "已记为「已确认」" : "这趟交通已更新");
    });
  }

  /* 把这一段拖到别的天：卡片跟着走，重算的约束也跟着走 */
  function moveBooking(id, dayIdx) {
    var b = bookingOf(id);
    if (!b || b.day === dayIdx) { return; }
    edit(function () {
      var cur = bookingOf(id);
      if (cur) { cur.day = dayIdx; }
    }, true);
    toast("这段交通已放到 D" + dayIdx);
  }

  /* 在地图上只看这一段：车站到当天首站（返程反过来） */
  function focusBooking(id) {
    var b = bookingOf(id);
    if (!b || !S.map) { return; }
    var days = S.plan.days || [];
    var day = days.filter(function (d) { return d.index === b.day; })[0] || days[0];
    var stops = ((day || {}).attractions || []).filter(function (a) {
      return !a.skipped && a.lng != null && a.lat != null;
    });
    if (!stops.length) { toast("这天还没有带坐标的点位"); return; }
    var city = b.kind === "in" ? (b.to || S.plan.destination) : (b.from || S.plan.destination);
    var tail = /飞机|航班/.test(b.mode || "") ? "机场" : "站";
    var station = (city || "") + tail;
    geocodeName(station, S.plan.destination, function (pt) {
      if (!pt) { toast("没定位到「" + station + "」，可以在地图上手动找"); return; }
      if (!S.bkLayer) { S.bkLayer = L.layerGroup().addTo(S.map); }
      S.bkLayer.clearLayers();
      var stop = b.kind === "in" ? stops[0] : stops[stops.length - 1];
      var other = spotLatLng(stop);
      L.polyline([pt, other], { color: "#2e6e8e", weight: 3, opacity: .85, dashArray: "1 8" })
        .addTo(S.bkLayer);
      S.map.fitBounds(L.latLngBounds([pt, other]), { padding: [60, 60] });
      toast(station + " ⇢ " + (stop.name || "") + "（地图上那条虚线）");
    });
  }

  /* ---------------- 天数：加 / 删 / 重排 ---------------- */
  var WD = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  function ymd(d) {
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }

  function dayDate(offset) {
    var base = (S.plan && S.plan.start_date) || "";
    var d = /^\d{4}-\d{2}-\d{2}/.test(base) ? new Date(base.slice(0, 10) + "T00:00:00") : new Date();
    if (isNaN(d.getTime())) { d = new Date(); }
    d.setDate(d.getDate() + offset);
    return { date: ymd(d), weekday: WD[d.getDay()] };
  }

  /* 序号与日期永远跟着位置走：删掉中间一天，后面的自动往前顶 */
  function renumberDays() {
    var days = S.plan.days || [];
    var anchored = /^\d{4}-\d{2}-\d{2}/.test(((S.plan || {}).start_date || "").slice(0, 10));
    days.forEach(function (d, i) {
      d.index = i + 1;
      if (anchored) {
        var nd = dayDate(i);
        d.date = nd.date;
        d.weekday = nd.weekday;
      } else if (d.date) {
        var pd = new Date(d.date.slice(0, 10) + "T00:00:00");
        if (!isNaN(pd.getTime())) { d.weekday = WD[pd.getDay()]; }
      }
    });
    S.plan.days = days;
    S.plan.days_count = days.length;
  }

  function dayPos(idx) {
    return (S.plan.days || []).map(function (d) { return d.index; }).indexOf(+idx);
  }

  function addDay(afterIdx) {
    if (!hasPlan()) { toast("先排一份行程"); return; }
    var days = S.plan.days || [];
    var pos = days.length;
    if (afterIdx != null) {
      var at = dayPos(afterIdx);
      if (at >= 0) { pos = at + 1; }
    }
    var proto = days[pos - 1] || days[days.length - 1] || {};
    edit(function () {
      days.splice(pos, 0, {
        index: 0, date: "", weekday: "", theme: "自由活动",
        weather: proto.weather || "",
        tmin: proto.tmin == null ? null : proto.tmin,
        tmax: proto.tmax == null ? null : proto.tmax,
        rain_prob: proto.rain_prob || 0,
        hotel_coord: proto.hotel_coord || null,
        transportation: "",           // 空 = 跟着整趟默认
        attractions: [], meals: [], notes: [], items: [], note: "",
        description: "", transport_cost: 0
      });
      renumberDays();
      S.collapsedDays = {};
    });
    toast("已加一天，点位可以拖过去");
  }

  function delDay(idx) {
    if (!hasPlan()) { return; }
    var days = S.plan.days || [];
    if (days.length <= 1) { toast("至少留一天"); return; }
    var pos = dayPos(idx);
    if (pos < 0) { return; }
    var n = (days[pos].attractions || []).length;
    edit(function () {
      days.splice(pos, 1);
      renumberDays();
      S.collapsedDays = {};
      S.sel = null;
    });
    toast("已删除 D" + idx + (n ? "，连带 " + n + " 个点位" : ""));
  }

  function moveDay(from, to) {
    if (!hasPlan()) { return; }
    var days = S.plan.days || [];
    var a = dayPos(from), b = dayPos(to);
    if (a < 0 || b < 0 || a === b) { return; }
    edit(function () {
      var block = days.splice(a, 1)[0];
      days.splice(b, 0, block);
      renumberDays();
      S.collapsedDays = {};
      S.sel = null;
    });
    toast("天数顺序已调整");
  }

  /* ---------------- 每日备注（备注本身就是一行，见 editNoteRow） ---------------- */

  /* ---------------- 多选批量 ---------------- */
  function pickNames() {
    return Object.keys(S.multi.pick).filter(function (k) { return k.charAt(0) === "p"; })
      .map(function (k) { return k.slice(1); });
  }

  function pickSpots() {
    var out = [];
    Object.keys(S.multi.pick).forEach(function (k) {
      if (k.charAt(0) !== "s") { return; }
      var parts = k.slice(1).split(":");
      var day = dayOf(parts[0]);
      var i = +parts[1];
      if (day && (day.attractions || [])[i]) {
        out.push({ day: +parts[0], idx: i, name: day.attractions[i].name, a: day.attractions[i] });
      }
    });
    return out;
  }

  function renderBulks() {
    var poolOn = S.multi.on && S.multi.side === "pool";
    var daysOn = S.multi.on && S.multi.side === "days";
    var pb = $("pool-bulk"), db = $("days-bulk");
    if (pb) {
      pb.hidden = !poolOn;
      if (poolOn) {
        var names = pickNames();
        pb.innerHTML = "<b>" + names.length + "</b><span>个已选</span><span class=\"grow\"></span>" +
          '<button class="done" data-bulk="add"' + (names.length ? "" : " disabled") + ">加入…</button>" +
          '<button data-bulk="remove"' + (names.length ? "" : " disabled") + ">移出行程</button>" +
          '<button data-bulk="exit">退出</button>';
      }
    }
    if (db) {
      db.hidden = !daysOn;
      if (daysOn) {
        var spots = pickSpots();
        db.innerHTML = "<b>" + spots.length + "</b><span>个已选</span><span class=\"grow\"></span>" +
          '<button data-bulk="move"' + (spots.length ? "" : " disabled") + ">移到…</button>" +
          '<button class="danger" data-bulk="del"' + (spots.length ? "" : " disabled") + ">删除</button>" +
          '<button data-bulk="exit">退出</button>';
      }
    }
  }

  function resetMulti() {
    S.multi = { on: false, side: null, pick: {} };
    document.body.classList.remove("multi");
    var dm = $("btn-day-mode"), pm = $("btn-pool-mode");
    if (dm) { dm.classList.remove("on"); }
    if (pm) { pm.classList.remove("on"); }
    renderDays();
    renderPool();
    renderBulks();
  }

  function toggleMulti(side) {
    if (S.multi.on && S.multi.side === side) {
      S.multi = { on: false, side: null, pick: {} };
    } else {
      S.multi = { on: true, side: side, pick: {} };
    }
    document.body.classList.toggle("multi", S.multi.on);
    $("btn-day-mode").classList.toggle("on", S.multi.on && S.multi.side === "days");
    $("btn-pool-mode").classList.toggle("on", S.multi.on && S.multi.side === "pool");
    if (S.multi.on) {
      toast(side === "pool" ? "点地点多选，底部批量加入或移出" : "点点位多选，底部批量删除或移动");
    }
    renderDays();
    renderPool();
    renderBulks();
  }

  function togglePick(key) {
    if (S.multi.pick[key]) { delete S.multi.pick[key]; } else { S.multi.pick[key] = 1; }
    S.sel = null;
    renderDays();
    renderPool();
    renderBulks();
  }

  function addManyToDay(names, dayIdx) {
    var day = dayOf(dayIdx);
    if (!day || !names.length) { return; }
    var added = 0;
    edit(function () {
      names.forEach(function (name) {
        var p = S.pool.filter(function (x) { return x.name === name; })[0];
        if (!p) { return; }
        if ((day.attractions || []).some(function (a) { return a.name === name; })) { return; }
        day.attractions.push(poiToSpot(p, day));
        added += 1;
      });
    });
    toast(added ? "已加到 D" + dayIdx + "，正在重算时刻" : "这些地点本来就在 D" + dayIdx);
  }

  function removeManyFromPlan(names) {
    if (!names.length) { return; }
    var removed = 0;
    edit(function () {
      (S.plan.days || []).forEach(function (d) {
        var keep = [];
        (d.attractions || []).forEach(function (a) {
          if (names.indexOf(a.name) >= 0) { removed += 1; return; }
          keep.push(a);
        });
        d.attractions = keep;
        syncArrays(d);
      });
      S.sel = null;
    });
    toast(removed ? "已从行程移出 " + removed + " 个" : "这些地点本来就不在行程里");
  }

  function delManySpots(spots) {
    if (!spots.length) { return; }
    edit(function () {
      var byDay = {};
      spots.forEach(function (s) { (byDay[s.day] = byDay[s.day] || []).push(s.idx); });
      Object.keys(byDay).forEach(function (k) {
        var day = dayOf(k);
        if (!day) { return; }
        byDay[k].sort(function (a, b) { return b - a; }).forEach(function (i) {
          day.attractions.splice(i, 1);
        });
        syncArrays(day);
      });
      S.sel = null;
    });
    toast("已删除 " + spots.length + " 个点位");
  }

  function moveManySpots(spots, toDay) {
    var dst = dayOf(toDay);
    if (!dst || !spots.length) { return; }
    edit(function () {
      var byDay = {};
      spots.forEach(function (s) {
        if (s.day === +toDay) { return; }
        (byDay[s.day] = byDay[s.day] || []).push(s.idx);
      });
      var moved = [];
      Object.keys(byDay).forEach(function (k) {
        var day = dayOf(k);
        if (!day) { return; }
        // 同一天里从后往前删，否则后面的下标会错位
        byDay[k].sort(function (a, b) { return b - a; }).forEach(function (i) {
          var item = day.attractions.splice(i, 1)[0];
          if (item) { moved.push(item); }
        });
        syncArrays(day);
      });
      moved.forEach(function (a) { a.seq = dayRows(dst).length; dst.attractions.push(a); });
      syncArrays(dst);
      S.sel = null;
    });
    toast("已移到 D" + toDay);
  }

  /* 拖拽统一用 pointer 事件：比 HTML5 drag-and-drop 可靠（不会因为没设 dataTransfer 被静默取消），
     也方便自动化测试。触屏不启用，靠 ⋯ 菜单兜底，避免和列表滚动抢手势。 */
  function initDrag() {
    var body = $("days-body");
    var plist = $("places-list");

    function grab(e, kind, payload, el) {
      if (e.pointerType === "touch") { return; }
      if (e.button !== 0) { return; }
      if (e.target.closest("button")) { return; }
      S.press = { kind: kind, payload: payload, el: el, x: e.clientX, y: e.clientY, moved: false };
    }

    body.addEventListener("pointerdown", function (e) {
      if (S.multi.on) { return; }
      var head = e.target.closest(".day-h");
      if (head) { grab(e, "day", { from: +head.dataset.dayhead }, head.closest(".day")); return; }
      var bk = e.target.closest("[data-bk]");
      if (bk) { grab(e, "booking", { id: bk.dataset.bk }, bk); return; }
      var row = e.target.closest("[data-seq]");
      if (row) { grab(e, "row", { d: +row.dataset.day, seq: +row.dataset.seq }, row); }
    });

    plist.addEventListener("pointerdown", function (e) {
      if (S.multi.on) { return; }
      var row = e.target.closest(".prow");
      if (row) { grab(e, "place", { name: row.dataset.name }, row); }
    });

    function clearMarks() {
      document.body.classList.remove("dragging-now");
      $$(".spot, .day, .trip-leg").forEach(function (el) { el.classList.remove("dragging", "drop-line"); });
      $$(".items").forEach(function (l) { l.classList.remove("over"); });
    }

    document.addEventListener("pointermove", function (e) {
      var p = S.press;
      if (!p) { return; }
      if (!p.moved) {
        if (Math.abs(e.clientX - p.x) < 7 && Math.abs(e.clientY - p.y) < 7) { return; }
        p.moved = true;
        document.body.classList.add("dragging-now");
        if (p.el) { p.el.classList.add("dragging"); }
      }
      e.preventDefault();
      // 拖到列表上下边缘时自动滚动，不然看不到的目标天根本拖不过去
      if (p.kind !== "place") {
        var pb = $("days-body");
        var rb = pb.getBoundingClientRect();
        if (e.clientY < rb.top + 52) { pb.scrollTop -= 14; }
        else if (e.clientY > rb.bottom - 52) { pb.scrollTop += 14; }
      }
      var under = document.elementFromPoint(e.clientX, e.clientY);
      if (!under) { return; }
      if (p.kind === "day") {
        var t = under.closest(".day");
        $$(".day").forEach(function (el) {
          el.classList.toggle("drop-line", !!t && el === t && +el.dataset.day !== p.payload.from);
        });
      } else {
        var list = under.closest(".items");
        $$(".items").forEach(function (l) { l.classList.toggle("over", !!list && l === list); });
      }
    });

    document.addEventListener("pointerup", function (e) {
      var p = S.press;
      S.press = null;
      if (!p) { return; }
      var moved = p.moved;
      clearMarks();
      if (!moved) { return; }
      S.justDragged = true;
      setTimeout(function () { S.justDragged = false; }, 90);
      var under = document.elementFromPoint(e.clientX, e.clientY);
      if (!under) { return; }

      if (p.kind === "booking") {
        var tc = under.closest(".day");
        if (tc) { moveBooking(p.payload.id, +tc.dataset.day); }
        return;
      }

      if (p.kind === "day") {
        var t = under.closest(".day");
        if (t && +t.dataset.day !== p.payload.from) { moveDay(p.payload.from, +t.dataset.day); }
        return;
      }
      var list = under.closest(".items");
      if (!list) { return; }
      var toDay = +list.dataset.drop;
      if (p.kind === "row") { moveRow(p.payload.d, p.payload.seq, toDay, dropSeq(list, e.clientY)); }
      else if (p.kind === "place") { addToDay(p.payload.name, toDay); }
    });

    document.addEventListener("pointercancel", function () { S.press = null; clearMarks(); });
  }

  /* 落点在第几行：行本身带 seq，落点就是它的 seq；掉在最后加号上就是末尾 */
  function dropSeq(list, y) {
    var cards = $$("[data-seq]", list);
    for (var i = 0; i < cards.length; i++) {
      var r = cards[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) { return +cards[i].dataset.seq; }
    }
    return cards.length;
  }

  /* ---------------- 菜单与浮层 ---------------- */
  var openMenu = null;

  function closeMenu() {
    if (openMenu) { openMenu.remove(); openMenu = null; }
  }

  function menu(anchor, items, onPick) {
    // 同一个按钮再点一次 = 收起，而不是原地重开
    if (openMenu && openMenu._anchor === anchor) { closeMenu(); return; }
    closeMenu();
    var el = document.createElement("div");
    el.className = "ctx";
    el.innerHTML = items.map(function (it, i) {
      if (it.sep) { return '<i class="ctx-sep"></i>'; }
      return '<button data-i="' + i + '"' + (it.danger ? ' class="danger"' : "") + ">" + escapeHtml(it.label) + "</button>";
    }).join("");
    document.body.appendChild(el);
    var r = anchor.getBoundingClientRect();
    var w = el.offsetWidth || 140, h = el.offsetHeight || 120;
    var left = Math.min(r.left, window.innerWidth - w - 10);
    var top = Math.min(r.bottom + 4, window.innerHeight - h - 10);
    el.style.left = Math.max(8, left) + "px";
    el.style.top = Math.max(8, top) + "px";
    openMenu = el;
    el._anchor = anchor;
    el.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (!b) { return; }
      closeMenu();
      onPick(+b.dataset.i);
    });
    setTimeout(function () {
      document.addEventListener("mousedown", function onDoc(ev) {
        if (openMenu !== el) { document.removeEventListener("mousedown", onDoc, true); return; }
        // 点的是打开它的那个按钮：交给按钮自己的 click 去「收起」，这里别先关掉
        if (el._anchor && el._anchor.contains(ev.target)) { return; }
        if (!el.contains(ev.target)) {
          document.removeEventListener("mousedown", onDoc, true);
          closeMenu();
        }
      }, true);
    }, 0);
  }

  function dayMenu(anchor, idx) {
    var d = dayOf(idx);
    if (!d) { return; }
    var days = S.plan.days || [];
    var pos = dayPos(idx);
    var items = [
      { label: "这天有 " + (d.attractions || []).length + " 个点" },
      { label: "在后面加一天", act: "add" },
      { label: "上移一天", act: "up" },
      { label: "下移一天", act: "down" },
      { label: "清空这天", act: "clear", danger: true },
      { label: "删除这天", act: "del", danger: true }
    ];
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.act === "add") { addDay(idx); return; }
      if (it.act === "up" && pos > 0) { moveDay(idx, days[pos - 1].index); return; }
      if (it.act === "down" && pos < days.length - 1) { moveDay(idx, days[pos + 1].index); return; }
      if (it.act === "clear") {
        edit(function () { d.attractions = []; d.meals = []; S.sel = null; });
        return;
      }
      if (it.act === "del") { delDay(idx); }
    });
  }

  /* 行菜单：点位 / 餐 / 备注共用，只是条目不同 */
  function rowMenu(anchor, dayIdx, seq) {
    var day = dayOf(dayIdx);
    var row = rowAt(dayIdx, seq);
    if (!day || !row) { return; }
    var total = dayRows(day).length;
    var items = [
      { label: "上移", act: "up", off: seq === 0 },
      { label: "下移", act: "down", off: seq >= total - 1 }
    ];
    if (row.k === "n") {
      items.push({ label: "编辑备注", act: "edit" });
      items.push({ label: "删除备注", act: "del", danger: true });
    } else {
      items.push({ label: row.k === "m" || row.it.poi_id ? "看详情" : "换一家", act: "info" });
      if (row.k === "m") {
        items.push({ label: "换一家", act: "swap" });
        items.push({ label: "在地图上定位", act: "focus" });
      }
      (S.plan.days || []).forEach(function (d) {
        if (d.index !== +dayIdx) { items.push({ label: "移到 D" + d.index, act: "day", to: d.index }); }
      });
      items.push({ label: "删除", act: "del", danger: true });
    }
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.act === "up") { nudgeRow(dayIdx, seq, -1); return; }
      if (it.act === "down") { nudgeRow(dayIdx, seq, 1); return; }
      if (it.act === "info") { openRowDetail(dayIdx, seq); return; }
      if (it.act === "swap") { openMealSwap(dayIdx, seq); return; }
      if (it.act === "focus") { focusRow(dayIdx, seq); return; }
      if (it.act === "edit") { editNoteRow(dayIdx, seq); return; }
      if (it.act === "day") { moveRow(dayIdx, seq, it.to, 999); return; }
      if (it.act === "del") { delRow(dayIdx, seq); }
    });
  }

  /* 点那截通勤，只改这一段的出行方式；不点就跟着当天的默认走 */
  function legMenu(anchor, dayIdx, seq) {
    var day = dayOf(dayIdx);
    var row = rowAt(dayIdx, seq);
    if (!day || !row || row.k !== "a") { return; }
    var cur = legMode(row.it, day);
    var ownDay = !!(day.transportation || "").trim();
    var items = LOCAL_MODES.map(function (m) {
      return { label: m + (cur === m ? "  ✓" : ""), act: "set", mode: m };
    });
    items.push({ sep: true });
    items.push({
      label: ownDay ? "跟随 D" + day.index + "（" + dayMode(day) + "）"
                    : "跟随整趟（" + tripMode() + "）",
      act: "clear"
    });
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.sep || !it.act) { return; }
      edit(function () {
        if (it.act === "set") { row.it.transit_manual = it.mode; }
        else { delete row.it.transit_manual; }
      }, true);
    });
  }

  /* 酒店往返段的方式：一天一个值，两段共用（早上出门和晚上回酒店通常一样） */
  function hotelLegMenu(anchor, dayIdx) {
    var day = dayOf(dayIdx);
    if (!day || !day.hotel_leg) { return; }
    var own = (day.hotel_mode || "").trim();
    var cur = own || dayMode(day);
    var items = LOCAL_MODES.map(function (m) {
      return { label: m + (cur === m ? "  ✓" : ""), act: "set", mode: m };
    });
    items.push({ sep: true });
    items.push({ label: "跟随当天（" + dayMode(day) + "）", act: "clear" });
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.sep || !it.act) { return; }
      edit(function () {
        if (it.act === "set") { day.hotel_mode = it.mode; }
        else { delete day.hotel_mode; }
      }, true);
    });
  }

  function openRowDetail(dayIdx, seq) {
    var row = rowAt(dayIdx, seq);
    if (!row) { return; }
    if (row.k === "n") { editNoteRow(dayIdx, seq); return; }
    if (row.it.poi_id || row.k === "m") { openPlaceDetail(spotAsPoi(row.it)); return; }
    if (row.it.lng != null && S.map) { S.map.setView([row.it.lat, row.it.lng], 16); return; }
    toast("这个点位没有坐标");
  }

  function focusRow(dayIdx, seq) {
    var row = rowAt(dayIdx, seq);
    if (row && row.it.lng != null && S.map) { S.map.setView([row.it.lat, row.it.lng], 16); }
    else { toast("这家没有坐标，换一家试试"); }
  }

  function delRow(dayIdx, seq) {
    var day = dayOf(dayIdx);
    var row = rowAt(dayIdx, seq);
    if (!day || !row) { return; }
    edit(function () {
      var key = row.k === "a" ? "attractions" : row.k === "m" ? "meals" : "notes";
      var arr = day[key] || [];
      var at = arr.indexOf(row.it);
      if (at >= 0) { arr.splice(at, 1); }
      syncArrays(day);
      S.sel = null;
    });
  }

  /* 备注行：点行或铅笔就地改，跟其它行同一套壳子 */
  function editNoteRow(dayIdx, seq) {
    var day = dayOf(dayIdx);
    var row = rowAt(dayIdx, seq);
    if (!day || !row || row.k !== "n") { return; }
    var el = document.querySelector('#days-body [data-day="' + dayIdx + '"][data-seq="' + seq + '"] .row-name');
    if (!el) { return; }
    var ta = document.createElement("textarea");
    ta.className = "day-note-edit";
    ta.value = row.it.text || "";
    ta.placeholder = "写一句备注，比如「这天留给朋友聚会」";
    el.replaceWith(ta);
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    var done = false;

    function drop() {
      var arr = day.notes || [];
      var at = arr.indexOf(row.it);
      if (at >= 0) { arr.splice(at, 1); }
      syncArrays(day);
    }

    function commit(save) {
      if (done) { return; }
      done = true;
      var v = ta.value.trim();
      if (!save || !v) { drop(); renderDays(); return; }
      if (v === (row.it.text || "")) { renderDays(); return; }
      edit(function () { row.it.text = v; });
    }
    ta.addEventListener("blur", function () { commit(true); });
    ta.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); done = true; renderDays(); return; }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ta.blur(); }
    });
  }

  function addNote(dayIdx) {
    var day = dayOf(dayIdx);
    if (!day) { return; }
    day.notes = day.notes || [];
    var seq = dayRows(day).length;
    day.notes.push({ text: "", seq: seq });
    renderDays();
    editNoteRow(dayIdx, seq);
  }


  /* 高德 tag 里混着「堂食」「大排档」这类非菜品标签，展示前先筛掉 */
  var TAG_NOISE = ["堂食", "外卖", "大排档", "停车", "免费停车", "收费停车", "wifi", "WiFi",
    "可刷卡", "现金", "扫码点餐", "包间", "露天", "24小时", "深夜营业", "素菜", "清真",
    "有包厢", "可停车", "小吃快餐"];

  function dishTags(tags) {
    return (tags || []).filter(function (t) {
      return t && TAG_NOISE.indexOf(t) < 0 && t.length <= 12;
    }).slice(0, 10);
  }

  function isDining(poi) {
    var txt = (poi.type || "") + " " + (poi.keytag || "") + " " + (poi.name || "");
    return /餐饮|美食|咖啡|茶|酒楼|餐厅|小吃|火锅|烧烤|面馆|饭店/.test(txt);
  }

  /* 图片灯箱：点缩略图或大图进来，左右翻、Esc 关 */
  function openLightbox(photos, startIdx) {
    if (!photos || !photos.length) { return; }
    var i = Math.max(0, Math.min(startIdx || 0, photos.length - 1));
    var old = $("lightbox");
    if (old) { old.remove(); }

    var el = document.createElement("div");
    el.className = "lb";
    el.id = "lightbox";
    el.innerHTML = '<button class="lb-x" aria-label="关闭">✕</button>' +
      (photos.length > 1 ? '<button class="lb-nav prev" aria-label="上一张">‹</button>' +
        '<button class="lb-nav next" aria-label="下一张">›</button>' : "") +
      '<img class="lb-img" alt="">' +
      (photos.length > 1 ? '<div class="lb-count"></div>' : "");
    document.body.appendChild(el);
    var img = el.querySelector(".lb-img");
    var count = el.querySelector(".lb-count");

    function show(n) {
      i = (n + photos.length) % photos.length;
      img.src = photos[i];
      if (count) { count.textContent = (i + 1) + " / " + photos.length; }
    }
    show(i);

    el.addEventListener("click", function (e) {
      if (e.target.closest(".lb-x") || e.target === el) { el.remove(); return; }
      if (e.target.closest(".prev")) { show(i - 1); return; }
      if (e.target.closest(".next")) { show(i + 1); }
    });
    el.tabIndex = -1;
    el.focus();
    el.addEventListener("keydown", function (e) {
      // 必须拦住冒泡：document 上也有一层 Esc，会把灯箱和详情浮层一起关掉
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); el.remove(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); show(i - 1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); show(i + 1); }
    });
    return el;
  }

  /* ---------------- 换一家餐厅 ---------------- */
  /* seq 是行在当天里的位置；餐的数组下标会随拖动变，所以入口一律按 seq 找 */
  function openMealSwap(dayIdx, seq) {
    var day = dayOf(dayIdx);
    var row = rowAt(dayIdx, seq);
    if (!day || !row || row.k !== "m") { return; }
    var meal = row.it;
    var first = (day.attractions || []).filter(function (a) { return a.lng != null; })[0] || {};
    var mask = sheet("换一家 · " + (meal.slot || "用餐"), '<div class="bk">' +
      '<p class="bk-hint">现在是 <b>' + escapeHtml(meal.name || "未定") + "</b>" +
        (meal.cost ? "（人均 ¥" + meal.cost + "）" : "") +
        "。下面是当天附近能选的餐厅，点一家就替换。</p>" +
      '<div class="searchrow"><label class="search">' +
        '<input id="meal-q" placeholder="换个关键词，比如 闽菜 / 面线糊" value="餐厅"></label>' +
        '<button class="bk-go" id="meal-go">搜</button></div>' +
      '<div class="bk-results" id="meal-results"><div class="list-hint">正在搜附近餐厅…</div></div>' +
      "</div>");
    var results = mask.querySelector("#meal-results");
    var q = mask.querySelector("#meal-q");

    function go() {
      var kw = (q.value || "餐厅").trim() || "餐厅";
      results.innerHTML = '<div class="list-hint">正在搜…</div>';
      var args = { city: S.plan.destination, keywords: kw, limit: 20 };
      if (first.lng != null) { args.near_lng = first.lng; args.near_lat = first.lat; args.radius_m = 4000; }
      api("/api/mcp", { method: "POST", body: {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "poi.search_places", arguments: args }
      } }).then(function (r) {
        var items = ((r.result || {}).structuredContent || {}).items || [];
        if (!items.length) { results.innerHTML = '<div class="list-hint">没搜到，换个词试试。</div>'; return; }
        results.innerHTML = items.map(function (p, i) {
          var photo = (p.photos || [])[0];
          var thumb = photo
            ? '<img class="meal-th" src="' + escapeHtml(photo) + '" alt="" loading="lazy">'
            : '<span class="meal-th ph">' + escapeHtml((p.name || "?").slice(0, 1)) + "</span>";
          return '<button class="bk-row meal-opt" data-i="' + i + '">' + thumb +
            '<span class="meal-main"><b>' + escapeHtml(p.name) + "</b>" +
            "<small>" + escapeHtml(((p.type || "").split(";").pop()) || "餐厅") +
            (p.cost ? " · 人均 ¥" + p.cost : "") +
            (p.address ? " · " + escapeHtml(p.address) : "") + "</small></span>" +
            (p.rating ? '<span class="rating">★' + p.rating + "</span>" : "") + "</button>";
        }).join("");
        mask._items = items;
      }).catch(function (e) {
        results.innerHTML = '<div class="list-hint">搜索失败：' + escapeHtml(e.message) + "</div>";
      });
    }

    mask.querySelector("#meal-go").addEventListener("click", go);
    q.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); go(); } });

    results.addEventListener("click", function (e) {
      var row = e.target.closest(".meal-opt");
      if (!row) { return; }
      var p = (mask._items || [])[+row.dataset.i];
      if (!p) { return; }
      edit(function () {
        var m = meal;
        m.name = p.name;
        m.poi_id = p.id || "";
        m.lng = p.lng; m.lat = p.lat;
        m.address = p.address || "";
        m.photos = (p.photos || []).slice(0, 3);
        m.rating = p.rating;
        if (p.cost) { m.cost = Math.round(Number(p.cost)); }
      });
      mask.remove();
      toast((meal.slot || "这餐") + "换成了「" + p.name + "」");
    });

    go();
  }

  function openPlaceDetail(p) {
    if (!p) { return; }
    var mask = sheet("地点详情", '<div class="list-hint">读取详情…</div>');
    var box = mask.querySelector(".sheet-body");
    var state = { d: {}, photos: [], idx: 0 };

    function galleryHtml() {
      var ps = state.photos;
      if (!ps.length) { return ""; }
      var thumbs = ps.length > 1
        ? '<div class="pd-thumbs">' + ps.map(function (u, i) {
            return '<button class="pd-thumb' + (i === 0 ? " on" : "") + '" data-lb="' + i + '">' +
              '<img src="' + escapeHtml(u) + '" alt="" loading="lazy"></button>';
          }).join("") + "</div>"
        : "";
      return '<div class="pd-gal">' +
        '<button class="pd-main" data-lb="0" aria-label="放大查看">' +
        '<img src="' + escapeHtml(ps[0]) + '" alt="">' +
        (ps.length > 1 ? '<span class="pd-count">1 / ' + ps.length + "</span>" : "") +
        '<span class="pd-zoom">点击放大</span></button>' + thumbs + "</div>";
    }

    function paint() {
      var d = state.d;
      var poi = d.name ? d : p;
      var dining = isDining(poi);
      var dishes = dining ? dishTags(d.tags) : dishTags(d.tags).slice(0, 6);
      var open = d.open_week || d.open_time || p.open_time || "未取到";
      var phone = d.tel || p.tel || "";
      var category = d.keytag || catOf(poi);
      var days = (S.plan.days || []).map(function (dd) {
        return '<button class="ghost" data-pdday="' + dd.index + '">加入 D' + dd.index + "</button>";
      }).join("");

      var scoreBits = [];
      if (poi.rating) { scoreBits.push('<span class="pd-star">★ ' + poi.rating + "</span>"); }
      if (d.cost || p.cost) { scoreBits.push('<span>人均 ¥' + (d.cost || p.cost) + "</span>"); }
      if (category) { scoreBits.push("<span>" + escapeHtml(category) + "</span>"); }

      box.innerHTML = '<div class="pd">' + galleryHtml() +
        '<div class="pd-head"><b>' + escapeHtml(poi.name) + "</b>" +
        (scoreBits.length ? '<div class="pd-score">' + scoreBits.join('<i class="dot">·</i>') + "</div>" : "") +
        "</div>" +
        '<div class="pd-row"><span>地址</span><b>' + escapeHtml(d.address || p.address || "未取到") + "</b></div>" +
        '<div class="pd-row"><span>营业</span><b>' + escapeHtml(open) + "</b></div>" +
        (phone ? '<div class="pd-row"><span>电话</span><b>' + escapeHtml(phone) + "</b></div>" : "") +
        (dishes.length ? '<div class="pd-sec"><h5>' + (dining ? "食客常点" : "常见标签") + "</h5>" +
          '<div class="pd-chips">' + dishes.map(function (t) {
            return '<span class="pd-chip">' + escapeHtml(t) + "</span>";
          }).join("") + "</div></div>" : "") +
        '<div class="pd-acts">' + days +
        '<button class="primary" data-pdmap="1">在地图上看</button>' +
        (poi.id ? '<a class="ghost pd-link" href="https://www.amap.com/detail/' +
          encodeURIComponent(poi.id) + '" target="_blank" rel="noopener">看真实评价 ↗</a>' : "") +
        "</div></div>";
      bindGallery();
    }

    function bindGallery() {
      var roots = [box].filter(Boolean);
      roots.forEach(function (root) {
        root.querySelectorAll("[data-lb]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var i = +btn.dataset.lb;
            state.idx = i;
            var main = box.querySelector(".pd-main img");
            var live = box.querySelector(".pd-main");
            if (live && btn.classList.contains("pd-thumb")) {
              if (main) { main.src = state.photos[i]; }
              var c = box.querySelector(".pd-count");
              if (c) { c.textContent = (i + 1) + " / " + state.photos.length; }
              box.querySelectorAll(".pd-thumb").forEach(function (t) {
                t.classList.toggle("on", +t.dataset.lb === i);
              });
              if (live.dataset.lb !== undefined) { live.dataset.lb = String(i); }
              return;
            }
            openLightbox(state.photos, i);
          });
        });
      });
    }

    state.photos = (p.photos || []).slice();
    paint();

    if (p.id) {
      api("/api/mcp", { method: "POST", body: {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "poi.get_detail", arguments: { poi_id: p.id } }
      } }).then(function (r) {
        var d = (r.result || {}).structuredContent || {};
        if (d && d.name) {
          state.d = d;
          state.photos = (d.photos && d.photos.length) ? d.photos : state.photos;
          paint();
        }
      }).catch(function () { /* 详情取不到就用手上的字段 */ });
    }

    box.addEventListener("click", function (e) {
      var dayBtn = e.target.closest("[data-pdday]");
      if (dayBtn) {
        addToDay(p.name, +dayBtn.dataset.pdday);
        mask.remove();
        return;
      }
      if (e.target.closest("[data-pdmap]")) {
        mask.remove();
        if (p.lng != null && S.map) { S.map.setView(spotLatLng(p), 15); }
        return;
      }
    });
  }

  function placeMenu(anchor, name) {
    var p = S.pool.filter(function (x) { return x.name === name; })[0];
    var at = plannedAt(name);
    var items = [{ label: "查看详情", act: "detail" }];
    (S.plan.days || []).forEach(function (d) {
      items.push({ label: "加入 D" + d.index, act: "add", day: d.index });
    });
    items.push({ label: "在地图上看", act: "map" });
    if (at) { items.push({ label: "从行程中移除", act: "del", danger: true }); }
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.act === "detail") { openPlaceDetail(p || { name: name }); return; }
      if (it.act === "add") { addToDay(name, it.day); return; }
      if (it.act === "map") {
        if (p && p.lng != null && S.map) { S.map.setView(spotLatLng(p), 14); }
        return;
      }
      if (it.act === "del") {
        edit(function () {
          (S.plan.days || []).forEach(function (d) {
            d.attractions = (d.attractions || []).filter(function (a) { return a.name !== name; });
          });
          S.sel = null;
        });
      }
    });
  }

  function sheet(title, html, opts) {
    var mask = document.createElement("div");
    mask.className = "sheet-mask";
    mask.innerHTML = '<div class="sheet' + (opts && opts.wide ? " wide" : "") + '">' +
      '<div class="sheet-head"><b>' + escapeHtml(title) + "</b>" +
      '<button class="ph-icon sheet-x" aria-label="关闭">✕</button></div>' +
      '<div class="sheet-body">' + html + "</div></div>";
    document.body.appendChild(mask);
    mask.addEventListener("click", function (e) { if (e.target === mask) { mask.remove(); } });
    mask.querySelector(".sheet-x").addEventListener("click", function () { mask.remove(); });
    return mask;
  }

  function dayPicker(anchor, onPick) {
    var days = S.plan.days || [];
    menu(anchor, days.map(function (d) { return { label: "加入 D" + d.index }; }), function (i) {
      onPick(days[i].index);
    });
  }

  function openAddPlace(dayIdx) {
    if (!hasPlan()) { toast("先排一份行程，再加地点"); return; }
    S.addDay = dayIdx || S.addDay || (S.plan.days[0] || {}).index || 1;
    var days = S.plan.days || [];
    var chips = days.map(function (d) {
      return '<button class="daychip' + (d.index === S.addDay ? " on" : "") + '" data-day="' + d.index + '">D' + d.index + "</button>";
    }).join("");
    var mask = sheet("添加地点", '<div class="add-wrap">' +
      '<div class="daychips">' + chips + "</div>" +
      '<div class="searchrow"><label class="search"><input id="add-q" placeholder="搜地点，比如 清净寺 / 咖啡"></label>' +
      '<button class="primary add-go" id="add-go" style="width:auto;padding:0 16px">搜索</button></div>' +
      '<div class="add-results" id="add-results"><div class="list-hint">输入关键词，选一个加到行程里。</div></div>' +
      "</div>");
    var results = mask.querySelector("#add-results");
    var input = mask.querySelector("#add-q");

    mask.addEventListener("click", function (e) {
      var chip = e.target.closest("[data-day]");
      if (chip) {
        S.addDay = +chip.dataset.day;
        $$(".daychip", mask).forEach(function (c) { c.classList.toggle("on", +c.dataset.day === S.addDay); });
      }
    });

    function go() {
      var kw = input.value.trim();
      if (!kw) { return; }
      results.innerHTML = '<div class="list-hint">搜索中…</div>';
      searchPlaces(S.plan.destination, kw, 8).then(function (items) {
        if (!items.length) { results.innerHTML = '<div class="list-hint">没搜到，换个词试试。</div>'; return; }
        results.innerHTML = items.map(function (p, i) {
          return '<button class="add-row" data-i="' + i + '"><span class="avatar" style="--c:' + colorOf(p) + '">' +
            escapeHtml((p.name || "?").slice(0, 1)) + "</span><span class=\"ar-main\"><b>" + escapeHtml(p.name) + "</b>" +
            "<small>" + escapeHtml(catOf(p)) + (p.address ? " · " + escapeHtml(p.address) : "") + "</small></span>" +
            '<span class="ar-plus">＋</span></button>';
        }).join("");
        mask._items = items;
      }).catch(function (e) { results.innerHTML = '<div class="list-hint">搜索失败：' + escapeHtml(e.message) + "</div>"; });
    }

    mask.querySelector("#add-go").addEventListener("click", go);
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); go(); } });
    results.addEventListener("click", function (e) {
      var row = e.target.closest(".add-row");
      if (!row) { return; }
      var p = (mask._items || [])[+row.dataset.i];
      if (!p) { return; }
      var seen = S.pool.filter(function (x) { return x.name === p.name; });
      if (!seen.length) { S.pool.push(p); }
      addToDay(p.name, S.addDay);
      mask.remove();
    });
    setTimeout(function () { input.focus(); }, 60);
  }

  /* ---------------- 体检 / 对比 / 导出 / 分享 ---------------- */
  function needTrip() {
    if (!hasPlan()) { toast("先排一份行程"); return false; }
    if (!S.tripId) { toast("行程还没保存，稍等一下"); return false; }
    return true;
  }

  function openHealth() {
    if (!needTrip()) { return; }
    var mask = sheet("行程体检", '<div class="list-hint">正在按规则检查…</div>');
    api("/api/trips/" + S.tripId + "/check", { method: "POST", body: {} }).then(function (r) {
      mask.querySelector(".sheet-body").innerHTML = healthHtml(r);
    }).catch(function (e) {
      mask.querySelector(".sheet-body").innerHTML = '<div class="list-hint">体检失败：' + escapeHtml(e.message) + "</div>";
    });
  }

  function healthHtml(r) {
    var issues = r.issues || [];
    var warns = issues.filter(function (i) { return i.level === "warn"; });
    var sug = issues.filter(function (i) { return i.level === "suggest"; });
    var tone = r.grade === "A" ? "good" : (r.grade === "B" ? "mid" : "bad");
    var rows = issues.map(function (i) {
      return '<div class="hl-item"><em class="' + (i.level === "suggest" ? "sug" : "bad") + '">' +
        (i.level === "suggest" ? "建议" : "问题") + "</em><span>" + escapeHtml(i.message) + "</span></div>";
    }).join("");
    return '<div class="hl-top"><div class="hl-score ' + tone + '"><b>' + (r.score || 0) + "</b><span>分</span></div>" +
      '<div><div class="hl-grade">' + escapeHtml(r.grade || "—") + " 级</div><small>" +
      (warns.length ? "规则检查发现 " + warns.length + " 个确定问题" : "规则检查没发现问题") +
      (sug.length ? " · " + sug.length + " 条模型建议（不计分）" : "") + "</small></div></div>" +
      '<div class="hl-list">' + (rows || '<div class="list-hint">七条规则都过了，没发现问题。</div>') + "</div>";
  }

  function openCompare() {
    if (!hasPlan()) { toast("先排一份行程"); return; }
    var p = S.plan;
    var mask = sheet("省钱版 vs 省时版", '<div class="list-hint">同一句需求正在排两遍，大约 5 秒…</div>', { wide: true });
    api("/api/compare", { method: "POST", body: {
      destination: p.destination, days: p.days_count, budget: (p.summary || {}).budget,
      interests: p.interests, start_date: p.start_date
    } }).then(function (r) {
      var cheap = r.cheap || {}, fast = r.fast || {}, d = r.diff || {};
      var labels = { cheap: "省钱版", fast: "省时版" };
      function col(plan, key, tag, sub) {
        var s = plan.summary || {};
        var days = (plan.days || []).map(function (day) {
          var names = (day.attractions || []).map(function (a) { return a.name; }).join("、");
          return '<div class="cmp-day"><b>D' + day.index + "</b>" + escapeHtml(names || "自由活动") + "</div>";
        }).join("");
        return '<div class="cmp-col" data-pick="' + key + '" role="button" tabindex="0">' +
          '<div class="cmp-tag">' + tag + '</div><div class="cmp-total">¥' +
          (s.total_cost || 0) + '</div><div class="cmp-meta">' + sub + " · 通勤 " + transitOf(plan) +
          " 分 · " + spotsOf(plan) + " 个点</div>" + days +
          '<button class="cmp-use" data-pick="' + key + '">采用' + labels[key] + '</button></div>';
      }
      var cost = d.cost || 0, tr = d.transit_min || 0;
      var bits = [cost === 0 ? "两版花费相同" : "省时版" + (cost > 0 ? "贵 " + cost : "便宜 " + (-cost)) + " 元"];
      bits.push(tr === 0 ? "通勤相同" : "市内通勤" + (tr < 0 ? "少 " + (-tr) : "多 " + tr) + " 分钟");
      var body = mask.querySelector(".sheet-body");
      body.innerHTML = '<div class="cmp-grid">' +
        col(cheap, "cheap", "省钱版", "经济住宿 · 公交") +
        col(fast, "fast", "省时版", "舒适住宿 · 自驾") +
        '</div><div class="cmp-diff">' + escapeHtml(bits.join("，")) +
        '</div><p class="cmp-hint">点任意一列（或底部按钮）采用这套方案，主视图会立刻换过去，并标出与当前行程的差异。</p>';

      body.addEventListener("click", function (e) {
        var pick = e.target.closest("[data-pick]");
        if (!pick) { return; }
        var key = pick.dataset.pick;
        mask.remove();
        usePlan(key === "cheap" ? cheap : fast, labels[key]);
      });
      body.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" && e.key !== " ") { return; }
        var pick = e.target.closest("[data-pick]");
        if (!pick) { return; }
        e.preventDefault();
        pick.click();
      });
    }).catch(function (e) {
      mask.querySelector(".sheet-body").innerHTML = '<div class="list-hint">对比失败：' + escapeHtml(e.message) + "</div>";
    });
  }

  /* 采用对比里的某一版：写回当前行程，主视图直接换过去 */
  function usePlan(plan, label) {
    if (!plan || !plan.days) { return; }
    if (!hasPlan() || !S.tripId) {
      return api("/api/trips", { method: "POST", body: { plan: cleanPlan(plan) } })
        .then(function (r) { return loadTrip(r.id); })
        .then(function () { toast("已采用" + label); })
        .catch(function (e) { toast("采用失败：" + e.message); });
    }
    pushHist();
    setSaveState("保存中…");
    return api("/api/trips/" + S.tripId, { method: "PATCH", body: { plan: cleanPlan(plan) } })
      .then(function (r) {
        S.plan = r.plan;
        S.plan.__tripId = S.tripId;
        S.sel = null;
        S.change = { items: r.change, message: (r.diff || {}).message, at: Date.now() };
        S.lastSaved = hmNow();
        setSaveState("已保存 " + S.lastSaved);
        S.resetScroll = true;
        renderAll(true);
        toast("已采用" + label + "，左边标出了改动，可撤销");
      })
      .catch(function (e) { toast("采用失败：" + e.message); });
  }

  function transitOf(plan) {
    var n = 0;
    (plan.days || []).forEach(function (d) {
      (d.attractions || []).forEach(function (a) { n += a.transit_min || 0; });
    });
    return n;
  }

  function spotsOf(plan) {
    var n = 0;
    (plan.days || []).forEach(function (d) { n += (d.attractions || []).length; });
    return n;
  }

  function openExport(anchor) {
    if (!needTrip()) { return; }
    var items = [
      { label: "网页攻略 HTML" }, { label: "Word 攻略 docx" },
      { label: "加入手机日历 .ics" }, { label: "生成只读分享链接" }
    ];
    menu(anchor, items, function (i) {
      if (i === 0 || i === 1) {
        var fmt = i === 0 ? "html" : "docx";
        return api("/api/guide", { method: "POST", body: { plan: cleanPlan(S.plan), format: fmt } })
          .then(function (r) { window.open(r.url, "_blank"); })
          .catch(function (e) { toast("生成失败：" + e.message); });
      }
      if (i === 2) { window.location.href = "/api/trips/" + S.tripId + "/ics"; return; }
      share();
    });
  }

  function share() {
    if (!needTrip()) { return; }
    api("/api/trips/" + S.tripId + "/share", { method: "POST" }).then(function (r) {
      var url = location.origin + r.url;
      try {
        var p = navigator.clipboard.writeText(url);
        if (p && p.catch) { p.catch(function () {}); }
      } catch (e) { /* 手动复制 */ }
      prompt("只读分享链接（已尝试复制）", url);
    }).catch(function (e) { toast("生成分享链接失败：" + e.message); });
  }

  /* ---------------- 设置 ---------------- */
  function openSettings() {
    var mask = sheet("设置", '<div class="set-form">' +
      '<label>模型 API Key<input id="set-model" type="password" placeholder="留空表示不修改" autocomplete="off"></label>' +
      '<label>高德 Web 服务 Key<input id="set-amap" type="password" placeholder="留空表示不修改" autocomplete="off"></label>' +
      '<label>飞猪（FlyAI）API Key<input id="set-flyai" type="password" placeholder="留空表示不修改" autocomplete="off"></label>' +
      '<label>智能体模型名<input id="set-pi" placeholder="deepseek-v4.1-flash"></label>' +
      '<label>记忆抽取模型名<input id="set-llm" placeholder="deepseek-v4.1-flash"></label>' +
      '<div class="row"><button class="primary" id="set-save">保存</button>' +
      '<button class="ghost" id="do-logout">退出登录</button></div>' +
      "</div>");
    api("/api/settings").then(function (r) {
      mask.querySelector("#set-model").placeholder = r.model_set ? "已配置 " + r.model_key + "（留空不改）" : "还没配置";
      mask.querySelector("#set-amap").placeholder = r.amap_set ? "已配置 " + r.amap_key + "（留空不改）" : "还没配置";
      mask.querySelector("#set-flyai").placeholder = r.flyai_set ? "已配置 " + r.flyai_key + "（留空不改）" : "还没配置";
      mask.querySelector("#set-pi").value = r.pi_model || "";
      mask.querySelector("#set-llm").value = r.llm_model || "";
    }).catch(function () { /* 没登录态就留空 */ });

    mask.querySelector("#set-save").addEventListener("click", function () {
      var body = {};
      [["#set-model", "model_key"], ["#set-amap", "amap_key"], ["#set-flyai", "flyai_key"],
       ["#set-pi", "pi_model"], ["#set-llm", "llm_model"]].forEach(function (pair) {
        var v = mask.querySelector(pair[0]).value.trim();
        if (v) { body[pair[1]] = v; }
      });
      if (!Object.keys(body).length) { toast("没有要保存的内容"); return; }
      api("/api/settings", { method: "POST", body: body }).then(function () {
        toast("已保存，模型改动会在下一轮生效");
        mask.remove();
      }).catch(function (e) { toast("保存失败：" + e.message); });
    });

    mask.querySelector("#do-logout").addEventListener("click", function () {
      api("/api/logout", { method: "POST", body: {} }).then(function () { location.reload(); });
    });
  }

  /* ---------------- 抽屉 ---------------- */
  function openDrawer() {
    $("drawer-mask").hidden = false;
    loadTrips().then(function (list) {
      $("trip-list").innerHTML = list.length ? list.map(function (t) {
        return '<div class="trip-row' + (t.id === S.tripId ? " on" : "") + '" data-id="' + t.id + '">' +
          '<button class="tr-open" data-id="' + t.id + '"><b>' +
          (t.pinned ? '<i class="tr-pin" title="已置顶">▲</i>' : "") + escapeHtml(t.title) + "</b><small>" +
          escapeHtml(t.destination) + " · " + t.days_count + " 天 · " +
          escapeHtml(String(t.updated_at || "").slice(5, 16)) + "</small></button>" +
          '<button class="tr-more" data-tr="' + t.id + '" data-title="' +
          escapeHtml(t.title) + '" aria-label="管理这份行程" title="管理">⋯</button></div>';
      }).join("") : '<div class="list-hint">还没有保存过的行程。</div>';
    });
  }

  function closeDrawer() { $("drawer-mask").hidden = true; }

  /* 历史行程的管理：重命名 / 删除（删除要二次确认，行程删了没法撤销） */
  function tripMenu(anchor, id, title) {
    var rowEl = anchor.closest(".trip-row");
    var pinned = !!(rowEl && rowEl.querySelector(".tr-pin"));
    var items = [
      { label: pinned ? "取消置顶" : "置顶", act: "pin" },
      { label: "重命名", act: "rename" },
      { label: "分享", act: "share" },
      { label: "删除", act: "del", danger: true }
    ];
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.act === "pin") { pinTrip(id, pinned); return; }
      if (it.act === "rename") { renameTrip(id, title); return; }
      if (it.act === "share") { shareTrip(id, title); return; }
      if (it.act === "del") { confirmDeleteTrip(id, title); }
    });
  }

  function pinTrip(id, nowPinned) {
    api("/api/trips/" + id, { method: "PATCH", body: { pinned: nowPinned ? 0 : 1 } })
      .then(function () {
        toast(nowPinned ? "已取消置顶" : "已置顶");
        openDrawer();
      })
      .catch(function (e) { toast("操作失败：" + e.message); });
  }

  function shareTrip(id, title) {
    api("/api/trips/" + id + "/share", { method: "POST" }).then(function (r) {
      var url = location.origin + (r.url || ("/share/" + r.token));
      var mask = sheet("分享 · " + title,
        '<div class="bk"><p class="bk-hint">拿到链接的人可以看这份行程（只读，不能改）。</p>' +
        '<div class="share-row"><input id="share-url" readonly value="' + escapeHtml(url) + '">' +
        '<button class="primary" id="share-copy" style="width:auto;padding:0 14px">复制</button></div></div>');
      var input = mask.querySelector("#share-url");
      input.select();
      mask.querySelector("#share-copy").addEventListener("click", function () {
        input.select();
        try { document.execCommand("copy"); toast("链接已复制"); }
        catch (e) { toast("复制失败，手动选中复制吧"); }
      });
    }).catch(function (e) { toast("分享失败：" + e.message); });
  }

  function renameTrip(id, title) {
    var mask = sheet("重命名行程",
      '<div class="bk"><label class="field"><span>标题</span>' +
      '<input id="tr-title" value="' + escapeHtml(title) + '" maxlength="40" placeholder="比如 成都 5 天"></label>' +
      '<div class="bk-foot"><button class="primary" id="tr-save">保存</button></div></div>');
    var input = mask.querySelector("#tr-title");
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    function save() {
      var v = input.value.trim();
      if (!v) { toast("标题不能为空"); return; }
      api("/api/trips/" + id, { method: "PATCH", body: { title: v } })
        .then(function () {
          mask.remove();
          toast("已改名为「" + v + "」");
          if (id === S.tripId) { $("trip-title").textContent = v; }
          openDrawer();
        })
        .catch(function (e) { toast("改名失败：" + e.message); });
    }
    mask.querySelector("#tr-save").addEventListener("click", save);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); save(); }
    });
  }

  function confirmDeleteTrip(id, title) {
    var mask = sheet("删除行程",
      '<div class="bk"><p class="bk-hint">要删掉 <b>' + escapeHtml(title) + "</b> 吗？" +
      "行程和它的分享链接都会一起消失，删了不能撤销。</p>" +
      '<div class="bk-foot"><button class="ghost" id="tr-cancel">再想想</button>' +
      '<button class="ghost danger" id="tr-del">删除</button></div></div>');
    mask.querySelector("#tr-cancel").addEventListener("click", function () { mask.remove(); });
    mask.querySelector("#tr-del").addEventListener("click", function () {
      api("/api/trips/" + id, { method: "DELETE" })
        .then(function () {
          mask.remove();
          toast("已删除「" + title + "」");
          if (id === S.tripId) {
            // 删的是当前这份：清空界面，别让用户对着一份不存在的行程继续编辑
            S.tripId = null; S.plan = null; S.hist = []; S.sel = null;
            renderAll();
          }
          openDrawer();
        })
        .catch(function (e) { toast("删除失败：" + e.message); });
    });
  }

  /* ---------------- 胶囊对话 ---------------- */
  function showThread(on) {
    $("thread").hidden = !on;
    document.body.classList.toggle("thread-open", !!on);
    if (on) { scrollThread(); }
  }

  function addMsg(role, text) {
    var el = document.createElement("div");
    el.className = "msg " + role;
    el.textContent = text || "";
    $("thread-body").appendChild(el);
    scrollThread();
    return el;
  }

  function scrollThread() {
    var b = $("thread-body");
    b.scrollTop = b.scrollHeight;
  }

  function send() {
    if (S.busy) { return; }
    var input = $("pill-input");
    var text = input.value.trim();
    if (!text) { return; }
    input.value = "";
    input.style.height = "auto";
    S.busy = true;
    $("pill-send").disabled = true;
    $("pill-agent").classList.add("thinking");
    showThread(true);
    addMsg("user", text);
    setStatus("正在理解…");

    flushSave().then(function () {
      return fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ message: text, trip_id: S.tripId, session_id: S.sessionId })
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            var msg = t;
            try { msg = JSON.parse(t).error || t; } catch (e) { /* 原样 */ }
            throw new Error(msg || ("HTTP " + res.status));
          });
        }
        return readSSE(res);
      });
    }).catch(function (e) {
      setStatus("出错了");
      addMsg("bot", "这一轮没成功：" + e.message);
    }).then(function () {
      S.busy = false;
      $("pill-send").disabled = false;
      $("pill-agent").classList.remove("thinking");
      if (!$("pill-status").textContent) { setStatus(""); }
    });
  }

  function readSSE(res) {
    var reader = res.body.getReader();
    var dec = new TextDecoder("utf-8");
    var buf = "";
    var bot = null;
    var sawDone = false;

    function handle(ev) {
      if (ev.t === "hello") { S.sessionId = ev.session_id; return; }
      if (ev.t === "stage") { setStatus(ev.v); return; }
      if (ev.t === "tool") {
        setStatus(ev.phase === "start" ? "正在" + ev.name + "…" : "完成 " + ev.name);
        return;
      }
      if (ev.t === "delta") {
        if (!bot) { bot = addMsg("bot", ""); }
        bot.textContent += ev.v || "";
        scrollThread();
        return;
      }
      if (ev.t === "done") { sawDone = true; onDone(ev.result, bot); return; }
      if (ev.t === "error") { setStatus("出错了"); addMsg("bot", ev.message || "出错了"); }
    }

    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { return; }
        buf += dec.decode(r.value, { stream: true });
        var parts = buf.split("\n\n");
        buf = parts.pop();
        parts.forEach(function (chunk) {
          var line = chunk.trim();
          if (line.indexOf("data: ") !== 0) { return; }
          try { handle(JSON.parse(line.slice(6))); } catch (e) { /* 半截包 */ }
        });
        return pump();
      });
    }
    return pump().then(function () {
      if (!sawDone) { setStatus("连接中断，刷新一下再试"); }
    });
  }

  function onDone(result, bot) {
    if (!result || typeof result !== "object") { return; }
    if (result.trip) {
      applyTrip(result.trip);
    } else if (!bot && result.reply) {
      addMsg("bot", result.reply);
    }
    if (bot && result.reply) {
      bot.classList.add("rich");
      bot.innerHTML = mdToHtml(result.reply);
    }
    if (result.trip) {
      var c = result.trip.change && result.trip.change.counts || {};
      var total = (c.added || 0) + (c.removed || 0) + (c.moved || 0) + (c.retimed || 0);
      if (result.trip.created) {
        setStatus("行程已生成，可以直接改");
      } else {
        setStatus(total ? "改好了：" + total + " 处变动，已在左边标出" : "已更新行程");
      }
    } else {
      setStatus("回复完成");
    }
  }

  /* 轻量 Markdown：先转义再拼标签，只认加粗、行内代码、列表和换行 */
  function mdToHtml(text) {
    var s = escapeHtml(text || "");
    s = s.replace(/^#{2,4}\s*(.+)$/gm, "<b>$1</b>");
    s = s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/^\s*[-*]\s+(.+)$/gm, "· $1");
    return s.replace(/\n/g, "<br>");
  }

  function applyTrip(t) {
    if (S.plan) {
      S.hist.push(clone(S.plan));
      if (S.hist.length > 20) { S.hist.shift(); }
    }
    S.tripId = t.id;
    S.plan = t.plan || {};
    S.plan.__tripId = t.id;
    S.change = t.change ? { items: t.change, message: t.message, skipped: t.skipped || [], at: Date.now() } : null;
    S.lastSaved = String(t.saved_at || "").slice(11, 16) || hmNow();
    setSaveState("已保存 " + S.lastSaved);
    S.hist = S.hist.slice(-20);
    S.sel = null;
    S.resetScroll = true;
    renderAll(true);
    if (S.poolCity !== S.plan.destination || !S.pool.length) { loadPool(); }
  }

  /* ---------------- 布局：面板浮在地图上 ----------------
     地图是铺满的背景层，宽度永远不随面板变化；收起只改面板自己的 width。
     所以既不需要 invalidateSize，也不会重排瓦片——看不出任何位移。 */
  function applyLayout() {
    var l = S.lc ? 0 : Math.round(S.wLeft);
    var r = S.rc ? 0 : Math.round(S.wRight);
    var pl = $("panel-days"), pr = $("panel-places");
    pl.style.width = l + "px";
    pr.style.width = r + "px";
    pl.classList.toggle("collapsed", !!S.lc);
    pr.classList.toggle("collapsed", !!S.rc);

    // 打开时是一枚外露 28px 的「耳朵」；收起后退回距边 10px 变成方块
    var tl = $("tab-left"), tr = $("tab-right");
    tl.style.left = (S.lc ? 10 : l) + "px";
    tr.style.right = (S.rc ? 10 : r) + "px";
    tl.classList.toggle("stowed", !!S.lc);
    tr.classList.toggle("stowed", !!S.rc);
    tl.title = S.lc ? "展开行程栏" : "收起行程栏";
    tr.title = S.rc ? "展开地点栏" : "收起地点栏";
    tl.setAttribute("aria-expanded", S.lc ? "false" : "true");
    tr.setAttribute("aria-expanded", S.rc ? "false" : "true");

    placeDock();
  }

  /* 胶囊与图例跟着「地图可见区域」居中，而不是整个窗口 */
  function mapSpan() {
    var stageW = $("stage").clientWidth || window.innerWidth;
    var left = S.lc ? 8 : 8 + Math.round(S.wLeft);
    var right = S.rc ? 8 : 8 + Math.round(S.wRight);
    return { w: stageW, left: left, right: right, room: Math.max(180, stageW - left - right) };
  }

  function placeDock() {
    // 整趟行程的开关贴着「地图可见区域」的右下角，不躲到右栏底下
    var ctl = $("map-trip-ctl");
    if (ctl) {
      var rr = (S.rc ? 14 : 14 + Math.round(S.wRight) + 12) + "px";
      ctl.style.right = rr;
      var card = $("trip-card");
      if (card) { card.style.right = rr; }   // 卡片贴在开关正上方
    }
    // 胶囊固定在窗口正中：面板怎么开合都不动它，这是用户明确要的
    var dock = $("pill-dock");
    if (dock) {
      dock.style.left = "50%";
      dock.style.width = "";
    }
    // 图例也定在窗口正中：和胶囊一样，面板开合都不动它
    var legend = $("map-legend");
    if (legend) { legend.style.left = "50%"; }
  }

  function toggleCollapse(side) {
    if (side === "left") { S.lc = !S.lc; } else { S.rc = !S.rc; }
    try {
      localStorage.setItem("zx-lc", S.lc ? "1" : "0");
      localStorage.setItem("zx-rc", S.rc ? "1" : "0");
    } catch (e) { /* 隐私模式 */ }
    applyLayout();
  }

  function initSplitter() {
    var stage = $("stage");
    try {
      S.wLeft = parseFloat(localStorage.getItem("zx-w-left")) || 344;
      S.wRight = parseFloat(localStorage.getItem("zx-w-right")) || 320;
      S.lc = localStorage.getItem("zx-lc") === "1";
      S.rc = localStorage.getItem("zx-rc") === "1";
    } catch (e) { /* 隐私模式 */ }
    applyLayout();

    $$(".splitter").forEach(function (sp) {
      var side = sp.dataset.split;
      sp.addEventListener("pointerdown", function (e) {
        if (e.button !== 0) { return; }
        e.preventDefault();
        if ((side === "left" && S.lc) || (side === "right" && S.rc)) { return; }
        var startX = e.clientX;
        var startW = side === "left" ? S.wLeft : S.wRight;
        sp.setPointerCapture(e.pointerId);
        document.body.classList.add("resizing");

        function move(ev) {
          var dx = ev.clientX - startX;
          var w = side === "left" ? startW + dx : startW - dx;
          w = Math.max(248, Math.min(w, side === "left" ? 560 : 520));
          if (side === "left") { S.wLeft = w; } else { S.wRight = w; }
          applyLayout();
        }
        function up() {
          sp.removeEventListener("pointermove", move);
          sp.removeEventListener("pointerup", up);
          document.body.classList.remove("resizing");
          try {
            localStorage.setItem("zx-w-" + side,
              String(Math.round(side === "left" ? S.wLeft : S.wRight)));
          } catch (err) { /* 忽略 */ }
        }
        sp.addEventListener("pointermove", move);
        sp.addEventListener("pointerup", up);
      });

      // 键盘也能调：左右方向键每次 16px，和拖拽共用同一套边界
      sp.addEventListener("keydown", function (e) {
        var grow = side === "left" ? "ArrowRight" : "ArrowLeft";
        var shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
        if (e.key !== grow && e.key !== shrink) { return; }
        e.preventDefault();
        var delta = e.key === grow ? 16 : -16;
        if (side === "left") {
          S.wLeft = Math.max(248, Math.min(560, S.wLeft + delta));
        } else {
          S.wRight = Math.max(248, Math.min(520, S.wRight - delta));
        }
        applyLayout();
      });

      sp.addEventListener("dblclick", function () {
        S.wLeft = 344; S.wRight = 320; S.lc = false; S.rc = false;
        try {
          localStorage.removeItem("zx-w-left");
          localStorage.removeItem("zx-w-right");
        } catch (e) { /* 忽略 */ }
        applyLayout();
      });
    });

    $("tab-left").addEventListener("click", function () { toggleCollapse("left"); });
    $("tab-right").addEventListener("click", function () { toggleCollapse("right"); });

    $$(".mtabs button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$(".mtabs button").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        stage.classList.remove("m-days", "m-map", "m-places");
        stage.classList.add("m-" + b.dataset.panel);
        S.mobile = b.dataset.panel;
      });
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindUI() {
    var body = $("days-body");

    body.addEventListener("click", function (e) {
      // 拖完天头浏览器还会补一个 click，会把地图 focus 掉，这里吃掉
      if (S.justDragged) { S.justDragged = false; return; }

      var nudge = e.target.closest("[data-nudge]");
      if (nudge) {
        var nb = nudge.dataset.nudge.split(":");
        nudgeRow(+nb[0], +nb[1], +nb[2]);
        return;
      }

      var hlegBtn = e.target.closest("[data-hleg]");
      if (hlegBtn) {
        hotelLegMenu(hlegBtn, +hlegBtn.dataset.hleg.split(":")[0]);
        return;
      }

      var legBtn = e.target.closest("[data-leg]");
      if (legBtn) {
        var lb = legBtn.dataset.leg.split(":");
        legMenu(legBtn, +lb[0], +lb[1]);
        return;
      }

      var infoBtn = e.target.closest("[data-info]");
      if (infoBtn) {
        var ib = infoBtn.dataset.info.split(":");
        openRowDetail(+ib[0], +ib[1]);
        return;
      }

      var swapBtn = e.target.closest("[data-swap]");
      if (swapBtn) {
        var sb = swapBtn.dataset.swap.split(":");
        openMealSwap(+sb[0], +sb[1]);
        return;
      }

      var editNoteBtn = e.target.closest("[data-editnote]");
      if (editNoteBtn) {
        var eb = editNoteBtn.dataset.editnote.split(":");
        editNoteRow(+eb[0], +eb[1]);
        return;
      }

      var scopeChip = e.target.closest("#scope-chip");
      if (scopeChip) { setScope(null); return; }

      var noteAdd = e.target.closest("[data-noteadd]");
      if (noteAdd) { addNote(+noteAdd.dataset.noteadd); return; }

      var rowMenuBtn = e.target.closest("[data-rowmenu]");
      if (rowMenuBtn) {
        if (S.multi.on && S.multi.side === "days") { return; }
        var rb = rowMenuBtn.dataset.rowmenu.split(":");
        rowMenu(rowMenuBtn, +rb[0], +rb[1]);
        return;
      }

      var modeBtn = e.target.closest(".mb-seg button[data-mode]");
      if (modeBtn) {
        var mbox = modeBtn.closest("[data-tripmode],[data-daymode]");
        if (mbox && mbox.hasAttribute("data-tripmode")) {
          if (modeBtn.dataset.mode !== tripMode()) { setTransport(modeBtn.dataset.mode); }
        } else if (mbox) {
          setDayMode(+mbox.dataset.daymode, modeBtn.dataset.mode);
        }
        return;
      }

      var mapBk = e.target.closest("[data-mapbk]");
      if (mapBk) { focusBooking(mapBk.dataset.mapbk); return; }

      var bkCard = e.target.closest("[data-bk]");
      if (bkCard) { openBookingSheet(bkCard.dataset.bk); return; }

      var newBk = e.target.closest("[data-newbk]");
      if (newBk) { newBooking(newBk.dataset.newbk); return; }

      var editBtn = e.target.closest("[data-edit]");
      if (editBtn) {
        var which = editBtn.dataset.edit;
        if (which === "stay") { openStaySheet(); }
        else if (bookingOf(which)) { openBookingSheet(which); }
        else { newBooking(which === "out" ? "out" : "in"); }
        return;
      }

      var addDayBtn = e.target.closest("[data-addday]");
      if (addDayBtn) { addDay(+addDayBtn.dataset.addday); return; }

      var add = e.target.closest("[data-add]");
      if (add) { openAddPlace(+add.dataset.add); return; }
      var tog = e.target.closest("[data-daytoggle]");
      if (tog) {
        var ti = +tog.dataset.daytoggle;
        S.collapsedDays[ti] = !S.collapsedDays[ti];
        tog.closest(".day").classList.toggle("collapsed", !!S.collapsedDays[ti]);
        return;
      }
      var dayMore = e.target.closest("[data-daymenu]");
      if (dayMore) { dayMenu(dayMore, +dayMore.dataset.daymenu); return; }
      var head = e.target.closest("[data-dayhead]");
      if (head) {
        var hi = +head.dataset.dayhead;
        setScope(S.dayScope === hi ? null : hi);
        return;
      }

      // 点行本身：点位选中并定位，餐厅开详情，备注就地改
      var rowEl = e.target.closest("[data-seq]");
      if (!rowEl) { return; }
      var seq = +rowEl.dataset.seq;
      var row = rowAt(+rowEl.dataset.day, seq);
      if (!row) { return; }
      if (row.k === "n") { editNoteRow(+rowEl.dataset.day, seq); return; }
      if (S.multi.on && S.multi.side === "days") {
        if (row.k === "a") { togglePick("s" + rowEl.dataset.day + ":" + row.i); }
        return;
      }
      if (row.k === "a") {
        select(+rowEl.dataset.day, row.i, true);
      } else {
        openRowDetail(+rowEl.dataset.day, seq);
      }
    });

    body.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") { return; }
      var spot = e.target.closest(".spot");
      if (!spot || e.target !== spot) { return; }
      e.preventDefault();
      select(+spot.dataset.day, +spot.dataset.idx, true);
    });

    $("map") && $("map").addEventListener("click", function (e) {
      if (e.target.closest(".pin")) { return; }
      select(null);
    });

    $("places-list").addEventListener("click", function (e) {
      var row = e.target.closest(".prow");
      if (S.multi.on && S.multi.side === "pool") {
        if (row) { togglePick("p" + row.dataset.name); }
        return;
      }
      var more = e.target.closest("[data-pmore]");
      if (more) { placeMenu(more, more.dataset.pmore); return; }
      var plus = e.target.closest("[data-plus]");
      if (plus) {
        if (!S.plan) { return; }
        dayPicker(plus, function (day) { addToDay(plus.dataset.plus, day); });
        return;
      }
      if (row) {
        var name = row.dataset.name;
        var p = S.pool.filter(function (x) { return x.name === name; })[0];
        S.sel = { name: name };
        renderPool();
        if (p && p.lng != null && S.map) { S.map.panTo(spotLatLng(p)); S.map.setZoom(13); }
      }
    });

    $("places-list").addEventListener("contextmenu", function (e) {
      var row = e.target.closest(".prow");
      if (!row) { return; }
      e.preventDefault();
      placeMenu(row, row.dataset.name);
    });

    $("place-q").addEventListener("input", function (e) {
      S.q = e.target.value;
      renderPool();
    });

    $$("#pool-tabs button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#pool-tabs button").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        S.tab = b.dataset.tab;
        renderPool();
      });
    });

    $("f-show").addEventListener("click", function (e) {
      menu(e.currentTarget, [
        { label: "全部地点" }, { label: "未安排" }, { label: "已安排" }
      ], function (i) {
        S.show = ["all", "unplanned", "planned"][i];
        $("f-show").firstChild.nodeValue = ["全部 ", "未安排 ", "已安排 "][i];
        renderPool();
      });
    });

    $("f-cat").addEventListener("click", function (e) {
      var btn = e.currentTarget;
      var cats = {};
      S.pool.forEach(function (p) { cats[catOf(p)] = (cats[catOf(p)] || 0) + 1; });
      var names = Object.keys(cats).sort(function (a, b) { return cats[b] - cats[a]; }).slice(0, 10);
      var items = [{ label: "全部分类" }].concat(names.map(function (c) { return { label: c + "（" + cats[c] + "）" }; }));
      menu(btn, items, function (i) {
        S.cat = i === 0 ? "all" : names[i - 1];
        btn.classList.toggle("on", S.cat !== "all");
        renderPool();
      });
    });

    $("f-rate").addEventListener("click", function (e) {
      var btn = e.currentTarget;
      menu(btn, [{ label: "不限评分" }, { label: "4.5 分以上" }, { label: "4.0 分以上" }], function (i) {
        S.minRate = [0, 4.5, 4.0][i];
        btn.classList.toggle("on", S.minRate > 0);
        renderPool();
      });
    });

    $("f-sort").addEventListener("click", function (e) {
      menu(e.currentTarget, [{ label: "按评分" }, { label: "按名称" }, { label: "未安排优先" }], function (i) {
        S.sort = ["rating", "name", "unplanned"][i];
        renderPool();
      });
    });

    $("btn-add-place").addEventListener("click", function () { openAddPlace(); });
    $("poi-area").addEventListener("click", function () { fetchExplore(); });

    $("poi-cats").addEventListener("click", function (e) {
      var b = e.target.closest("[data-cat]");
      if (b) { toggleCat(b.dataset.cat); }
    });

    $("scope-chip").addEventListener("click", function () { setScope(null); });

    $("trip-btn").addEventListener("click", function () { setWholeTrip(!S.wholeTrip); });

    $("btn-routes").addEventListener("click", function () {
      S.routesOn = !S.routesOn;
      try { localStorage.setItem("zx-routes", S.routesOn ? "1" : "0"); } catch (e) { /* 忽略 */ }
      drawRoutes();
    });

    $("btn-day-mode").addEventListener("click", function () { toggleMulti("days"); });
    $("btn-pool-mode").addEventListener("click", function () { toggleMulti("pool"); });

    $("days-bulk").addEventListener("click", function (e) {
      var b = e.target.closest("[data-bulk]");
      if (!b) { return; }
      if (b.dataset.bulk === "exit") { toggleMulti("days"); return; }
      var spots = pickSpots();
      if (!spots.length) { return; }
      if (b.dataset.bulk === "del") {
        delManySpots(spots);
        resetMulti();
        return;
      }
      dayPicker(b, function (day) {
        moveManySpots(spots, day);
        resetMulti();
      });
    });

    $("pool-bulk").addEventListener("click", function (e) {
      var b = e.target.closest("[data-bulk]");
      if (!b) { return; }
      if (b.dataset.bulk === "exit") { toggleMulti("pool"); return; }
      var names = pickNames();
      if (!names.length) { return; }
      if (b.dataset.bulk === "add") {
        dayPicker(b, function (day) { addManyToDay(names, day); resetMulti(); });
        return;
      }
      removeManyFromPlan(names);
      resetMulti();
    });

    $("btn-more").addEventListener("click", function (e) {
      menu(e.currentTarget, [
        { label: "体检" }, { label: "对比" }, { label: "导出" }, { label: "分享" }
      ], function (i) {
        if (i === 0) { openHealth(); }
        else if (i === 1) { openCompare(); }
        else if (i === 2) { openExport(e.currentTarget); }
        else { share(); }
      });
    });

    window.addEventListener("resize", syncMobile);

    $("btn-trips").addEventListener("click", openDrawer);
    $("drawer-close").addEventListener("click", closeDrawer);
    $("drawer-mask").addEventListener("click", function (e) {
      if (e.target === $("drawer-mask")) { closeDrawer(); }
    });
    $("btn-new-trip").addEventListener("click", newTrip);
    $("btn-settings").addEventListener("click", function () { closeDrawer(); openSettings(); });
    $("trip-list").addEventListener("click", function (e) {
      var more = e.target.closest("[data-tr]");
      if (more) { tripMenu(more, +more.dataset.tr, more.dataset.title || ""); return; }
      var row = e.target.closest(".tr-open");
      if (row) { loadTrip(+row.dataset.id); }
    });

    $$("[data-act]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (btn.dataset.act === "health") { openHealth(); }
        else if (btn.dataset.act === "compare") { openCompare(); }
        else if (btn.dataset.act === "export") { openExport(btn); }
        else if (btn.dataset.act === "share") { share(); }
      });
    });

    $("btn-undo").addEventListener("click", undo);

    document.addEventListener("keydown", function (e) {
      var tag = (e.target && e.target.tagName) || "";
      var typing = tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        undo();
        return;
      }
      if (e.key !== "Escape") { return; }
      var lb = $("lightbox");
      if (lb) { lb.remove(); return; }
      if (openMenu) { closeMenu(); return; }
      var masks = $$(".sheet-mask");
      if (masks.length) { masks[masks.length - 1].remove(); return; }
      if (!$("thread").hidden) { showThread(false); }
    });

    $("pill-send").addEventListener("click", send);
    $("pill-input").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
    });
    $("pill-input").addEventListener("input", function (e) {
      e.target.style.height = "auto";
      e.target.style.height = Math.min(120, e.target.scrollHeight) + "px";
    });
    $("pill-agent").addEventListener("click", function () {
      showThread($("thread").hidden);
      $("pill-input").focus();
    });
    $("thread-close").addEventListener("click", function () { showThread(false); });

    $$(".examples button").forEach(function (b) {
      b.addEventListener("click", function () {
        $("pill-input").value = b.dataset.say || b.textContent;
        $("pill-input").focus();
      });
    });

    initDrag();
  }

  /* ---------------- 启动 ---------------- */
  initAuth();

  api("/api/me").then(function (r) {
    S.user = r.user;
    enterApp();
  }).catch(function () { /* 未登录，停在登录页 */ });
})();
