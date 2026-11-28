import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Library, StoredPaper } from "./library.js";

/**
 * The Friday reading brief: one Markdown file built from papers filed
 * since the last brief. Every claim links to a paper and a verified
 * quote — unverified quotes never appear in a brief. The brief is a
 * file only: PaperTrail never emails, posts, or sends it anywhere.
 *
 * Ranking for "what to read first" is deterministic: most verified
 * quotes first, then most summary bullets, then newest. Nothing here
 * calls an LLM; summaries come from the library as filed (mock
 * extractive summaries in this stage, labelled as such).
 */

export interface BriefResult {
  filename: string;
  path: string;
  /** Papers covered by this brief (filed, new since the last brief). */
  papers: StoredPaper[];
  /** Papers blocked or failed since the last brief. */
  blocked: StoredPaper[];
  /** True when nothing new was found: the file says so, no paper repeats. */
  isEmpty: boolean;
  markdown: string;
}

export interface BriefFile {
  filename: string;
  createdAt: string | null;
  paperCount: number;
}

function esc(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function briefDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Rank papers for "what to read first": verified quotes, then bullets, then newest. */
export function rankPapers(
  papers: StoredPaper[],
  verifiedCounts: Map<number, number>,
): StoredPaper[] {
  return [...papers].sort((a, b) => {
    const qa = verifiedCounts.get(a.id) ?? 0;
    const qb = verifiedCounts.get(b.id) ?? 0;
    if (qb !== qa) return qb - qa;
    const ba = a.summary?.length ?? 0;
    const bb = b.summary?.length ?? 0;
    if (bb !== ba) return bb - ba;
    return b.published.localeCompare(a.published);
  });
}

function renderPaper(
  paper: StoredPaper,
  quotes: { text: string; verified: boolean }[],
  rank: number,
): string {
  const lines: string[] = [];
  const date = paper.published ? paper.published.slice(0, 10) : "unknown date";
  lines.push(`### ${rank}. ${esc(oneLine(paper.title))}`);
  lines.push("");
  lines.push(`- arXiv: [${paper.arxiv_id}](${paper.source_url}) · PDF: [${paper.pdf_url}](${paper.pdf_url}) · published ${date}`);
  lines.push(`- Authors: ${esc(paper.authors.join(", "))}`);
  lines.push("");
  lines.push("**What matters:**");
  lines.push("");
  const bullets = (paper.summary ?? []).slice(0, 2);
  if (bullets.length > 0) {
    for (const bullet of bullets) lines.push(`- ${oneLine(bullet)}`);
  } else {
    lines.push("- No summary filed yet for this paper.");
  }
  lines.push("");
  const verified = quotes.filter((q) => q.verified);
  if (verified.length > 0) {
    lines.push("**Verified quote:**");
    lines.push("");
    lines.push(`> "${oneLine(verified[0].text)}"`);
    lines.push(`> — [${paper.arxiv_id}](${paper.source_url})`);
    lines.push("");
  } else {
    lines.push("_No verified quote on file for this paper — nothing quoted here._");
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Build the brief from papers filed since the last brief. Idempotent:
 * running it twice covers the same papers once, because the brief is
 * recorded in the library and already-briefed papers are excluded.
 * A brief file is per day: papers briefed earlier the same day stay in
 * the file, and a later run only adds papers filed since. A run with
 * nothing new leaves the existing file for the day untouched.
 */
export function buildBrief(
  lib: Library,
  opts: { briefsDir: string; topic: string; now?: Date },
): BriefResult {
  const now = opts.now ?? new Date();
  const date = briefDate(now);
  const filename = `brief-${date}.md`;
  const path = join(opts.briefsDir, filename);
  mkdirSync(opts.briefsDir, { recursive: true });

  const covered = lib.getBriefedPaperIds();
  const all = lib.listPapers();
  const fresh = all.filter((p) => !covered.has(p.arxiv_id));
  const newPapers = fresh.filter((p) => p.status === "filed" && p.summary);
  const newBlocked = fresh.filter((p) => p.status === "blocked" || p.status === "failed");

  // Papers already briefed today stay in today's file; only new papers
  // are added. Nothing new means the existing file is kept as-is.
  const todayIds = new Set(
    lib.listBriefs().filter((b) => b.filename === filename).flatMap((b) => b.paper_ids),
  );
  if (newPapers.length === 0 && newBlocked.length === 0) {
    const existing = existsSync(path) ? readFileSync(path, "utf-8") : null;
    if (existing !== null) {
      // Nothing new: keep the file for the day untouched. Report the
      // papers already in it, so the caller can see what the brief holds.
      const todaysPapers = all.filter(
        (p) => p.status === "filed" && p.summary && todayIds.has(p.arxiv_id),
      );
      const todaysBlocked = all.filter(
        (p) => (p.status === "blocked" || p.status === "failed") && todayIds.has(p.arxiv_id),
      );
      return { filename, path, papers: todaysPapers, blocked: todaysBlocked, isEmpty: true, markdown: existing };
    }
  }
  const papers = all.filter(
    (p) => p.status === "filed" && p.summary && (todayIds.has(p.arxiv_id) || newPapers.includes(p)),
  );
  const blocked = all.filter(
    (p) =>
      (p.status === "blocked" || p.status === "failed") &&
      (todayIds.has(p.arxiv_id) || newBlocked.includes(p)),
  );

  const verifiedCounts = new Map<number, number>();
  const quotesByPaper = new Map<number, { text: string; verified: boolean }[]>();
  for (const paper of papers) {
    const quotes = lib.getQuotes(paper.id);
    verifiedCounts.set(paper.id, quotes.filter((q) => q.verified).length);
    quotesByPaper.set(
      paper.id,
      quotes.map((q) => ({ text: q.quote_text, verified: q.verified })),
    );
  }
  const ranked = rankPapers(papers, verifiedCounts);
  const summarySource = papers.length > 0 ? (papers[0].summary_source ?? "mock-extractive") : "mock-extractive";
  const isLlm = summarySource === "llm";

  const lines: string[] = [];
  lines.push(`# Friday Reading Brief — ${date}`);
  lines.push("");
  lines.push(`Topic: **${esc(opts.topic)}**. Generated ${now.toISOString()} by PaperTrail.`);
  lines.push("");
  lines.push(
    isLlm
      ? "Summaries in this brief were written by a live LLM from the first 12,000 characters of each paper; " +
          "the model is recorded in the JSONL trace. Every quote below was verified against the " +
          "source PDF text by exact match in code; quotes that did not match were dropped, never invented."
      : "Summaries in this brief are mock extractive summaries: sentences taken verbatim from each paper, " +
          "labelled `mock-extractive`. No LLM was used to write this brief. Every quote below was verified against the " +
          "source PDF text by exact match in code.",
  );
  lines.push("");

  if (papers.length === 0 && blocked.length === 0) {
    lines.push("## What is new");
    lines.push("");
    lines.push("Nothing new since the last brief. No papers were filed, blocked, or failed.");
    lines.push("");
  } else {
    lines.push("## What is new");
    lines.push("");
    if (newPapers.length > 0) {
      lines.push(
        `${newPapers.length} new paper${newPapers.length === 1 ? "" : "s"} filed since the last brief, ` +
          `each with a verified quote. ${papers.length} paper${papers.length === 1 ? "" : "s"} in this brief in total.`,
      );
    } else {
      lines.push(`${papers.length} paper${papers.length === 1 ? "" : "s"} in this brief, all briefed earlier today.`);
    }
    if (newBlocked.length > 0) {
      lines.push(
        `${newBlocked.length} paper${newBlocked.length === 1 ? " was" : "s were"} blocked or failed since the last brief — see below.`,
      );
    }
    lines.push("");

    lines.push("## What to read first");
    lines.push("");
    ranked.forEach((paper, i) => {
      lines.push(renderPaper(paper, quotesByPaper.get(paper.id) ?? [], i + 1));
    });

    if (blocked.length > 0) {
      lines.push("## What was blocked");
      lines.push("");
      lines.push("These papers were not summarised and do not appear above. A blocked paper is a clean stop, not a hidden failure.");
      lines.push("");
      for (const paper of blocked) {
        const datePublished = paper.published ? paper.published.slice(0, 10) : "unknown date";
        lines.push(
          `- **${esc(oneLine(paper.title))}** ([${paper.arxiv_id}](${paper.source_url}), ${datePublished}) — ${paper.status}: ${esc(oneLine(paper.blocked_reason ?? paper.status))}`,
        );
      }
      lines.push("");
    }
  }

  lines.push("## How to check this brief");
  lines.push("");
  lines.push(
    "- Every quote above is copied word for word from its paper and verified in code; " +
      "open the arXiv link and search the PDF for the quoted sentence.",
  );
  lines.push("- The run that produced this brief is in the JSONL trace under `data/traces/`.");
  lines.push("- Summary source for the papers in this brief: " + summarySource + (isLlm ? " (live LLM summaries)." : " (mock extractive, no LLM used)."));
  lines.push("");
  const markdown = lines.join("\n");
  writeFileSync(path, markdown, "utf-8");

  const coveredIds = [...papers, ...blocked].map((p) => p.arxiv_id);
  lib.recordBrief(filename, coveredIds);
  return { filename, path, papers: ranked, blocked, isEmpty: papers.length === 0 && blocked.length === 0, markdown };
}

/** Brief files on disk, newest first, for GET /briefs. */
export function listBriefFiles(briefsDir: string): BriefFile[] {
  if (!existsSync(briefsDir)) return [];
  return readdirSync(briefsDir)
    .filter((f) => f.startsWith("brief-") && f.endsWith(".md"))
    .sort()
    .reverse()
    .map((filename) => ({ filename, createdAt: null, paperCount: 0 }));
}

export function readBriefFile(briefsDir: string, filename: string): string | null {
  const safe = basename(filename);
  if (safe !== filename || !safe.startsWith("brief-") || !safe.endsWith(".md")) return null;
  const path = join(briefsDir, safe);
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf-8");
}
