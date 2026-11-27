import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Library, RunSummary } from "./library.js";

export interface MonitorConfig {
  topic: string;
  mockMode: boolean;
  port: number;
}

type RunCycle = () => Promise<RunSummary>;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(payload);
}

function statusPayload(lib: Library, config: MonitorConfig): Record<string, unknown> {
  const lastRun = lib.getLastRun();
  const counts = lib.countByStatus();
  const papers = lib.listPapers().map((p) => {
    const quotes = lib.getQuotes(p.id);
    return {
      ...p,
      summaryBullets: p.summary ? p.summary.length : 0,
      verifiedQuotes: quotes.filter((q) => q.verified).length,
      droppedQuotes: quotes.filter((q) => !q.verified).length,
    };
  });
  return {
    ok: true,
    topic: config.topic,
    mockMode: config.mockMode,
    // Last run, or null before the first run.
    lastRunAt: lastRun?.finished_at ?? lastRun?.started_at ?? null,
    lastRun,
    papersFound: lastRun?.papers_found ?? 0,
    papersFiled: lastRun?.papers_filed ?? 0,
    papersBlocked: lastRun?.papers_blocked ?? 0,
    errors: lastRun?.errors ?? [],
    // Stage 1 runs are synchronous: a cycle files everything it finds
    // before it returns, so nothing ever waits in a queue.
    queue: [] as string[],
    papers,
  };
}

/**
 * The status page. Dark-first, one accent (sky blue), Inter Variable.
 * Design tokens in three layers: primitives, semantic, component.
 * No raw hex in component rules — components use semantic variables only.
 */
function statusPage(topic: string): string {
  return '<!DOCTYPE html>\n'
    + '<html lang="en">\n'
    + '<head>\n'
    + '<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>PaperTrail — Status</title>\n'
    + '<link rel="preconnect" href="https://fonts.googleapis.com">\n'
    + '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n'
    + '<link href="https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&display=swap" rel="stylesheet">\n'
    + '<style>\n'
    // Layer 1 — primitives. The only place raw hex lives.
    + ':root {\n'
    + '  --navy-950: #060d18;\n'
    + '  --navy-900: #0a1626;\n'
    + '  --navy-800: #12263f;\n'
    + '  --navy-700: #1e3a5f;\n'
    + '  --navy-600: #2a4a73;\n'
    + '  --sky-400: #38bdf8;\n'
    + '  --sky-300: #7dd3fc;\n'
    + '  --red-600: #dc2626;\n'
    + '  --red-400: #f87171;\n'
    + '  --slate-50: #f8fafc;\n'
    + '  --slate-300: #cbd5e1;\n'
    + '  --slate-400: #94a3b8;\n'
    + '  --slate-500: #64748b;\n'
    // Layer 2 — semantic tokens.
    + '  --bg-app: var(--navy-900);\n'
    + '  --bg-card: var(--navy-800);\n'
    + '  --bg-card-hover: var(--navy-700);\n'
    + '  --border: var(--navy-700);\n'
    + '  --border-strong: var(--navy-600);\n'
    + '  --text-primary: var(--slate-50);\n'
    + '  --text-muted: var(--slate-400);\n'
    + '  --text-faint: var(--slate-500);\n'
    + '  --accent: var(--sky-400);\n'
    + '  --accent-hover: var(--sky-300);\n'
    + '  --accent-contrast: var(--navy-950);\n'
    + '  --danger: var(--red-600);\n'
    + '  --danger-text: var(--red-400);\n'
    + '  --focus-ring: var(--sky-400);\n'
    // Layer 3 — component tokens.
    + '  --radius-card: 12px;\n'
    + '  --radius-control: 8px;\n'
    + '  --transition: 200ms ease;\n'
    + '  --font: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;\n'
    + '}\n'
    + '* { box-sizing: border-box; }\n'
    + 'body { margin: 0; background: var(--bg-app); color: var(--text-primary); font-family: var(--font); line-height: 1.6; -webkit-font-smoothing: antialiased; }\n'
    + 'a { color: var(--accent); text-decoration: none; }\n'
    + 'a:hover { color: var(--accent-hover); text-decoration: underline; }\n'
    + ':focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }\n'
    + '.wrap { max-width: 1024px; margin: 0 auto; padding: 32px 20px 64px; }\n'
    + 'header { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; margin-bottom: 8px; }\n'
    + '.mark { width: 40px; height: 40px; border: 1px solid var(--border-strong); border-radius: var(--radius-control); display: grid; place-items: center; color: var(--accent); background: var(--bg-card); flex: none; }\n'
    + 'h1 { font-size: 28px; line-height: 1.2; margin: 0; letter-spacing: -0.02em; }\n'
    + '.subtitle { color: var(--text-muted); margin: 0 0 28px; max-width: 640px; }\n'
    + '.chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); border-radius: 999px; padding: 3px 12px; font-size: 13px; color: var(--text-muted); background: var(--bg-card); }\n'
    + '.chip .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex: none; }\n'
    + '.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 16px; margin-bottom: 28px; }\n'
    + '.card { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-card); padding: 18px 20px; transition: border-color var(--transition); }\n'
    + '.card:hover { border-color: var(--border-strong); }\n'
    + '.card .label { font-size: 13px; font-weight: 600; color: var(--text-muted); margin: 0 0 4px; }\n'
    + '.card .value { font-size: 28px; font-weight: 700; line-height: 1.2; margin: 0; letter-spacing: -0.02em; }\n'
    + '.card .value.accent { color: var(--accent); }\n'
    + '.card .value.danger { color: var(--danger-text); }\n'
    + '.card .sub { font-size: 13px; color: var(--text-faint); margin: 4px 0 0; }\n'
    + '.actions { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 28px; }\n'
    + 'button { font-family: var(--font); font-size: 15px; font-weight: 600; border-radius: var(--radius-control); padding: 10px 18px; cursor: pointer; transition: background var(--transition), border-color var(--transition), color var(--transition); display: inline-flex; align-items: center; gap: 8px; }\n'
    + 'button:disabled { opacity: 0.55; cursor: wait; }\n'
    + '.btn-primary { background: var(--accent); color: var(--accent-contrast); border: 1px solid transparent; }\n'
    + '.btn-primary:hover:not(:disabled) { background: var(--accent-hover); }\n'
    + '.btn-secondary { background: var(--bg-card); color: var(--text-primary); border: 1px solid var(--border-strong); }\n'
    + '.btn-secondary:hover:not(:disabled) { border-color: var(--accent); }\n'
    + 'h2 { font-size: 18px; margin: 0 0 12px; }\n'
    + '.panel { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius-card); overflow: hidden; }\n'
    + '.panel-inner { padding: 20px; }\n'
    + '.table-wrap { overflow-x: auto; }\n'
    + '@media (max-width: 640px) {\n'
    + '  thead { display: none; }\n'
    + '  table, tbody, tr, td { display: block; width: 100%; }\n'
    + '  tbody tr { border-bottom: 1px solid var(--border); padding: 12px 16px; }\n'
    + '  tbody tr:last-child { border-bottom: none; }\n'
    + '  td { border-bottom: none; padding: 2px 0; }\n'
    + '  td[data-label]::before { content: attr(data-label) ": "; font-size: 13px; font-weight: 600; color: var(--text-muted); }\n'
    + '}\n'
    + 'table { width: 100%; border-collapse: collapse; font-size: 15px; }\n'
    + 'th, td { text-align: left; padding: 12px 16px; border-bottom: 1px solid var(--border); vertical-align: top; }\n'
    + 'th { font-size: 13px; color: var(--text-muted); font-weight: 600; }\n'
    + 'tr:last-child td { border-bottom: none; }\n'
    + 'tbody tr { transition: background var(--transition); }\n'
    + 'tbody tr:hover { background: var(--bg-card-hover); }\n'
    + '.meta { color: var(--text-muted); font-size: 13px; }\n'
    + '.status-pill { display: inline-block; font-size: 12px; font-weight: 600; border: 1px solid var(--border-strong); border-radius: 999px; padding: 2px 10px; color: var(--accent); }\n'
    + '.status-pill.blocked { color: var(--danger-text); border-color: var(--danger); }\n'
    + '.empty, .error-state { text-align: center; padding: 40px 20px; }\n'
    + '.empty p, .error-state p { color: var(--text-muted); margin: 0 0 16px; }\n'
    + '.skeleton-row { display: flex; gap: 16px; padding: 14px 20px; border-bottom: 1px solid var(--border); }\n'
    + '.skeleton { height: 16px; border-radius: 6px; background: var(--bg-card-hover); animation: shimmer 1.2s ease-in-out infinite; }\n'
    + '@keyframes shimmer { 0%, 100% { opacity: 0.5; } 50% { opacity: 1; } }\n'
    + '.toast-region { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 8px; z-index: 10; width: min(480px, calc(100vw - 40px)); }\n'
    + '.toast { background: var(--bg-card); border: 1px solid var(--border-strong); border-left: 3px solid var(--accent); border-radius: var(--radius-control); padding: 12px 16px; font-size: 14px; }\n'
    + '.toast.error { border-left-color: var(--danger); }\n'
    + 'footer { margin-top: 28px; color: var(--text-faint); font-size: 13px; }\n'
    + '@media (max-width: 480px) { h1 { font-size: 24px; } .wrap { padding: 20px 16px 48px; } }\n'
    + '@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }\n'
    + '</style>\n'
    + '</head>\n'
    + '<body>\n'
    + '<div class="wrap">\n'
    + '  <header>\n'
    + '    <span class="mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 13h6M9 17h6"/></svg></span>\n'
    + '    <h1>PaperTrail</h1>\n'
    + '    <span class="chip"><span class="dot" aria-hidden="true"></span><span id="modeBadge">Loading</span></span>\n'
    + '    <span class="chip" id="topicChip"></span>\n'
    + '  </header>\n'
    + '  <p class="subtitle">One Friday brief you can trust. PaperTrail watches arXiv for one topic, verifies every quote, and files each paper.</p>\n'
    + '  <section class="cards" aria-label="Run status">\n'
    + '    <div class="card"><p class="label">Last run</p><p class="value" id="lastRun" style="font-size:20px">—</p><p class="sub" id="lastRunSub">No runs yet</p></div>\n'
    + '    <div class="card"><p class="label">Papers found</p><p class="value" id="statFound">—</p></div>\n'
    + '    <div class="card"><p class="label">Papers filed</p><p class="value accent" id="statFiled">—</p></div>\n'
    + '    <div class="card"><p class="label">Blocked</p><p class="value" id="statBlocked">—</p></div>\n'
    + '    <div class="card"><p class="label">Errors</p><p class="value" id="statErrors">—</p></div>\n'
    + '  </section>\n'
    + '  <div class="actions">\n'
    + '    <button type="button" class="btn-primary" id="runBtn"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>Run watch cycle</button>\n'
    + '    <button type="button" class="btn-secondary" id="refreshBtn">Refresh</button>\n'
    + '  </div>\n'
    + '  <h2>Library</h2>\n'
    + '  <section class="panel" id="libraryPanel" aria-live="polite"></section>\n'
    + '  <footer>Stage 2 — watch, dedupe, PDF ingest, injection screen, summaries with quotes verified in code, JSONL trace. Mock mode uses the 3 real seed papers in fixtures/ and needs no key; live summaries use OpenRouter (google/gemma-4-26b-a4b-it:free) with LLM_API_KEY. The Friday brief arrives in Stage 3.</footer>\n'
    + '</div>\n'
    + '<div class="toast-region" id="toasts" aria-live="polite"></div>\n'
    + '<script>\n'
    + 'var panel = document.getElementById("libraryPanel");\n'
    + 'var toasts = document.getElementById("toasts");\n'
    + 'function toast(msg, isError) {\n'
    + '  var el = document.createElement("div");\n'
    + '  el.className = "toast" + (isError ? " error" : "");\n'
    + '  el.textContent = msg;\n'
    + '  toasts.appendChild(el);\n'
    + '  setTimeout(function () { el.remove(); }, 5000);\n'
    + '}\n'
    + 'function esc(s) { return String(s).replace(/[&<>"\']/g, function (c) { return {"&":"&amp;","<":"&lt;",">":"&gt;",\'"\':"&quot;","\'":"&#39;"}[c]; }); }\n'
    + 'function showSkeleton() {\n'
    + '  var html = "";\n'
    + '  for (var i = 0; i < 3; i++) {\n'
    + '    html += \'<div class="skeleton-row"><div class="skeleton" style="flex:2"></div><div class="skeleton" style="flex:1"></div><div class="skeleton" style="width:90px"></div></div>\';\n'
    + '  }\n'
    + '  panel.innerHTML = html;\n'
    + '}\n'
    + 'function render(data) {\n'
    + '  document.getElementById("modeBadge").textContent = data.mockMode ? "Mock mode" : "Live arXiv";\n'
    + '  document.getElementById("topicChip").textContent = "Topic: " + data.topic;\n'
    + '  var lastRun = data.lastRun;\n'
    + '  document.getElementById("lastRun").textContent = lastRun && lastRun.finished_at ? new Date(lastRun.finished_at).toLocaleString() : "—";\n'
    + '  document.getElementById("lastRunSub").textContent = lastRun ? ("Run #" + lastRun.id + (lastRun.errors.length ? " · " + lastRun.errors.length + " error(s)" : " · clean")) : "No runs yet";\n'
    + '  document.getElementById("statFound").textContent = String(data.papersFound);\n'
    + '  document.getElementById("statFiled").textContent = String(data.papersFiled);\n'
    + '  var blockedEl = document.getElementById("statBlocked");\n'
    + '  blockedEl.textContent = String(data.papersBlocked);\n'
    + '  blockedEl.classList.toggle("danger", data.papersBlocked > 0);\n'
    + '  var errEl = document.getElementById("statErrors");\n'
    + '  errEl.textContent = String(data.errors.length);\n'
    + '  errEl.classList.toggle("danger", data.errors.length > 0);\n'
    + '  var papers = data.papers || [];\n'
    + '  if (papers.length === 0) {\n'
    + '    panel.innerHTML = \'<div class="empty"><p>No papers filed yet. Run a watch cycle to check arXiv for your topic.</p><button type="button" class="btn-primary" id="emptyRunBtn">Run watch cycle</button></div>\';\n'
    + '    document.getElementById("emptyRunBtn").addEventListener("click", runCycle);\n'
    + '    return;\n'
    + '  }\n'
    + '  var rows = papers.map(function (p) {\n'
    + '    var date = p.published ? new Date(p.published).toLocaleDateString() : "";\n'
    + '    var pill = p.status === "blocked" ? \'<span class="status-pill blocked">blocked</span>\' : (p.status === "failed" ? \'<span class="status-pill blocked">failed</span>\' : \'<span class="status-pill">filed</span>\');\n'
    + '    var detail = "";\n'
    + '    if (p.status === "blocked" || p.status === "failed") {\n'
    + '      detail = \'<div class="meta">\' + esc(p.blocked_reason || p.status) + \'</div>\';\n'
    + '    } else if (p.summaryBullets) {\n'
    + '      detail = \'<div class="meta">\' + esc(String(p.summaryBullets)) + \' bullets · \' + esc(String(p.verifiedQuotes)) + \' verified quotes\' + (p.droppedQuotes ? \' · \' + esc(String(p.droppedQuotes)) + \' dropped\' : \'\') + (p.summary_source ? \' · \' + esc(p.summary_source) : \'\') + \'</div>\';\n'
    + '    }\n'
    + '    return "<tr><td><a href=\\"" + esc(p.source_url) + "\\" target=\\"_blank\\" rel=\\"noopener\\">" + esc(p.title) + "</a><div class=\\"meta\\">" + esc(p.authors.join(", ")) + "</div>" + detail + "</td><td data-label=\\"Published\\">" + esc(date) + "</td><td data-label=\\"arXiv ID\\">" + esc(p.arxiv_id) + "</td><td data-label=\\"Status\\">" + pill + "</td></tr>";\n'
    + '  }).join("");\n'
    + '  panel.innerHTML = \'<div class="table-wrap"><table><thead><tr><th>Paper</th><th>Published</th><th>arXiv ID</th><th>Status</th></tr></thead><tbody>\' + rows + "</tbody></table></div>";\n'
    + '}\n'
    + 'function showError() {\n'
    + '  panel.innerHTML = \'<div class="error-state"><p>Could not load the library. The monitor may have restarted.</p><button type="button" class="btn-secondary" id="retryBtn">Retry</button></div>\';\n'
    + '  document.getElementById("retryBtn").addEventListener("click", loadStatus);\n'
    + '}\n'
    + 'function loadStatus() {\n'
    + '  showSkeleton();\n'
    + '  fetch("/status").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })\n'
    + '    .then(render)\n'
    + '    .catch(function () { showError(); });\n'
    + '}\n'
    + 'function runCycle() {\n'
    + '  var btn = document.getElementById("runBtn");\n'
    + '  btn.disabled = true;\n'
    + '  fetch("/run", { method: "POST" }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })\n'
    + '    .then(function (res) {\n'
    + '      btn.disabled = false;\n'
    + '      if (res.ok) {\n'
    + '        toast("Run finished: " + res.d.papersFound + " found, " + res.d.papersFiled + " filed, " + res.d.duplicates + " already filed.");\n'
    + '        loadStatus();\n'
    + '      } else {\n'
    + '        toast(res.d.error || "Run failed.", true);\n'
    + '      }\n'
    + '    })\n'
    + '    .catch(function () { btn.disabled = false; toast("Run failed: could not reach the monitor.", true); });\n'
    + '}\n'
    + 'document.getElementById("runBtn").addEventListener("click", runCycle);\n'
    + 'document.getElementById("refreshBtn").addEventListener("click", loadStatus);\n'
    + 'loadStatus();\n'
    + '</script>\n'
    + '</body>\n'
    + '</html>\n';
}

export function startMonitor(
  lib: Library,
  config: MonitorConfig,
  runCycle: RunCycle,
): ReturnType<typeof createServer> {
  let running = false;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/status") {
      sendJson(res, 200, statusPayload(lib, config));
      return;
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(statusPage(config.topic));
      return;
    }
    if (req.method === "POST" && url.pathname === "/run") {
      if (running) {
        sendJson(res, 409, { error: "A watch cycle is already running." });
        return;
      }
      running = true;
      runCycle()
        .then((summary) => sendJson(res, 200, summary))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 500, { error: message });
        })
        .finally(() => {
          running = false;
        });
      return;
    }
    sendJson(res, 404, { error: `Not found: ${url.pathname}` });
  });

  server.listen(config.port, () => {
    console.log(`PaperTrail monitor listening on http://localhost:${config.port}`);
  });
  return server;
}
