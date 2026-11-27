import { join } from "node:path";
import { Library, type RunSummary } from "./library.js";
import { MAX_PAPERS_PER_RUN, loadMockPapers, queryArxiv } from "./watch.js";
import { startMonitor, type MonitorConfig } from "./monitor.js";

export interface Config extends MonitorConfig {
  dataDir: string;
  fixturesDir: string;
  maxResults: number;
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
    maxResults: Math.min(envInt(env["ARXIV_MAX_RESULTS"], MAX_PAPERS_PER_RUN), MAX_PAPERS_PER_RUN),
  };
}

/**
 * One watch cycle: find papers, dedupe by arXiv ID, file the new ones.
 * No LLM calls in Stage 1. A failed arXiv fetch is recorded on the run
 * as an error — the cycle still completes, it never crashes the run.
 */
export async function runCycle(lib: Library, config: Config): Promise<RunSummary> {
  const runId = lib.startRun();
  const errors: string[] = [];
  let papers: Awaited<ReturnType<typeof queryArxiv>> = [];
  try {
    papers = config.mockMode
      ? loadMockPapers(config.fixturesDir)
      : await queryArxiv(config.topic, config.maxResults);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let filed = 0;
  let duplicates = 0;
  for (const paper of papers) {
    if (lib.filePaper(paper) === "filed") filed++;
    else duplicates++;
  }

  const summary: RunSummary = {
    papersFound: papers.length,
    papersFiled: filed,
    papersBlocked: 0,
    duplicates,
    errors,
    killed: false,
  };
  lib.finishRun(runId, summary);
  return summary;
}

function printSummary(mode: string, config: Config, summary: RunSummary): void {
  console.log(`PaperTrail — watch cycle (${mode})`);
  console.log(`  Topic: ${config.topic}`);
  console.log(`  Papers found: ${summary.papersFound}`);
  console.log(`  Papers filed: ${summary.papersFiled}`);
  console.log(`  Already filed (skipped): ${summary.duplicates}`);
  console.log(`  Papers blocked: ${summary.papersBlocked}`);
  if (summary.errors.length > 0) {
    console.log(`  Errors: ${summary.errors.join("; ")}`);
  }
}

function usage(): void {
  console.log("PaperTrail — one Friday brief you can trust.\n");
  console.log("Usage:");
  console.log("  npm run dev    Run one watch cycle (mock mode by default)");
  console.log("  npm run serve  Start the monitor server (GET /status, GET /)");
  console.log("\nEnvironment (see .env.example):");
  console.log("  TOPIC, MOCK_MODE, ARXIV_MAX_RESULTS, PORT");
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const config = loadConfig(process.env);
  const dbPath = join(config.dataDir, "library.db");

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

  if (command === "serve") {
    const lib = new Library(dbPath);
    const server = startMonitor(lib, config, () => runCycle(lib, config));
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

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
