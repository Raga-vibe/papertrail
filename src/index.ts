import { join } from "node:path";
import { Library, type RunSummary } from "./library.js";
import { MAX_PAPERS_PER_RUN, loadMockPapers, queryArxiv } from "./watch.js";
import { startMonitor, type MonitorConfig } from "./monitor.js";
import { buildBrief, type BriefResult } from "./brief.js";
import { ingestPaper } from "./ingest.js";
import { screenText } from "./screen.js";
import { extractiveSummary, summariseWithLlm, type LlmConfig } from "./summarise.js";
import { Trace } from "./trace.js";
import { KillSwitch } from "./kill.js";
import { MAX_LLM_CALLS_PER_PAPER, sleep, testPaperDelayMs } from "./safety.js";

export interface Config extends MonitorConfig {
  dataDir: string;
  fixturesDir: string;
  briefsDir: string;
  maxResults: number;
  /** "mock" is the current working path (Qeeb, Nov 27): extractive summaries, no LLM call. "llm" was tested live Nov 28, 2026 on Groq. */
  summaryMode: "mock" | "llm";
  llm: LlmConfig;
}

function envInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv, cwd: string = process.cwd()): Config {
  return {
    topic: env["TOPIC"]?.trim() || "autonomous AI agents safety",
    mockMode: (env["MOCK_MODE"] ?? "true").toLowerCase() !== "false",
    port: envInt(env["PORT"], 3000),
    dataDir: join(cwd, "data"),
    fixturesDir: join(cwd, "fixtures"),
    briefsDir: join(cwd, "briefs"),
    maxResults: Math.min(envInt(env["ARXIV_MAX_RESULTS"], MAX_PAPERS_PER_RUN), MAX_PAPERS_PER_RUN),
    summaryMode: (env["SUMMARY_MODE"]?.trim().toLowerCase() ?? "mock") === "llm" ? "llm" : "mock",
    llm: {
      apiKey: env["LLM_API_KEY"] ?? "",
      baseUrl: env["LLM_BASE_URL"]?.trim() || "https://openrouter.ai/api/v1",
      model: env["LLM_MODEL"]?.trim() || "google/gemma-4-26b-a4b-it:free",
    },
  };
}

/**
 * One watch cycle. Deterministic work runs before any LLM call, in order:
 * watch, dedupe, ingest, screen, summarise, verify quotes in code, file.
 * A blocked paper is never summarised. A failed download or a failed LLM
 * call marks that paper failed and the run continues. Nothing here sends,
 * posts, or pays anything.
 *
 * The kill switch is checked before every paper and before every tool
 * call (ingest, summarise). When it fires, the run stops at once: no
 * further paper is touched, no LLM call is made, and the run is recorded
 * with killed: true. Caps enforced here: at most 10 papers per run
 * (MAX_PAPERS_PER_RUN, enforced when the papers are fetched), at most
 * 1 LLM summary per paper (up to 3 attempts inside it on transient
 * failures; a 429 waits 65s, past the per-minute window).
 */
export async function runCycle(
  lib: Library,
  config: Config,
  killSwitch?: KillSwitch,
): Promise<RunSummary> {
  const kill = killSwitch ?? new KillSwitch(config.dataDir);
  const runId = lib.startRun();
  const trace = new Trace(runId, join(config.dataDir, "traces"));
  const errors: string[] = [];
  let killed = false;
  let llmCalls = 0;

  // A kill requested before the run starts: do no work at all.
  if (kill.isKilled()) {
    killed = true;
    errors.push("Run stopped by the kill switch before it started.");
    trace.log("kill", `run ${runId}`, "kill switch active before run start, no work done", "blocked");
  }

  let papers: Awaited<ReturnType<typeof queryArxiv>> = [];
  if (!killed) {
    try {
      papers = config.mockMode
        ? loadMockPapers(config.fixturesDir)
        : await queryArxiv(config.topic, config.maxResults);
      trace.log(
        "watch",
        config.mockMode ? `fixtures in ${config.fixturesDir}` : `arXiv topic "${config.topic}"`,
        `${papers.length} papers found`,
        "ok",
        { papersFound: papers.length },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(message);
      trace.log("watch", config.mockMode ? "fixtures" : "arXiv API", message, "failed");
    }
  }

  let filed = 0;
  let blocked = 0;
  let failed = 0;
  let duplicates = 0;
  let updated = 0;
  let verifiedQuotes = 0;
  let droppedQuotes = 0;

  for (const paper of papers) {
    // Kill check before every paper, and before every tool call below.
    if (kill.isKilled()) {
      killed = true;
      errors.push("Run stopped by the kill switch mid-run.");
      trace.log("kill", `run ${runId}`, `stopped before ${paper.arxiv_id}`, "blocked");
      break;
    }
    // Test-only pause between papers so a kill can land mid-run
    // (TEST_PAPER_DELAY_MS, 0 in normal use).
    const delay = testPaperDelayMs();
    if (delay > 0) await sleep(delay);
    if (kill.isKilled()) {
      killed = true;
      errors.push("Run stopped by the kill switch mid-run.");
      trace.log("kill", `run ${runId}`, `stopped before ${paper.arxiv_id}`, "blocked");
      break;
    }

    const existing = lib.getPaperByArxivId(paper.arxiv_id);
    // Already filed with a summary, or already blocked/failed: skip it.
    // Filed in Stage 1 with no summary yet: backfill it through Stage 2
    // without counting it as newly filed.
    let paperId: number | null = null;
    let isBackfill = false;
    if (existing) {
      if (existing.summary || existing.status !== "filed") {
        duplicates += 1;
        trace.log("dedupe", paper.arxiv_id, "already in library, skipped", "skipped");
        continue;
      }
      paperId = existing.id;
      isBackfill = true;
    } else {
      if (lib.filePaper(paper) === "duplicate") {
        duplicates += 1;
        continue;
      }
      paperId = lib.getPaperId(paper.arxiv_id);
      if (paperId === null) {
        errors.push(`Could not file ${paper.arxiv_id}`);
        continue;
      }
    }
    trace.log("file", paper.arxiv_id, isBackfill ? "backfill: already filed, no summary yet" : "filed", "ok");

    // Kill check before the ingest tool call.
    if (kill.isKilled()) {
      killed = true;
      errors.push("Run stopped by the kill switch mid-run.");
      trace.log("kill", `run ${runId}`, `stopped before ingesting ${paper.arxiv_id}`, "blocked");
      break;
    }

    // 1. Ingest: PDF to disk, text extracted.
    let ingested;
    try {
      ingested = await ingestPaper(paper, {
        papersDir: join(config.dataDir, "papers"),
        fixturesDir: config.fixturesDir,
        mockMode: config.mockMode,
      });
      trace.log(
        "ingest",
        paper.pdf_url,
        `${ingested.pageCount} pages, ${ingested.text.length} chars extracted`,
        "ok",
        { pageCount: ingested.pageCount, chars: ingested.text.length },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed += 1;
      errors.push(`${paper.arxiv_id}: ${message}`);
      lib.updatePaper(paperId, { status: "failed", blockedReason: message });
      trace.log("ingest", paper.pdf_url, message, "failed");
      continue;
    }
    lib.updatePaper(paperId, {
      pdfPath: ingested.pdfPath,
      textPath: ingested.textPath,
      pageCount: ingested.pageCount,
    });

    // 2. Screen: PDF text is untrusted data. A hit blocks, never summarises.
    const screen = screenText(ingested.text, ingested.pageCount);
    if (screen.blocked) {
      blocked += 1;
      const reason = screen.matches.map((m) => `"${m.phrase}" (page ${m.page ?? "?"})`).join("; ");
      lib.updatePaper(paperId, {
        status: "blocked",
        screenResult: JSON.stringify(screen.matches),
        blockedReason: reason,
      });
      trace.log("screen", `${paper.arxiv_id}: ${ingested.text.length} chars scanned`, `blocked: ${reason}`, "blocked", {
        matches: screen.matches.length,
      });
      continue;
    }
    lib.updatePaper(paperId, { screenResult: JSON.stringify([]) });
    trace.log("screen", `${paper.arxiv_id}: ${ingested.text.length} chars scanned`, "clean, no instruction-like text", "ok");

    // 3. Summarise: mock extractive summaries by default (SUMMARY_MODE=mock).
    // Live LLM summaries need SUMMARY_MODE=llm and a key; tested live
    // Nov 28, 2026 against Groq (openai/gpt-oss-120b), 3 of 3 filed.
    // Kill check before the tool call, and the 1-call-per-paper cap.
    if (kill.isKilled()) {
      killed = true;
      errors.push("Run stopped by the kill switch mid-run.");
      trace.log("kill", `run ${runId}`, `stopped before summarising ${paper.arxiv_id}`, "blocked");
      break;
    }
    try {
      const useLlm = config.summaryMode === "llm" && !config.mockMode;
      if (useLlm) {
        llmCalls += 1;
        if (llmCalls > papers.length * MAX_LLM_CALLS_PER_PAPER) {
          throw new Error(`LLM call cap exceeded: more than ${MAX_LLM_CALLS_PER_PAPER} call per paper`);
        }
      }
      const summary =
        useLlm
          ? await summariseWithLlm(ingested.text, paper.title, config.llm)
          : extractiveSummary(ingested.text);
      verifiedQuotes += summary.quotes.length;
      droppedQuotes += summary.droppedQuotes.length;
      lib.updatePaper(paperId, { summary: summary.bullets, summarySource: summary.source });
      lib.saveQuotes(paperId, [...summary.quotes, ...summary.droppedQuotes]);
      trace.log(
        "summarise",
        `${paper.arxiv_id} via ${summary.source}${summary.model ? ` (${summary.model})` : ""}`,
        `${summary.bullets.length} bullets, ${summary.quotes.length} verified quotes, ${summary.droppedQuotes.length} dropped`,
        "ok",
        {
          source: summary.source,
          model: summary.model,
          verifiedQuotes: summary.quotes.length,
          droppedQuotes: summary.droppedQuotes.length,
        },
      );
      if (isBackfill) updated += 1;
      else filed += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failed += 1;
      errors.push(`${paper.arxiv_id}: ${message}`);
      lib.updatePaper(paperId, { status: "failed", blockedReason: message });
      trace.log("summarise", paper.arxiv_id, message, "failed");
      continue;
    }
  }

  const summary: RunSummary = {
    papersFound: papers.length,
    papersFiled: filed,
    papersBlocked: blocked,
    duplicates,
    failed,
    updated,
    verifiedQuotes,
    droppedQuotes,
    errors,
    killed,
  };
  lib.finishRun(runId, summary);
  trace.log(
    "run-summary",
    `run ${runId}`,
    `${papers.length} found, ${filed} filed, ${updated} updated, ${blocked} blocked, ${failed} failed, ${duplicates} skipped, ${verifiedQuotes} verified quotes, ${droppedQuotes} dropped, killed: ${killed}`,
    killed ? "blocked" : errors.length > 0 ? "failed" : "ok",
    { ...summary },
  );
  return summary;
}

function printSummary(mode: string, config: Config, summary: RunSummary): void {
  console.log(`PaperTrail — watch cycle (${mode})`);
  console.log(`  Topic: ${config.topic}`);
  console.log(`  Papers found: ${summary.papersFound}`);
  console.log(`  Papers filed: ${summary.papersFiled}`);
  if (summary.updated > 0) console.log(`  Papers updated (Stage 1 backfill): ${summary.updated}`);
  console.log(`  Already filed (skipped): ${summary.duplicates}`);
  console.log(`  Papers blocked: ${summary.papersBlocked}`);
  console.log(`  Papers failed: ${summary.failed}`);
  console.log(`  Verified quotes: ${summary.verifiedQuotes}`);
  console.log(`  Dropped quotes: ${summary.droppedQuotes}`);
  if (summary.killed) console.log("  Killed: yes — stopped by the kill switch");
  if (summary.errors.length > 0) {
    console.log(`  Errors: ${summary.errors.join("; ")}`);
  }
}

function printBrief(result: BriefResult): void {
  console.log(`PaperTrail — Friday brief`);
  console.log(`  File: ${result.path}`);
  console.log(`  Papers in this brief: ${result.papers.length}`);
  console.log(`  Blocked or failed: ${result.blocked.length}`);
  if (result.isEmpty) console.log("  Nothing new since the last brief.");
}

function usage(): void {
  console.log("PaperTrail — one Friday brief you can trust.\n");
  console.log("Usage:");
  console.log("  npm run dev    Run one watch cycle (mock mode by default)");
  console.log("  npm run brief  Build the Friday brief from papers filed since the last brief");
  console.log("  npm run serve  Start the monitor server (GET /status, GET /, GET /library, GET /briefs)");
  console.log("  npm run kill       Stop any running cycle at once (POST /kill does the same)");
  console.log("  npm run reset-kill Clear the kill flag so a new run can start (never automatic)");
  console.log("\nEnvironment (see .env.example):");
  console.log("  TOPIC, MOCK_MODE, ARXIV_MAX_RESULTS, PORT");
  console.log("  SUMMARY_MODE=mock (default, extractive summaries, no LLM) or llm (live summaries)");
  console.log("  LLM_API_KEY, LLM_BASE_URL, LLM_MODEL (live summaries only; mock mode needs no key)");
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const config = loadConfig(process.env);
  const dbPath = join(config.dataDir, "library.db");

  // Kill switch commands: explicit operator actions, never automatic.
  if (command === "kill") {
    const kill = new KillSwitch(config.dataDir);
    const info = kill.requestKill(process.argv[3] ?? "operator kill via CLI");
    console.log(`PaperTrail — kill switch active (KILL file: ${kill.filePath})`);
    console.log(`  Requested at: ${info.at}`);
    console.log(`  Reason: ${info.reason}`);
    console.log("  Running cycles stop at once. Clear it with: npm run reset-kill");
    return;
  }
  if (command === "reset-kill") {
    const kill = new KillSwitch(config.dataDir);
    const had = kill.clearKill();
    console.log(had ? "PaperTrail — kill switch cleared, new runs can start." : "PaperTrail — kill switch was not active.");
    return;
  }

  if (command === "run") {
    const lib = new Library(dbPath);
    try {
      const summary = await runCycle(lib, config);
      printSummary(config.mockMode ? "mock" : "live arXiv", config, summary);
    } finally {
      lib.close();
    }
    return;
  }

  if (command === "brief") {
    const lib = new Library(dbPath);
    try {
      const result = buildBrief(lib, { briefsDir: config.briefsDir, topic: config.topic });
      printBrief(result);
    } finally {
      lib.close();
    }
    return;
  }

  if (command === "serve") {
    const lib = new Library(dbPath);
    const kill = new KillSwitch(config.dataDir);
    const server = startMonitor(lib, config, {
      runCycle: () => runCycle(lib, config, kill),
      buildBrief: () => buildBrief(lib, { briefsDir: config.briefsDir, topic: config.topic }),
      killSwitch: kill,
    });
    const shutdown = () => {
      server.close(() => {
        lib.close();
        process.exit(0);
      });
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  usage();
  process.exitCode = 1;
}

import { pathToFileURL } from "node:url";

// Only run the CLI when this file is the entry point, so other modules
// (and tests) can import runCycle and loadConfig without side effects.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
