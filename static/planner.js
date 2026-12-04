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
      S.sel = null; S.change = null; S.hist = [];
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
    renderChangeBar();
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

  function changeSets() {
    var items = (S.change && S.change.items) || {};
    var add = {}, move = {}, time = {};
    (items.added || []).forEach(function (x) { add[x.name] = 1; });
    (items.moved || []).forEach(function (x) { move[x.name] = x; });
    (items.retimed || []).forEach(function (x) { time[x.name] = x; });
    return { add: add, move: move, time: time, raw: items };
  }

  function badgeOf(a, sets) {
    if (sets.add[a.name]) { return '<i class="badge">新增</i>'; }
    if (sets.move[a.name]) {
      return '<i class="badge move" title="从 D' + sets.move[a.name].from_day + ' 移过来">→D' +
        sets.move[a.name].to_day + "</i>";
    }
    if (sets.time[a.name]) {
      // 角标只放新时刻，旧时刻进 title：六张卡全带「09:49→09:29」会把列表撑得很吵
      return '<i class="badge time" title="原 ' + escapeHtml(sets.time[a.name].from) + '，现 ' +
        escapeHtml(sets.time[a.name].to) + '">→' + escapeHtml(sets.time[a.name].to) + "</i>";
    }
    return "";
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
    var sets = changeSets();

    body.innerHTML = days.map(function (day, di) {
      var rows = [];
      (day.attractions || []).forEach(function (a, ai) {
        if (a.skipped) { return; }
        rows.push({ kind: "spot", at: minutes(a.arrival || a.time), a: a, ai: ai });
      });
      (day.meals || []).forEach(function (m) {
        rows.push({ kind: "meal", at: minutes(m.time), m: m });
      });
      rows.sort(function (x, y) { return x.at - y.at; });

      var inner = rows.map(function (r) {
        if (r.kind === "meal") {
          return '<div class="meal"><span class="tm">' + escapeHtml(r.m.time) + "</span>" +
            '<span class="nm">' + escapeHtml(r.m.slot || "") + " · " + escapeHtml(r.m.name) + "</span>" +
            "<span>¥" + (r.m.cost || 0) + "</span></div>";
        }
        var a = r.a;
        var sel = S.sel && S.sel.day === day.index && S.sel.idx === r.ai;
        var meta = [];
        if (a.visit_duration) { meta.push("约 " + (Math.round(a.visit_duration / 6) / 10) + "h"); }
        if (a.transit_min) { meta.push("通勤 " + a.transit_min + " 分"); }
        if (a.ticket_price) { meta.push("¥" + a.ticket_price); }
        var cls = "spot" + (sel ? " sel" : "") + (sets.add[a.name] || sets.move[a.name] || sets.time[a.name] ? " chg" : "");
        return '<article class="' + cls + '" draggable="true" tabindex="0" data-day="' + day.index + '" data-idx="' + r.ai + '">' +
          '<span class="tm">' + escapeHtml(a.arrival || a.time || "—") + "</span>" +
          '<div><div class="nm">' + escapeHtml(a.name) + badgeOf(a, sets) + "</div>" +
          '<div class="mt">' + escapeHtml(meta.join(" · ") || "停留时长未定") + "</div></div>" +
          '<button class="more" data-more="' + day.index + ":" + r.ai + '" aria-label="更多">⋯</button>' +
          "</article>";
      }).join("");

      var collapsed = S.collapsedDays[day.index] ? " collapsed" : "";
      return '<section class="day' + collapsed + '" data-day="' + day.index + '">' +
        '<header class="day-h" data-dayhead="' + day.index + '">' +
        '<button class="day-chev" data-daytoggle="' + day.index + '" aria-label="折叠这天">▾</button>' +
        '<span class="dnum' + (di ? " d" + Math.min(di + 1, 4) : "") + '">D' + day.index + "</span>" +
        '<span class="ddate">' + escapeHtml(md(day.date)) + " " + escapeHtml(day.weekday || "") + "</span>" +
        '<span class="dw">' + escapeHtml(day.weather || "") +
        (day.tmax != null ? " " + day.tmin + "~" + day.tmax + "℃" : "") + "</span>" +
        "<em>" + (day.attractions || []).filter(function (a) { return !a.skipped; }).length + " 个点</em>" +
        '<button class="day-more" data-daymenu="' + day.index + '" aria-label="这天更多">⋯</button></header>' +
        '<div class="day-body"><div class="items" data-drop="' + day.index + '">' + inner +
        '<button class="add-inline" data-add="' + day.index + '">＋ 添加地点</button></div></div></section>';
    }).join("");

    body.scrollTop = S.resetScroll ? 0 : keepTop;
    S.resetScroll = false;
    paintSelection();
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
      "<span>交通 ¥" + (s.transport_cost || 0) + "</span></div>" +
      '<div class="tmodes">' + ["步行", "公交", "自驾"].map(function (m) {
        var cur = ((S.plan.days || [])[0] || {}).transportation || "公交";
        return '<button class="tmode' + (m === cur ? " on" : "") + '" data-tmode="' + m + '">' + m + "</button>";
      }).join("") + "</div>";
  }

  function renderChangeBar() {
    var bar = $("change-bar");
    var c = S.change;
    if (!c || !c.items) { bar.hidden = true; return; }
    var n = c.items.counts || {};
    var parts = [];
    if (n.added) { parts.push("新增 " + n.added); }
    if (n.removed) { parts.push("移除 " + n.removed); }
    if (n.moved) { parts.push("换天 " + n.moved); }
    if (n.retimed) { parts.push("时刻变 " + n.retimed); }
    var removed = (c.items.removed || []).map(function (x) { return x.name; });
    if (!parts.length && !c.message) { bar.hidden = true; return; }
    bar.hidden = false;
    bar.innerHTML = '<span class="cb-dot"></span><div class="cb-txt"><b>本次改动</b>　' +
      escapeHtml(parts.join(" · ") || "已更新") +
      (removed.length ? '<small>移除：<span class="removed">' + escapeHtml(removed.join("、")) + "</span></small>" : "") +
      (c.message ? "<small>" + escapeHtml(c.message) + "</small>" : "") +
      '</div><button class="cb-btn" id="cb-undo">撤销</button>' +
      '<button class="cb-btn" id="cb-close">✕</button>';
    $("cb-undo").addEventListener("click", undo);
    $("cb-close").addEventListener("click", function () { S.change = null; renderChangeBar(); renderDays(); });
  }

  /* ---------------- 地图 ---------------- */
  function initMap() {
    if (typeof L === "undefined") { return; }
    S.map = L.map("map", { zoomControl: true, attributionControl: true }).setView([30, 112], 4);
    L.tileLayer("https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
      { subdomains: "1234", maxZoom: 18, attribution: "© 高德地图" }).addTo(S.map);
    S.layer = L.layerGroup().addTo(S.map);
    setTimeout(function () { if (S.map) { S.map.invalidateSize(); } }, 120);
  }

  function spotLatLng(a) {
    if (a.coord === "gcj02") { return [a.lat, a.lng]; }
    return [a.lat, a.lng];
  }

  function mapPaint(fit) {
    if (!S.map || !S.layer) { return; }
    S.layer.clearLayers();
    S.markers = {};
    var bounds = [];
    var legend = [];
    (S.plan.days || []).forEach(function (day, di) {
      var color = DAY_COLORS[di % DAY_COLORS.length];
      var pts = [];
      var n = 0;
      (day.attractions || []).forEach(function (a, ai) {
        if (a.skipped || a.lng == null || a.lat == null) { return; }
        n += 1;
        var ll = spotLatLng(a);
        var sel = S.sel && S.sel.day === day.index && S.sel.idx === ai;
        var marker = L.marker(ll, {
          icon: L.divIcon({
            className: "", iconSize: [24, 24], iconAnchor: [12, 12],
            html: '<span class="pin' + (sel ? " sel" : "") + '" style="--c:' + color + '">' + n + "</span>"
          })
        }).addTo(S.layer);
        marker.on("click", function () { select(day.index, ai, true); });
        S.markers[day.index + ":" + ai] = marker;
        pts.push(ll);
        bounds.push(ll);
      });
      if (pts.length > 1) {
        L.polyline(pts, { color: color, weight: 3, opacity: 0.75, dashArray: "6 6" }).addTo(S.layer);
      }
      legend.push('<span><i style="background:' + color + '"></i>D' + day.index + "</span>");
    });
    $("map-legend").innerHTML = legend.join("");
    if (fit && bounds.length) { S.map.fitBounds(bounds, { padding: [30, 30] }); }
  }

  function mapClear() {
    if (S.layer) { S.layer.clearLayers(); }
    $("map-legend").innerHTML = "";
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
      toast("市内交通改成「" + mode + "」，时刻已重算");
    }).catch(function (e) { toast("切换失败：" + e.message); });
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

  function poolList() {
    var q = S.q.trim().toLowerCase();
    var list = S.pool.filter(function (p) {
      if (S.tab === "food" && !isFood(p)) { return false; }
      var at = plannedAt(p.name);
      if (S.show === "unplanned" && at) { return false; }
      if (S.show === "planned" && !at) { return false; }
      if (S.cat !== "all" && catOf(p) !== S.cat) { return false; }
      if (S.minRate && (p.rating || 0) < S.minRate) { return false; }
      if (q && (p.name || "").toLowerCase().indexOf(q) < 0 && (p.address || "").toLowerCase().indexOf(q) < 0) { return false; }
      return true;
    });
    var food = S.pool.filter(isFood).length;
    $("n-places").textContent = S.pool.length;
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
    if (S.poolLoading && !S.pool.length) {
      box.innerHTML = '<div class="list-hint">正在取「' + escapeHtml(S.plan.destination) + '」的候选点位…</div>';
      return;
    }
    var list = poolList();
    if (!list.length) {
      box.innerHTML = '<div class="list-hint">没有符合条件的地点。<br>换个关键词，或把筛选放宽。</div>';
      return;
    }
    box.innerHTML = list.map(function (p) {
      var at = plannedAt(p.name);
      var sel = S.sel && S.sel.name === p.name;
      var photo = (p.photos || [])[0];
      var avatar = photo
        ? '<span class="avatar" style="--c:' + colorOf(p) + '"><img src="' + escapeHtml(photo) +
          '" alt="" loading="lazy" onerror="this.style.display=\'none\'"></span>'
        : '<span class="avatar" style="--c:' + colorOf(p) + '">' + escapeHtml((p.name || "?").slice(0, 1)) + "</span>";
      return '<div class="prow' + (at ? " planned" : "") + (sel ? " sel" : "") + '" draggable="true" data-name="' + escapeHtml(p.name) + '">' +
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
    var kws = ["景点"];
    (S.plan.interests || []).slice(0, 2).forEach(function (k) {
      if (kws.indexOf(k) < 0) { kws.push(k); }
    });
    kws.push("美食");

    (function next(i) {
      if (i >= kws.length) { S.poolLoading = false; renderPool(); return; }
      searchPlaces(city, kws[i], 10).then(function (items) {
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

  function edit(fn) {
    if (!S.plan) { return; }
    pushHist();
    fn();
    S.change = null;
    renderAll();
    setSaveState("未保存");
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, 700);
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
          S.change = { items: r.change, message: (r.diff || {}).message, at: Date.now() };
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

  function moveSpot(fromDay, fromIdx, toDay, toIdx) {
    var src = dayOf(fromDay), dst = dayOf(toDay);
    if (!src || !dst || !src.attractions[fromIdx]) { return; }
    edit(function () {
      var item = src.attractions.splice(fromIdx, 1)[0];
      if (+fromDay === +toDay && fromIdx < toIdx) { toIdx -= 1; }
      toIdx = Math.max(0, Math.min(toIdx, dst.attractions.length));
      dst.attractions.splice(toIdx, 0, item);
      S.sel = { day: +toDay, idx: toIdx };
    });
  }

  function delSpot(dayIdx, idx) {
    var day = dayOf(dayIdx);
    if (!day || !day.attractions[idx]) { return; }
    edit(function () {
      day.attractions.splice(idx, 1);
      S.sel = null;
    });
  }

  function dayOf(idx) {
    return (S.plan.days || []).filter(function (d) { return d.index === +idx; })[0];
  }

  function poiToSpot(p, day) {
    var openTime = p.open_time || "";
    return {
      time: "", arrival: "", departure: "", slot: "",
      name: p.name, category: p.type || "", address: p.address || "",
      lng: p.lng, lat: p.lat, coord: p.coord || "none",
      rating: p.rating, photos: p.photos || [],
      open_time: openTime, open_known: /\d{1,2}:\d{2}/.test(openTime),
      visit_duration: 90,
      ticket_price: (p.type || "").indexOf("餐饮") >= 0 ? 0 : (p.cost || 0),
      indoor: false, transit_km: 0, transit_min: 0,
      transit_mode: (day && day.transportation) || "公交", wait_min: 0
    };
  }

  function addToDay(name, dayIdx) {
    var p = S.pool.filter(function (x) { return x.name === name; })[0];
    var day = dayOf(dayIdx);
    if (!p || !day) { return; }
    edit(function () {
      day.attractions.push(poiToSpot(p, day));
      S.sel = { day: +dayIdx, idx: day.attractions.length - 1 };
    });
    toast("已加到 D" + dayIdx + "，正在重算时刻");
  }

  /* ---------------- 拖拽 ---------------- */
  function initDrag() {
    var body = $("days-body");
    var plist = $("places-list");

    function start(e, payload) {
      S.drag = payload;
      try {
        e.dataTransfer.setData("text/zx", JSON.stringify(payload));
        e.dataTransfer.effectAllowed = "move";
      } catch (err) { /* 某些浏览器 */ }
    }

    body.addEventListener("dragstart", function (e) {
      var spot = e.target.closest(".spot");
      if (!spot) { return; }
      spot.classList.add("dragging");
      start(e, { k: "spot", d: +spot.dataset.day, i: +spot.dataset.idx });
    });
    body.addEventListener("dragend", function () {
      S.drag = null;
      $$(".spot").forEach(function (s) { s.classList.remove("dragging"); });
      $$(".items").forEach(function (l) { l.classList.remove("over"); });
    });
    body.addEventListener("dragover", function (e) {
      var list = e.target.closest(".items");
      if (!list || !S.drag) { return; }
      e.preventDefault();
      $$(".items").forEach(function (l) { l.classList.toggle("over", l === list); });
    });
    body.addEventListener("drop", function (e) {
      var list = e.target.closest(".items");
      if (!list || !S.drag) { return; }
      e.preventDefault();
      var payload = S.drag;
      S.drag = null;
      list.classList.remove("over");
      var toDay = +list.dataset.drop;
      var toIdx = dropIndex(list, e.clientY);
      if (payload.k === "spot") { moveSpot(payload.d, payload.i, toDay, toIdx); }
      else if (payload.k === "place") { addToDay(payload.name, toDay); }
    });

    plist.addEventListener("dragstart", function (e) {
      var row = e.target.closest(".prow");
      if (!row) { return; }
      start(e, { k: "place", name: row.dataset.name });
    });
  }

  function dropIndex(list, y) {
    var cards = $$(".spot", list);
    for (var i = 0; i < cards.length; i++) {
      var r = cards[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) { return +cards[i].dataset.idx; }
    }
    return cards.length ? +cards[cards.length - 1].dataset.idx + 1 : 0;
  }

  /* ---------------- 菜单与浮层 ---------------- */
  var openMenu = null;

  function closeMenu() {
    if (openMenu) { openMenu.remove(); openMenu = null; }
  }

  function menu(anchor, items, onPick) {
    closeMenu();
    var el = document.createElement("div");
    el.className = "ctx";
    el.innerHTML = items.map(function (it, i) {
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
    el.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (!b) { return; }
      closeMenu();
      onPick(+b.dataset.i);
    });
    setTimeout(function () {
      document.addEventListener("mousedown", function onDoc(ev) {
        if (openMenu !== el) { document.removeEventListener("mousedown", onDoc, true); return; }
        if (!el.contains(ev.target)) {
          document.removeEventListener("mousedown", onDoc, true);
          closeMenu();
        }
      }, true);
    }, 0);
  }

  function spotMenu(anchor, dayIdx, idx) {
    var day = dayOf(dayIdx);
    var arr = day.attractions;
    var items = [
      { label: "上移", act: "up", off: idx === 0 },
      { label: "下移", act: "down", off: idx >= arr.length - 1 }
    ];
    (S.plan.days || []).forEach(function (d) {
      if (d.index !== +dayIdx) { items.push({ label: "移到 D" + d.index, act: "day", to: d.index }); }
    });
    items.push({ label: "删除", act: "del", danger: true });
    menu(anchor, items, function (i) {
      var it = items[i];
      if (it.act === "del") { delSpot(dayIdx, idx); return; }
      if (it.act === "up" || it.act === "down") {
        if (it.act === "up" && idx === 0) { return; }
        if (it.act === "down" && idx >= arr.length - 1) { return; }
        edit(function () {
          var target = it.act === "up" ? idx - 1 : idx + 1;
          arr.splice(target, 0, arr.splice(idx, 1)[0]);
          S.sel = { day: +dayIdx, idx: target };
        });
      } else if (it.act === "day") {
        edit(function () {
          var dst = dayOf(it.to);
          dst.attractions.push(arr.splice(idx, 1)[0]);
          S.sel = { day: +it.to, idx: dst.attractions.length - 1 };
        });
      }
    });
  }

  function openPlaceDetail(p) {
    if (!p) { return; }
    var mask = sheet("地点详情", '<div class="list-hint">读取详情…</div>');
    var box = mask.querySelector(".sheet-body");

    function paint(extra) {
      var d = extra || {};
      var photos = ((d.photos && d.photos.length) ? d.photos : (p.photos || []));
      var open = d.open_time || p.open_time || "未取到";
      var phone = d.tel || p.tel || "";
      var days = (S.plan.days || []).map(function (dd) {
        return '<button class="ghost" data-pdday="' + dd.index + '">加入 D' + dd.index + "</button>";
      }).join("");
      box.innerHTML = '<div class="pd">' +
        (photos[0] ? '<img class="pd-img" src="' + escapeHtml(photos[0]) + '" alt="">' : "") +
        '<div class="pd-head"><b>' + escapeHtml(p.name) + "</b>" +
        (p.rating ? '<span class="rating">★' + p.rating + "</span>" : "") + "</div>" +
        '<div class="pd-meta">' + escapeHtml(catOf(p)) + "</div>" +
        '<div class="pd-row"><span>地址</span><b>' + escapeHtml(d.address || p.address || "未取到") + "</b></div>" +
        '<div class="pd-row"><span>营业</span><b>' + escapeHtml(open) + "</b></div>" +
        (phone ? '<div class="pd-row"><span>电话</span><b>' + escapeHtml(phone) + "</b></div>" : "") +
        '<div class="pd-acts">' + days + '<button class="primary" data-pdmap="1">在地图上看</button></div>' +
        "</div>";
    }

    paint();
    if (p.id) {
      api("/api/mcp", { method: "POST", body: {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "poi.get_detail", arguments: { poi_id: p.id } }
      } }).then(function (r) {
        var d = (r.result || {}).structuredContent || {};
        if (d && d.name) { paint(d); }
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
      '<label>智能体模型名<input id="set-pi" placeholder="deepseek-v4.1-flash"></label>' +
      '<label>记忆抽取模型名<input id="set-llm" placeholder="deepseek-v4.1-flash"></label>' +
      '<div class="row"><button class="primary" id="set-save">保存</button>' +
      '<button class="ghost" id="do-logout">退出登录</button></div>' +
      '<p class="list-hint" style="text-align:left;padding:0">Key 存在项目根 .env 里，不会进仓库。改模型后引擎会自动重建。</p>' +
      "</div>");
    api("/api/settings").then(function (r) {
      mask.querySelector("#set-model").placeholder = r.model_set ? "已配置 " + r.model_key + "（留空不改）" : "还没配置";
      mask.querySelector("#set-amap").placeholder = r.amap_set ? "已配置 " + r.amap_key + "（留空不改）" : "还没配置";
      mask.querySelector("#set-pi").value = r.pi_model || "";
      mask.querySelector("#set-llm").value = r.llm_model || "";
    }).catch(function () { /* 没登录态就留空 */ });

    mask.querySelector("#set-save").addEventListener("click", function () {
      var body = {};
      [["#set-model", "model_key"], ["#set-amap", "amap_key"],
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
        return '<button class="trip-row' + (t.id === S.tripId ? " on" : "") + '" data-id="' + t.id + '">' +
          "<b>" + escapeHtml(t.title) + "</b><small>" + escapeHtml(t.destination) + " · " +
          t.days_count + " 天 · " + escapeHtml(String(t.updated_at || "").slice(5, 16)) + "</small></button>";
      }).join("") : '<div class="list-hint">还没有保存过的行程。</div>';
    });
  }

  function closeDrawer() { $("drawer-mask").hidden = true; }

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
    S.change = t.change ? { items: t.change, message: t.message, at: Date.now() } : null;
    S.lastSaved = String(t.saved_at || "").slice(11, 16) || hmNow();
    setSaveState("已保存 " + S.lastSaved);
    S.hist = S.hist.slice(-20);
    S.sel = null;
    S.resetScroll = true;
    renderAll(true);
    if (S.poolCity !== S.plan.destination || !S.pool.length) { loadPool(); }
  }

  /* ---------------- 分隔条 / 折叠 / 移动端 ---------------- */
  /* ---------------- 布局：可拖动 / 可收起 ---------------- */
  function animateMapResize(ms) {
    if (!S.map) { return; }
    var end = performance.now() + (ms || 320);
    (function tick() {
      if (!S.map) { return; }
      S.map.invalidateSize({ pan: false });
      if (performance.now() < end) { requestAnimationFrame(tick); }
    })();
  }

  /* 列宽直接写成 px，grid-template-columns 才能过渡；用 CSS 变量不会触发动画 */
  function applyLayout() {
    var stage = $("stage");
    var l = S.lc ? 0 : Math.round(S.wLeft);
    var r = S.rc ? 0 : Math.round(S.wRight);
    // 类名负责「淡出 / 让出指针事件」，内联列宽负责动画，两者缺一不可
    stage.classList.toggle("lc", S.lc);
    stage.classList.toggle("rc", S.rc);
    stage.style.gridTemplateColumns = l + "px " + (l ? 8 : 0) + "px minmax(0, 1fr) " +
      (r ? 8 : 0) + "px " + r + "px";
    $("tab-left").hidden = !S.lc;
    $("tab-right").hidden = !S.rc;
    $("btn-collapse-left").textContent = S.lc ? "›" : "‹";
    $("btn-collapse-right").textContent = S.rc ? "‹" : "›";
  }

  function toggleCollapse(side) {
    if (side === "left") { S.lc = !S.lc; } else { S.rc = !S.rc; }
    try {
      localStorage.setItem("zx-lc", S.lc ? "1" : "0");
      localStorage.setItem("zx-rc", S.rc ? "1" : "0");
    } catch (e) { /* 隐私模式 */ }
    applyLayout();
    animateMapResize(340);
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
          if (S.map) { S.map.invalidateSize({ pan: false }); }
        }
        function up() {
          sp.removeEventListener("pointermove", move);
          sp.removeEventListener("pointerup", up);
          document.body.classList.remove("resizing");
          try {
            localStorage.setItem("zx-w-" + side,
              String(Math.round(side === "left" ? S.wLeft : S.wRight)));
          } catch (err) { /* 忽略 */ }
          animateMapResize(140);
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
        animateMapResize(160);
      });

      sp.addEventListener("dblclick", function () {
        S.wLeft = 344; S.wRight = 320; S.lc = false; S.rc = false;
        try {
          localStorage.removeItem("zx-w-left");
          localStorage.removeItem("zx-w-right");
        } catch (e) { /* 忽略 */ }
        applyLayout();
        animateMapResize(340);
      });
    });

    $("btn-collapse-left").addEventListener("click", function () { toggleCollapse("left"); });
    $("btn-collapse-right").addEventListener("click", function () { toggleCollapse("right"); });
    $("tab-left").addEventListener("click", function () { toggleCollapse("left"); });
    $("tab-right").addEventListener("click", function () { toggleCollapse("right"); });

    $$(".mtabs button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$(".mtabs button").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        stage.classList.remove("m-days", "m-map", "m-places");
        stage.classList.add("m-" + b.dataset.panel);
        S.mobile = b.dataset.panel;
        if (S.map) { setTimeout(function () { S.map.invalidateSize(); }, 80); }
      });
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindUI() {
    var body = $("days-body");

    body.addEventListener("click", function (e) {
      var more = e.target.closest("[data-more]");
      if (more) {
        var p = more.dataset.more.split(":");
        spotMenu(more, +p[0], +p[1]);
        return;
      }
      var add = e.target.closest("[data-add]");
      if (add) { openAddPlace(+add.dataset.add); return; }
      var tog = e.target.closest("[data-daytoggle]");
      if (tog) {
        var ti = +tog.dataset.daytoggle;
        S.collapsedDays[ti] = !S.collapsedDays[ti];
        tog.closest(".day").classList.toggle("collapsed", !!S.collapsedDays[ti]);
        return;
      }
      var head = e.target.closest("[data-dayhead]");
      if (head) { fitDay(+head.dataset.dayhead); return; }
      var dayMore = e.target.closest("[data-daymenu]");
      if (dayMore) {
        var d = dayOf(dayMore.dataset.daymenu);
        menu(dayMore, [{ label: "这天有 " + (d.attractions || []).length + " 个点" }, { label: "清空这天", danger: true }], function (i) {
          if (i === 1) {
            edit(function () { d.attractions = []; S.sel = null; });
          }
        });
        return;
      }
      var spot = e.target.closest(".spot");
      if (spot) { select(+spot.dataset.day, +spot.dataset.idx, true); }
    });

    body.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") { return; }
      var spot = e.target.closest(".spot");
      if (!spot) { return; }
      e.preventDefault();
      select(+spot.dataset.day, +spot.dataset.idx, true);
    });

    $("map") && $("map").addEventListener("click", function (e) {
      if (e.target.closest(".pin")) { return; }
      select(null);
    });

    $("places-list").addEventListener("click", function (e) {
      var more = e.target.closest("[data-pmore]");
      if (more) { placeMenu(more, more.dataset.pmore); return; }
      var plus = e.target.closest("[data-plus]");
      if (plus) {
        if (!S.plan) { return; }
        dayPicker(plus, function (day) { addToDay(plus.dataset.plus, day); });
        return;
      }
      var row = e.target.closest(".prow");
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
      var row = e.target.closest("[data-id]");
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

    $("cost-bar").addEventListener("click", function (e) {
      var b = e.target.closest("[data-tmode]");
      if (!b || b.classList.contains("on")) { return; }
      setTransport(b.dataset.tmode);
    });

    document.addEventListener("keydown", function (e) {
      var tag = (e.target && e.target.tagName) || "";
      var typing = tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        undo();
        return;
      }
      if (e.key !== "Escape") { return; }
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
