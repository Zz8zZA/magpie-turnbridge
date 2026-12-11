// The plugin's own service page (served at "/"): reads records through a
// relative HTTP endpoint and links to the sibling settings page at "settings".
function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function cell(record, key) {
  const value = record[key];
  return value === undefined || value === null || value === "" ? "-" : String(value);
}

function serverRow(record) {
  const skipped = record.event === "skipped";
  const range = skipped ? "-" : `${cell(record, "before")} → ${cell(record, "after")}`;
  return `<tr class="${skipped ? "skipped" : ""}">
    <td class="time">${escapeHtml(cell(record, "time"))}</td>
    <td>${skipped ? "skipped" : "fold"}</td>
    <td>${escapeHtml(cell(record, "protocol"))}</td>
    <td>${escapeHtml(cell(record, "provider"))}</td>
    <td class="dim">${escapeHtml(cell(record, "model"))}</td>
    <td>${escapeHtml(cell(record, "mode"))}</td>
    <td class="num">${escapeHtml(range)}</td>
    <td class="num">${escapeHtml(cell(record, "epoch"))}</td>
    <td class="num">${escapeHtml(cell(record, "cut"))}</td>
    <td class="reason">${escapeHtml(skipped ? cell(record, "reason") : "")}</td>
  </tr>`;
}

export function renderRecordsPage({ records, logPath, now, error = "" }) {
  const list = Array.isArray(records) ? records : [];
  const payload = JSON.stringify(list).replace(/</g, "\\u003c");
  const initial = list.slice(0, 50).map(serverRow).join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>折叠记录</title>
  <style>
    :root { color-scheme: light dark;
      --bg:#f6f7f9; --panel:#fff; --text:#17191d; --muted:#626975;
      --line:#dfe3e9; --accent:#3d6bff; --skip:#8a5a00; --skip-soft:#fff3d9; --field:#fff; }
    @media (prefers-color-scheme: dark) {
      :root { --bg:#0f1115; --panel:#171a20; --text:#eef1f6; --muted:#98a1af;
        --line:#2a303a; --accent:#6f92ff; --skip:#e8b45a; --skip-soft:#322613; --field:#10141b; }
    }
    :root[data-theme="dark"] { color-scheme:dark;
      --bg:#0f1115; --panel:#171a20; --text:#eef1f6; --muted:#98a1af;
      --line:#2a303a; --accent:#6f92ff; --skip:#e8b45a; --skip-soft:#322613; --field:#10141b; }
    :root[data-theme="light"] { color-scheme:light;
      --bg:#f6f7f9; --panel:#fff; --text:#17191d; --muted:#626975;
      --line:#dfe3e9; --accent:#3d6bff; --skip:#8a5a00; --skip-soft:#fff3d9; --field:#fff; }
    * { box-sizing:border-box; }
    html,body { margin:0; background:var(--bg); color:var(--text); }
    body { font:13px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif; padding:18px; }
    h1 { margin:0; font-size:18px; }
    .meta { margin:5px 0; color:var(--muted); font-size:12px; overflow-wrap:anywhere; }
    .topbar { display:flex; align-items:center; gap:12px; margin:0 0 6px; }
    .topbar h1 { margin:0; flex:1; }
    .nav-btn { display:inline-flex; align-items:center; gap:6px; padding:6px 12px; border:1px solid var(--line);
      border-radius:8px; background:var(--panel); color:var(--text); text-decoration:none; font-size:12.5px; white-space:nowrap; }
    .nav-btn:hover { border-color:var(--accent); color:var(--accent); }
    .bar { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; margin:14px 0 12px; }
    .bar label { display:flex; gap:6px; align-items:center; color:var(--muted); font-size:12px; }
    select,input,button { min-height:30px; padding:4px 8px; border:1px solid var(--line);
      border-radius:8px; background:var(--field); color:var(--text); font:inherit; }
    input[type="search"] { flex:1 1 200px; min-width:160px; }
    input[type="number"] { width:78px; }
    button { cursor:pointer; }
    button:hover { border-color:var(--accent); }
    button:disabled { opacity:.45; cursor:default; }
    button.danger { border-color:#d9534f; color:#d9534f; font-weight:600; }
    :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
    .panel { background:var(--panel); border:1px solid var(--line); border-radius:12px; overflow:auto; }
    table { width:100%; border-collapse:collapse; font-size:12.5px; }
    th,td { padding:7px 10px; text-align:left; white-space:nowrap; border-bottom:1px solid var(--line); }
    th { background:var(--panel); color:var(--muted); font-weight:500; }
    tr:last-child td { border-bottom:0; }
    td.time,td.dim,td.reason { color:var(--muted); }
    td.time,td.num { font-variant-numeric:tabular-nums; }
    td.reason { max-width:260px; overflow:hidden; text-overflow:ellipsis; }
    tr.skipped { background:var(--skip-soft); }
    tr.skipped td:nth-child(2) { color:var(--skip); font-weight:600; }
    td.empty { padding:26px; color:var(--muted); text-align:center; }
    .pager { display:flex; gap:12px; align-items:center; margin:12px 0; }
    [hidden] { display:none !important; }
    #records-status { color:var(--skip); min-height:18px; }
  </style>
</head>
<body>
  <div class="topbar">
    <h1>自动处理记录 <span id="count" style="color:var(--muted);font-weight:400"></span></h1>
    <a class="nav-btn" href="settings">← 返回主页</a>
  </div>
  <p class="meta">只含协议、provider、模型、模式、run 数和跳过原因，不含会话正文。默认最近 24 小时，最多读取日志尾部的 500 条记录。点右上「返回主页」回到设置修改折叠配置。</p>
  <p class="meta"><span id="retention-hint">记录保留期限读取中…</span> 删除只会移除日志里带 [magpie-turn-fold] 标记的记录行，Magpie 其他日志原样保留。</p>
  <p class="meta">日志：${escapeHtml(logPath || "未找到")} · <span id="refreshed">读取于 ${escapeHtml(now || "-")}</span></p>
  <div class="bar">
    <label>时间 <select id="f-hours">
      <option value="24" selected>最近 24 小时</option>
      <option value="1">最近 1 小时</option><option value="168">最近 7 天</option><option value="0">全部</option>
    </select></label>
    <label>Provider <select id="f-provider"><option value="all">全部 provider</option></select></label>
    <label>事件 <select id="f-event">
      <option value="all">全部事件</option><option value="fold">fold</option><option value="skipped">skipped</option>
    </select></label>
    <label>排序 <select id="f-sort">
      <option value="time-desc">时间（新→旧）</option><option value="time-asc">时间（旧→新）</option>
      <option value="before-desc">折叠前 run（多→少）</option>
    </select></label>
    <label>每页 <select id="f-pagesize">
      <option value="50">50 条</option><option value="100">100 条</option><option value="200">200 条</option><option value="0">全部</option>
    </select></label>
    <label>刷新 <select id="f-refresh"><option value="auto">定时</option><option value="manual">手动</option></select></label>
    <label>间隔 <input id="f-seconds" type="number" min="5" max="3600" step="1" value="30"> 秒</label>
    <input id="f-q" type="search" aria-label="搜索记录" placeholder="搜索 provider / 模型 / 原因" spellcheck="false">
    <button id="records-btn" type="button">立即刷新</button>
    <label>删除 <select id="f-prune">
      <option value="1">超过 1 天</option>
      <option value="7">超过 7 天</option>
      <option value="30" selected>超过 30 天</option>
      <option value="90">超过 90 天</option>
      <option value="365">超过 1 年</option>
      <option value="0">全部记录</option>
    </select></label>
    <button id="prune-btn" type="button">删除记录</button>
  </div>
  <div class="panel"><table>
    <thead><tr><th>时间</th><th>事件</th><th>协议</th><th>Provider</th><th>模型</th><th>模式</th><th>run 数</th><th>锚点</th><th>切点</th><th>原因</th></tr></thead>
    <tbody id="rows">${initial}</tbody>
  </table></div>
  <div id="records-pager" class="pager" hidden>
    <button id="page-prev" type="button">上一页</button><span id="page-info" class="meta"></span><button id="page-next" type="button">下一页</button>
  </div>
  <p id="records-status" role="status">${escapeHtml(error)}</p>
  <script>
  (function () {
    var data = ${payload};
    var state = { hours:24, provider:"all", event:"all", sort:"time-desc", q:"", page:1, pageSize:50, refresh:"auto", seconds:30 };
    var timer = null;
    var loading = false;
    var tbody = document.getElementById("rows");
    var providerSel = document.getElementById("f-provider");
    var statusEl = document.getElementById("records-status");
    var preferenceKey = "magpie-turn-fold:records-view";
    function savePreferences() {
      try { localStorage.setItem(preferenceKey, JSON.stringify({ refresh:state.refresh, seconds:state.seconds, pageSize:state.pageSize })); } catch (e) { /* sandboxed web proxy */ }
    }
    try {
      var prefs = JSON.parse(localStorage.getItem(preferenceKey) || "{}");
      if (prefs.refresh === "manual") state.refresh = "manual";
      if (Number.isFinite(prefs.seconds)) state.seconds = Math.max(5, Math.min(3600, Math.round(prefs.seconds)));
      if ([0,50,100,200].indexOf(prefs.pageSize) >= 0) state.pageSize = prefs.pageSize;
    } catch (e) { /* storage is optional */ }
    try {
      var theme = new URL(location.href).searchParams.get("theme");
      if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
    } catch (e) { /* system theme */ }
    document.getElementById("f-pagesize").value = String(state.pageSize);
    document.getElementById("f-refresh").value = state.refresh;
    document.getElementById("f-seconds").value = String(state.seconds);

    function epoch(r) {
      var text = String(r.time || "");
      var m = text.match(/^(\\d{4})[/-](\\d{1,2})[/-](\\d{1,2})[ T](\\d{1,2}):(\\d{1,2})(?::(\\d{1,2}))?/);
      var t = m ? new Date(+m[1], +m[2]-1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : Date.parse(text);
      return Number.isFinite(t) ? t : 0;
    }
    function passes(r) {
      var at = epoch(r);
      if (state.hours > 0 && (!at || at < Date.now() - state.hours*3600000)) return false;
      if (state.provider !== "all" && String(r.provider || "") !== state.provider) return false;
      var event = r.event === "skipped" ? "skipped" : "fold";
      if (state.event !== "all" && event !== state.event) return false;
      return !state.q || [r.provider,r.model,r.protocol,r.mode,r.reason].join(" ").toLowerCase().includes(state.q);
    }
    function fillProviders() {
      var names = Array.from(new Set(data.map(function (r) { return r.provider; }).filter(Boolean))).sort();
      providerSel.textContent = "";
      var all = document.createElement("option"); all.value="all"; all.textContent="全部 provider"; providerSel.appendChild(all);
      names.forEach(function (name) {
        var opt = document.createElement("option"); opt.value=name; opt.textContent=name; providerSel.appendChild(opt);
      });
      // Keep an active filter even if the log window no longer contains it.
      if (state.provider !== "all" && !names.includes(state.provider)) {
        var missing = document.createElement("option"); missing.value=state.provider; missing.textContent=state.provider; providerSel.appendChild(missing);
      }
      providerSel.value=state.provider;
    }
    function td(value, cls) {
      var node=document.createElement("td"); node.textContent=String(value); if (cls) node.className=cls; return node;
    }
    function render() {
      var rows=data.filter(passes).sort(function (a,b) {
        if (state.sort === "before-desc") return (Number(b.before)||0)-(Number(a.before)||0);
        return state.sort === "time-asc" ? epoch(a)-epoch(b) : epoch(b)-epoch(a);
      });
      var size=state.pageSize || rows.length || 1;
      var pages=Math.max(1,Math.ceil(rows.length/size));
      state.page=Math.max(1,Math.min(state.page,pages));
      var start=(state.page-1)*size;
      tbody.textContent="";
      if (!rows.length) {
        var tr=document.createElement("tr"); var empty=td(data.length ? "当前筛选条件下没有记录。" : "还没有折叠记录。", "empty");
        empty.colSpan=10; tr.appendChild(empty); tbody.appendChild(tr);
      } else rows.slice(start,start+size).forEach(function (r) {
        var skip=r.event === "skipped"; var tr=document.createElement("tr"); if (skip) tr.className="skipped";
        tr.appendChild(td(r.time || "-","time")); tr.appendChild(td(skip ? "skipped" : "fold"));
        tr.appendChild(td(r.protocol || "-")); tr.appendChild(td(r.provider || "-"));
        tr.appendChild(td(r.model || "-","dim")); tr.appendChild(td(r.mode || "-"));
        tr.appendChild(td(skip ? "-" : (r.before ?? "-") + " → " + (r.after ?? "-"),"num"));
        tr.appendChild(td(r.epoch ?? "-","num")); tr.appendChild(td(r.cut ?? "-","num"));
        tr.appendChild(td(skip ? (r.reason || "") : "","reason")); tbody.appendChild(tr);
      });
      document.getElementById("count").textContent=rows.length + " / " + data.length + " 条";
      document.getElementById("records-pager").hidden=pages<=1;
      document.getElementById("page-info").textContent="第 " + state.page + " / " + pages + " 页";
      document.getElementById("page-prev").disabled=state.page<=1;
      document.getElementById("page-next").disabled=state.page>=pages;
    }
    function bind(id,key,cast) {
      var node=document.getElementById(id);
      node.addEventListener("change",function () {
        state[key]=cast ? cast(node.value) : node.value; state.page=1; render();
        if (key === "pageSize") savePreferences();
      });
    }
    bind("f-hours","hours",Number); bind("f-provider","provider"); bind("f-event","event"); bind("f-sort","sort"); bind("f-pagesize","pageSize",Number);
    document.getElementById("f-q").addEventListener("input",function (e) { state.q=e.target.value.trim().toLowerCase(); state.page=1; render(); });
    document.getElementById("page-prev").addEventListener("click",function () { state.page-=1; render(); });
    document.getElementById("page-next").addEventListener("click",function () { state.page+=1; render(); });

    function scheduleRefresh() {
      clearTimeout(timer); timer=null;
      document.getElementById("f-seconds").disabled=state.refresh === "manual";
      if (state.refresh === "auto" && !loading) timer=setTimeout(refresh,state.seconds*1000);
    }
    async function refresh() {
      if (loading) return;
      clearTimeout(timer); timer=null; loading=true;
      document.getElementById("records-btn").disabled=true;
      var controller=new AbortController(); var deadline=setTimeout(function () { controller.abort(); },8000);
      try {
        var response=await fetch("records.json?last=500&t=" + Date.now(),{cache:"no-store",signal:controller.signal});
        if (!response.ok) throw new Error("HTTP " + response.status);
        var json=await response.json();
        if (json.error) throw new Error(json.error);
        if (!Array.isArray(json.records)) throw new Error("记录响应格式错误");
        data=json.records; fillProviders(); render();
        statusEl.textContent="";
        document.getElementById("refreshed").textContent="读取于 " + (json.now || new Date().toLocaleString("zh-CN",{hour12:false}));
      } catch (e) { statusEl.textContent="读取失败，保留上次记录：" + (e.message || String(e)); }
      finally { clearTimeout(deadline); loading=false; document.getElementById("records-btn").disabled=false; scheduleRefresh(); }
    }
    document.getElementById("records-btn").addEventListener("click",refresh);
    document.getElementById("f-refresh").addEventListener("change",function (e) { state.refresh=e.target.value; savePreferences(); scheduleRefresh(); });
    document.getElementById("f-seconds").addEventListener("change",function (e) {
      var value=Number(e.target.value); state.seconds=Number.isFinite(value) ? Math.max(5,Math.min(3600,Math.round(value))) : 30;
      e.target.value=String(state.seconds); savePreferences(); scheduleRefresh();
    });

    // Manual deletion of this plugin's own log records. The first click arms,
    // the second confirms; a real modal is unreliable inside Magpie's sandbox.
    var pruneSel=document.getElementById("f-prune");
    var pruneBtn=document.getElementById("prune-btn");
    var pruneArm=null;
    function pruneScope(days) { return days === 0 ? "全部记录" : "超过 " + days + " 天的记录"; }
    function disArmPrune() {
      if (pruneArm !== null) { clearTimeout(pruneArm); pruneArm=null; }
      pruneSel.disabled=false;
      pruneBtn.textContent="删除记录"; pruneBtn.classList.remove("danger");
    }
    function formatBytes(n) {
      if (!n) return "0 B";
      if (n < 1024) return n + " B";
      if (n < 1048576) return (n/1024).toFixed(1) + " KB";
      return (n/1048576).toFixed(1) + " MB";
    }
    function configurePrune(days, retention) {
      var exists=Array.prototype.some.call(pruneSel.options,function (o) { return Number(o.value) === days; });
      if (days > 0 && !exists) {
        var opt=document.createElement("option"); opt.value=String(days); opt.textContent="超过 " + days + " 天";
        pruneSel.insertBefore(opt,pruneSel.lastElementChild);
      }
      if (days > 0) pruneSel.value=String(days);
      var hint = days > 0
        ? "自动保留 " + days + " 天：插件启动时和每小时自动删除更早的折叠记录。"
        : "自动清理已关闭（0 = 永久保留），可用右侧按钮手动删除。";
      if (retention && retention.lastError) {
        hint += " 上次自动清理未完成：" + retention.lastError + "（可手动删除或稍后重试）。";
      } else if (retention && retention.lastAt) {
        var when = new Date(retention.lastAt).toLocaleString("zh-CN", { hour12: false });
        hint += " 上次自动清理于 " + when + "，删除 " + (retention.lastRemoved || 0) + " 条" +
          (retention.lastRemoved ? "，释放 " + formatBytes(retention.lastFreed || 0) : "") + "。";
      }
      document.getElementById("retention-hint").textContent = hint;
    }
    async function loadRetention() {
      try {
        var j=await fetch("config.json?t=" + Date.now(),{cache:"no-store"}).then(function (r) { return r.json(); });
        var days=Number(j && j.config ? j.config.recordRetentionDays : 30);
        configurePrune(Number.isFinite(days) && days >= 0 ? days : 30, j && j.retention);
      } catch (e) {
        document.getElementById("retention-hint").textContent="自动保留期限读取失败，可在设置页查看。";
      }
    }
    async function performPrune(days) {
      disArmPrune();
      pruneBtn.disabled=true; pruneSel.disabled=true;
      statusEl.textContent="正在删除 " + pruneScope(days) + "…";
      var message;
      try {
        var body=days === 0 ? JSON.stringify({all:true}) : JSON.stringify({olderThanDays:days});
        var token=window.__TURN_FOLD_TOKEN__||"";
        var response=await fetch("records/prune",{method:"POST",headers:{"content-type":"application/json","x-turn-fold-token":token},body:body});
        var json=await response.json();
        if (!response.ok || (json && json.error)) throw new Error((json && json.error) || ("HTTP " + response.status));
        message=(json.removed ? "已删除 " + json.removed + " 条记录" : "没有符合条件的记录") + "，释放 " + formatBytes(json.freed || 0) + "。";
      } catch (e) {
        message="删除失败：" + (e.message || String(e));
      }
      try { await refresh(); } catch (e) { /* refresh reports its own error */ }
      statusEl.textContent=message;
      pruneBtn.disabled=false; pruneSel.disabled=false;
    }
    pruneSel.addEventListener("change",function () { disArmPrune(); statusEl.textContent=""; });
    pruneBtn.addEventListener("click",function () {
      var days=Number(pruneSel.value);
      if (pruneArm === null) {
        pruneArm=setTimeout(disArmPrune,6000);
        pruneSel.disabled=true;
        pruneBtn.textContent="确认删除？";
        pruneBtn.classList.add("danger");
        statusEl.textContent="再次点击确认：删除 " + pruneScope(days) + "。此操作会改写 Magpie 日志，只删除带插件标记的记录行。";
        return;
      }
      performPrune(days);
    });
    fillProviders(); render(); scheduleRefresh(); loadRetention();
  })();
  </script>
</body>
</html>`;
}
