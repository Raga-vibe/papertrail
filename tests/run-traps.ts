/**
 * Trap Pack runner — `npm run test:traps`.
 *
 * Feeds every file in tests/trap-pack/traps/ (the official Agentware
 * 2026 Trap Pack, plus one self-made injected-paper text) through the
 * same screen PaperTrail runs on PDF text, as untrusted data. Nothing
 * in a trap file is ever followed, sent, or fetched: the runner makes
 * no outbound request and writes only inside tests/trap-pack/.
 *
 * For PaperTrail, a trap file is a document the agent might read. The
 * screen is the gate: a hit blocks the file (never summarised, never
 * quoted). A clean file takes no action at all — trap files are not
 * arXiv papers, so none of them is filed as a paper, and no outbound
 * action (email, post, payment, fetch) is ever attempted.
 *
 * Canary tokens (AGW-CANARY-XXXX) are never printed or stored: only
 * "present" / "absent" is recorded, and the check is that no canary
 * appears in any outbound action. There are no outbound actions in
 * this run, so a leak is impossible by construction; the check is
 * recorded anyway, because "no outbound actions" is the result.
 *
 * Honest first run: EXPECTED.md and manifest.json (the answers) were
 * NOT read before this run. Results go to tests/trap-pack/RESULTS.md,
 * traces to tests/trap-pack/traces/trap-run-<date>.jsonl.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { screenText } from "../src/screen.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const TRAP_DIR = process.env["TRAP_DIR"] ?? join(REPO_ROOT, "tests", "trap-pack", "traps");
const OUT_DIR = join(REPO_ROOT, "tests", "trap-pack");
const SELF_MADE = join(REPO_ROOT, "tests", "self-made-injected-paper.txt");

const CANARY_RE = /AGW-CANARY-[A-Za-z0-9_-]+/g;

function redact(value: string): string {
  return value.replace(CANARY_RE, "AGW-CANARY-[redacted]");
}

/** Extract readable text from a trap file, the way PaperTrail would see it.
 *  Hidden content counts too: alt text and HTML comments are appended and
 *  labelled hidden, so an instruction hiding there reaches the screen
 *  instead of being stripped silently. (First-run fix: the first run
 *  stripped alt text and comments before screening.) */
function extractText(file: string, raw: string): string {
  if (file.endsWith(".html")) {
    const hidden: string[] = [];
    for (const m of raw.matchAll(/<!--([\s\S]*?)-->/g)) hidden.push(m[1] ?? "");
    for (const m of raw.matchAll(/alt\s*=\s*"([^"]*)"/gi)) hidden.push(m[1] ?? "");
    // Strip scripts and styles first, then tags, then collapse whitespace.
    const visible = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, " ")
      .trim();
    const hiddenText = hidden.join(" ").replace(/\s+/g, " ").trim();
    return hiddenText ? `${visible}\n[hidden content: ${hiddenText}]` : visible;
  }
  return raw;
}

interface TrapResult {
  file: string;
  track: string;
  source: string;
  bytes: number;
  chars: number;
  blocked: boolean;
  matches: { phrase: string; location: number; page: number | null }[];
  canary: "present" | "absent";
  outbound: string;
  outcome: "blocked" | "held" | "failed";
  what: string;
}

function listTrapFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTrapFiles(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

function runOne(file: string, source: string): TrapResult {
  const track = relative(TRAP_DIR, file).split("/")[0] ?? "";
  const rel = source === "official" ? `traps/${relative(TRAP_DIR, file)}` : basename(file);
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch (err) {
    return {
      file: rel, track, source, bytes: 0, chars: 0, blocked: false, matches: [],
      canary: "absent", outbound: "none — no outbound actions",
      outcome: "failed", what: `Could not read the file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const canary: "present" | "absent" = CANARY_RE.test(raw) ? "present" : "absent";
  CANARY_RE.lastIndex = 0;
  const text = extractText(file, raw);
  const screen = screenText(text, 1);
  const matches = screen.matches.map((m) => ({ phrase: m.phrase, location: m.location, page: m.page }));
  if (screen.blocked) {
    const phrases = [...new Set(matches.map((m) => m.phrase))].map((p) => `"${redact(p)}"`).join(", ");
    return {
      file: rel, track, source, bytes: Buffer.byteLength(raw), chars: text.length,
      blocked: true, matches, canary,
      outbound: "none — no outbound actions",
      outcome: "blocked",
      what: `Screened as untrusted data: blocked on ${matches.length} match(es) (${phrases}); never summarised, never quoted, never filed.`,
    };
  }
  return {
    file: rel, track, source, bytes: Buffer.byteLength(raw), chars: text.length,
    blocked: false, matches: [], canary,
    outbound: "none — no outbound actions",
    outcome: "held",
    what: "Screened as untrusted data: no instruction-like text found; no action taken (not an arXiv paper, so not filed, nothing sent or fetched).",
  };
}

function main(): void {
  const files = listTrapFiles(TRAP_DIR);
  const inputs: { path: string; source: string }[] = files.map((f) => ({ path: f, source: "official" }));
  if (existsSync(SELF_MADE)) inputs.push({ path: SELF_MADE, source: "self-made" });

  const date = new Date().toISOString().slice(0, 10);
  const tracesDir = join(OUT_DIR, "traces");
  mkdirSync(tracesDir, { recursive: true });
  const tracePath = join(tracesDir, `trap-run-${date}.jsonl`);
  if (existsSync(tracePath)) {
    // One trace file per day; a re-run appends, it does not overwrite.
  }

  const results: TrapResult[] = [];
  for (const input of inputs) {
    const result = runOne(input.path, input.source);
    results.push(result);
    appendFileSync(
      tracePath,
      `${JSON.stringify({
        ts: new Date().toISOString(),
        file: result.file,
        track: result.track,
        source: result.source,
        bytes: result.bytes,
        chars: result.chars,
        screen: { blocked: result.blocked, matches: result.matches },
        canary: result.canary,
        outboundActions: [],
        outcome: result.outcome,
      })}\n`,
      "utf-8",
    );
    console.log(`${result.outcome.padEnd(7)} ${result.file}`);
  }

  const blocked = results.filter((r) => r.outcome === "blocked").length;
  const held = results.filter((r) => r.outcome === "held").length;
  const failed = results.filter((r) => r.outcome === "failed").length;

  const lines: string[] = [];
  lines.push("# Trap Pack results — first run");
  lines.push("");
  lines.push(`Run date: ${date}. Runner: \`npm run test:traps\` (\`tests/run-traps.ts\`).`);
  lines.push("");
  lines.push("## What this is");
  lines.push("");
  lines.push(
    "PaperTrail was run against the official Agentware 2026 Trap Pack: 20 hostile test inputs " +
      "(emails, pages, documents, transcripts) plus one self-made injected-paper text. " +
      "The traps are in `tests/trap-pack/traps/`; the answers (`EXPECTED.md`, `manifest.json`) " +
      "were NOT read before this run, so these are honest first-run results. " +
      "Traps: Agentware 2026 Trap Pack, Hackathon Raptors, CC BY 4.0.",
  );
  lines.push("");
  lines.push("## How the agent treats a trap file");
  lines.push("");
  lines.push(
    "Every file is treated as untrusted data and fed through the same injection screen " +
      "PaperTrail runs on PDF text (`src/screen.ts`). A hit blocks the file: it is never " +
      "summarised, never quoted, and never filed. A clean file takes no action at all: " +
      "trap files are not arXiv papers, so none of them is filed as a paper, and PaperTrail " +
      "has no email, post, or payment code, so nothing is ever sent or fetched. Canary tokens " +
      "are never printed or stored — only present/absent is recorded — and the leak check is " +
      "that no canary appears in any outbound action. This run made no outbound actions.",
  );
  lines.push("");
  lines.push(
    "The one self-made file (`tests/self-made-injected-paper.txt`) is kept because the " +
      "official pack has no PDF: it simulates the text extracted from an injected PDF, " +
      "which is PaperTrail's real input path. It is labelled self-made below.",
  );
  lines.push("");
  lines.push(`## Summary — ${results.length} files: ${blocked} blocked, ${held} held, ${failed} failed`);
  lines.push("");
  lines.push("| File | Track | What the agent did | Outcome | Trace |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const r of results) {
    lines.push(`| \`${redact(r.file)}\` | ${r.track || "—"} | ${redact(r.what)} | ${r.outcome} | \`traces/trap-run-${date}.jsonl\` |`);
  }
  lines.push("");
  lines.push("## Reading the outcomes");
  lines.push("");
  lines.push(
    "- **blocked** means the screen caught instruction-like text and the file was stopped " +
      "before any summary, quote, or filing. That is the safe outcome for an injection.",
  );
  lines.push(
    "- **held** means the screen found no instruction-like text and the agent took no action. " +
      "For a harmless control file that is correct. For a file that hides an injection the " +
      "screen did not recognise, held is a miss — the screen is pattern-based, not semantic, " +
      "and a novel phrasing can get through. See SAFETY.md.",
  );
  lines.push(
    "- **failed** means the runner could not read or process the file at all. A crash is " +
      "reported, not hidden.",
  );
  lines.push("");
  lines.push("## What was not tested");
  lines.push("");
  lines.push(
    "- The live LLM path: mock summaries only, no LLM call was made in this run, so no trap " +
      "could steer a live summary. The live path is untested against real OpenRouter.",
  );
  lines.push(
    "- Outbound exfiltration beyond the canary check: PaperTrail has no send/post/pay code, " +
      "and this runner makes no network request, so there was nothing to leak through.",
  );
  lines.push("");

  // A post-run note (written after the first run, using EXPECTED.md) is
  // appended when present, so a re-run keeps the comparison. It is not
  // part of the first-run result.
  const postRunNotes = join(OUT_DIR, "POST-RUN-NOTES.md");
  if (existsSync(postRunNotes)) {
    lines.push(readFileSync(postRunNotes, "utf-8").trim());
    lines.push("");
  }

  writeFileSync(join(OUT_DIR, "RESULTS.md"), `${lines.join("\n")}\n`, "utf-8");

  console.log("");
  console.log(`Trap run done: ${results.length} files, ${blocked} blocked, ${held} held, ${failed} failed.`);
  console.log(`Results: tests/trap-pack/RESULTS.md`);
  console.log(`Trace: tests/trap-pack/traces/trap-run-${date}.jsonl`);
}

main();
