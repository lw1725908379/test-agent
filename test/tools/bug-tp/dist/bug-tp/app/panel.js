/**
 * 测试侧工具窗：拉看板 / 进游戏 / 传送现场。
 */
(() => {
  if (window.__rnBugTp) return;
  const state = { rows: [], index: 0, busy: false, last: null, log: [], summary: null, card: "", howTo: "" };
  const $ = (id) => document.getElementById(id);
  const now = () => new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const api = async (path, body) => {
    const r = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return r.json();
  };

  const log = (m) => {
    const line = `${now()} ${m}`;
    state.log.push(line);
    if (state.log.length > 300) state.log.shift();
    $("log").textContent = state.log.slice(-50).join("\n");
    $("log").scrollTop = $("log").scrollHeight;
  };

  const setHint = (text, kind) => {
    $("hint").textContent = text || "";
    $("hint").style.color = kind === "ok" ? "#7dcea0" : kind === "skip" ? "#f5c542" : "#f08a8a";
  };

  const render = () => {
    const total = state.rows.length;
    const row = state.rows[state.index];
    $("status").textContent = total
      ? `第 ${state.index + 1} / ${total} 条${state.summary?.supported != null ? ` · 可传送 ${state.summary.supported}` : ""}${state.busy ? " · 执行中，请等加载" : ""}`
      : "还没有列表";
    $("cur").textContent = state.card || (row ? `#${row.code} ${row.title}` : "还没有缺陷。先点「拉看板」。");
    ["pull", "entered", "go", "prev", "next", "help"].forEach((id) => { if ($(id)) $(id).disabled = state.busy; });
  };

  const refresh = async () => {
    const s = await api("/api/state").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (Array.isArray(s?.rows)) { state.rows = s.rows; state.index = s.index ?? 0; state.summary = s.summary ?? null; }
    if (s?.card) state.card = s.card;
    if (s?.howTo) state.howTo = s.howTo;
    if (s?.boardUrl && !$("link").value) $("link").value = s.boardUrl;
    render();
  };

  const runLine = async (line) => {
    const text = String(line || "").trim();
    if (!text || state.busy) return;
    state.busy = true; render();
    log(`> ${text}`);
    try {
      const r = await api("/api/cmd", { line: text });
      state.last = r;
      const msg = String(r?.hint || r?.reason || "").trim();
      if (r?.quit) { setHint("已退出", "ok"); log("已退出"); }
      else if (r?.ok) {
        setHint(msg || "完成", "ok");
        log(`✔ ${msg}${r.landed ? ` 偏差 ${r.landed.dist}m` : ""}`.trim());
      } else if (r?.skipped) {
        setHint(msg || "请先切到对应地图再传送", "skip");
        log(`⚠ ${msg}`);
      } else {
        setHint(msg || "失败，看下面日志", "err");
        log(`✘ ${msg || "unknown"}`);
      }
    } catch (e) {
      setHint(String(e?.message ?? e), "err");
      log(`✘ ${String(e?.message ?? e)}`);
    } finally {
      state.busy = false;
      await refresh().catch(() => {});
    }
  };

  $("pull").onclick = () => runLine(`pull ${($("link").value || "").trim()}`.trim());
  $("entered").onclick = () => runLine("enter");
  $("go").onclick = () => runLine("tp");
  $("next").onclick = () => runLine("next");
  $("prev").onclick = () => runLine("prev");
  $("help").onclick = () => runLine("help");

  window.__rnBugTp = { state, refresh, log, runLine };
  render();
  setHint("请先点「拉看板」→「进游戏」→ 等加载完 →「传送现场」。不要点游戏出发。", "skip");
  log("拉看板 → 进游戏 → 传送到现场。地图不同时会提示，不会自动换图。");
  refresh();
  setInterval(() => { if (!state.busy) refresh().catch(() => {}); }, 4000);
})();
