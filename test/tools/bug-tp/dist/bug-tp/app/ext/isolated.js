/* global BUG_TP_TOOL, chrome */
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "go" || !msg.job) return;
  const id = msg.job.id;
  const onRes = (ev) => {
    const d = ev.data;
    if (!d || d.source !== "bug-tp-res" || d.id !== id) return;
    window.removeEventListener("message", onRes);
    if (d.result?.retry) return;
    fetch(`${BUG_TP_TOOL}/api/go-result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(d.result || { ok: false, reason: "empty" }),
    }).catch(() => {});
  };
  window.addEventListener("message", onRes);
  window.postMessage({ source: "bug-tp-cmd", id, job: msg.job }, "*");
});
