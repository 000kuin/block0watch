// Block0 Watch, shared by both pages: the theme (set before first paint, so load this in <head>),
// the data-freshness pill and quick coin search in the top bar, and the sticky toolbar.
(() => {
  const root = document.documentElement;
  const KEY = "b0-theme";
  const mq = matchMedia("(prefers-color-scheme: dark)");
  const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const apply = () => {
    const s = stored();
    root.dataset.theme = s === "light" || s === "dark" ? s : mq.matches ? "dark" : "light";
  };
  apply();
  mq.addEventListener?.("change", apply);

  function syncToggle() {
    const t = document.getElementById("theme-toggle");
    if (!t) return;
    const label = root.dataset.theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
    t.setAttribute("aria-label", label);
    t.title = label;
  }

  // ---------------------------------------------------------------- freshness pill
  const ago = (s) => s < 90 ? `${Math.max(1, Math.round(s))}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago`
    : s < 172800 ? `${(s / 3600).toFixed(1)}h ago` : `${Math.round(s / 86400)} days ago`;
  // everyS: on the hosted site the data is rebuilt on a schedule (every 30 minutes) rather than
  // written live, so "fresh" means within one schedule plus some slack.
  let updatedAt = null, everyS = null, offline = false, polled = false;
  const snapshot = () => !!document.getElementById("snapshot");

  function paint() {
    const pill = document.getElementById("live");
    if (!pill) return;
    let dot = "", label, txt = "", title;
    const mins = everyS ? Math.round(everyS / 60) : 0;
    if (snapshot()) { dot = "accent"; label = "Snapshot"; title = "A saved copy of the data, not live."; }
    else if (!polled) { label = "Connecting"; }
    else if (offline) {
      const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
      dot = "critical"; label = "Offline"; txt = local ? " · local server not responding" : " · couldn't reach the site"; title = local ? "Start it with: node src/server.mjs" : "Check your connection and reload.";
    }
    else if (updatedAt == null) { dot = "warning"; label = "No data"; txt = everyS ? " · no data yet" : " · collector not started"; title = everyS ? "" : "Start it with: node src/collect.mjs"; }
    else if (everyS) {
      const age = Date.now() / 1000 - updatedAt;
      if (age < everyS + 1800) { dot = "good"; label = "Updated"; txt = ` ${ago(age)}`; title = `New data every ${mins} minutes. Updated ${ago(age)}.`; }
      else { dot = "warning"; label = "Stale"; txt = ` · last update ${ago(age)}`; title = `New data should arrive every ${mins} minutes; the last update is late.`; }
    }
    else {
      const age = Date.now() / 1000 - updatedAt;
      if (age < 180) { dot = "good"; label = "Live"; txt = ` · updated ${ago(age)}`; }
      else if (age < 1200) { label = "Updated"; txt = ` ${ago(age)}`; }
      else { dot = "warning"; label = "Stale"; txt = ` · last update ${ago(age)}`; title = "The collector may have stopped. Restart it with: node src/collect.mjs"; }
    }
    const d = document.createElement("i"); d.className = `dot ${dot}`; d.setAttribute("aria-hidden", "true");
    const b = document.createElement("b"); b.textContent = label;
    const s = document.createElement("span"); s.className = "txt"; s.textContent = txt;
    pill.replaceChildren(d, b, s);
    pill.title = title || `${label}${txt}`;
  }

  async function poll() {
    try {
      const r = await fetch("/api/status.json", { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      ({ updatedAt, everyS = null } = await r.json());
      offline = false;
    } catch {
      offline = true;
    }
    polled = true;
    paint();
  }

  // ---------------------------------------------------------------- quick coin search
  // A coin address, or a pump.fun / Solscan / other explorer link to one.
  const parseMint = (s) => {
    s = (s || "").trim();
    const m = s.match(/(?:coin|token|address|account)\/([1-9A-HJ-NP-Za-km-z]{32,44})/) || s.match(/^([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    return m ? m[1] : null;
  };
  function wireQuick() {
    const form = document.getElementById("quick");
    if (!form) return;
    const input = form.querySelector("input");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const mint = parseMint(input.value);
      if (!mint) { form.classList.add("bad"); input.setAttribute("aria-invalid", "true"); input.title = "Paste a coin address or a pump.fun link"; return; }
      location.href = `/check?mint=${encodeURIComponent(mint)}`;
    });
    input.addEventListener("input", () => { form.classList.remove("bad"); input.removeAttribute("aria-invalid"); input.title = ""; });
    // Pasting a valid address or link goes straight to the check.
    input.addEventListener("paste", () => setTimeout(() => { if (parseMint(input.value)) form.requestSubmit(); }, 0));
  }
  // "/" focuses the coin search (the top bar's, or the check page's own).
  addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t.closest?.("input, textarea, select, [contenteditable]")) return;
    const box = document.querySelector("#quick input") || document.getElementById("q");
    if (box && box.offsetParent) { e.preventDefault(); box.focus(); box.select(); }
  });

  // ---------------------------------------------------------------- sticky toolbar
  // Gets a background and border only once it's stuck under the top bar.
  function wireToolbar() {
    const bar = document.querySelector(".toolbar");
    if (!bar || !("IntersectionObserver" in window)) return;
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    bar.before(probe);
    // (On narrow screens the toolbar isn't sticky, so it never counts as stuck.)
    new IntersectionObserver(([e]) => bar.classList.toggle("stuck", !e.isIntersecting && e.boundingClientRect.top < 80 && getComputedStyle(bar).position === "sticky"),
      { rootMargin: "-62px 0px 0px 0px" }).observe(probe);
  }

  document.addEventListener("DOMContentLoaded", () => {
    wireQuick();
    wireToolbar();
    // The official contract address: Copy puts the full address on the clipboard.
    // Falls back to the older copy command where a browser blocks the clipboard API, and failing that
    // selects the address so it can be copied by hand.
    for (const b of document.querySelectorAll(".ca-copy")) b.addEventListener("click", async () => {
      const text = b.dataset.ca;
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch {
        const t = Object.assign(document.createElement("textarea"), { value: text });
        t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        document.body.append(t); t.select();
        try { ok = document.execCommand("copy"); } catch { /* not supported */ }
        t.remove();
      }
      if (!ok) {
        const addr = b.parentElement.querySelector(".ca-addr");
        if (addr) getSelection().selectAllChildren(addr);
      }
      b.textContent = ok ? "Copied" : "Selected: copy it";
      setTimeout(() => (b.textContent = "Copy"), ok ? 1600 : 3000);
    });
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, next); } catch { /* private mode: still switch for this page */ root.dataset.theme = next; }
      apply();
      if (root.dataset.theme !== next) root.dataset.theme = next;
      syncToggle();
      dispatchEvent(new Event("b0-theme"));
    });
    syncToggle();
    paint();
    if (!snapshot()) { poll(); setInterval(poll, 60000); setInterval(paint, 5000); }
  });
})();
