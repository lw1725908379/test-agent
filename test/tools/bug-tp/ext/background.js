/* global BUG_TP_TOOL, chrome */
importScripts("config.js");

let lastId = "";

async function sendJob(job) {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (!t.id || !t.url || !t.url.includes("zaohua.top")) continue;
    chrome.tabs.sendMessage(t.id, { type: "go", job }).catch(() => {});
  }
}

async function tick() {
  try {
    const r = await fetch(`${BUG_TP_TOOL}/api/pending-go`);
    const j = await r.json();
    if (!j?.job) {
      lastId = "";
      return;
    }
    const id = String(j.job.id);
    if (id === lastId) return;
    lastId = id;
    await sendJob(j.job);
  } catch {
    /* 工具未启动 */
  }
}

setInterval(tick, 800);
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === "complete" && tab.url && tab.url.includes("zaohua.top")) lastId = "";
});
