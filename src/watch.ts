import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { XMLParser } from "fast-xml-parser";
import { MAX_PAPERS_PER_RUN, assertAllowedHost } from "./safety.js";

/** One paper as returned by the arXiv API (or by the mock fixtures). */
export interface Paper {
  arxiv_id: string;
  title: string;
  authors: string[];
  published: string;
  source_url: string;
  pdf_url: string;
  /** Mock mode only: the fixture PDF on disk, so ingest needs no download. */
  localPdfPath?: string;
}

/** Hard cap: never process more than 10 papers in one run. */
export { MAX_PAPERS_PER_RUN } from "./safety.js";

const ARXIV_API = "https://export.arxiv.org/api/query";

export function arxivQueryUrl(topic: string, maxResults: number = MAX_PAPERS_PER_RUN): string {
  // One all:term clause per word, ANDed together. A single quoted phrase
  // ("autonomous AI agents safety") matches almost nothing on arXiv, while
  // the term query returns the papers on the topic.
  const terms = topic
    .split(/\s+/)
    .map((w) => w.trim().replace(/"/g, ""))
    .filter(Boolean);
  const query = terms.length > 0 ? terms.map((t) => `all:${t}`).join(" AND ") : "all:artificial intelligence";
  const params = new URLSearchParams({
    search_query: query,
    sortBy: "submittedDate",
    sortOrder: "descending",
    max_results: String(Math.min(maxResults, MAX_PAPERS_PER_RUN)),
  });
  return `${ARXIV_API}?${params.toString()}`;
}

function cleanText(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function stripVersion(arxivId: string): string {
  return arxivId.replace(/v\d+$/, "");
}

/**
 * Parse an arXiv Atom feed into papers. Only the fields we use are read;
 * anything unexpected is skipped rather than guessed at.
 */
export function parseArxivFeed(xml: string): Paper[] {
  const parser = new XMLParser({ ignoreAttributes: true, trimValues: true });
  const feed = parser.parse(xml) as { feed?: { entry?: unknown } };
  const rawEntries = feed?.feed?.entry;
  if (!rawEntries) return [];
  const entries = Array.isArray(rawEntries) ? rawEntries : [rawEntries];
  const papers: Paper[] = [];
  for (const entry of entries) {
    const e = entry as Record<string, unknown>;
    const idRaw = cleanText(e["id"]);
    const match = idRaw.match(/arxiv\.org\/abs\/([0-9.]+)(v\d+)?/);
    if (!match) continue;
    const arxivId = stripVersion(match[1]);
    const title = cleanText(e["title"]);
    if (!title) continue;
    const authorRaw = e["author"];
    const authorList = Array.isArray(authorRaw) ? authorRaw : authorRaw ? [authorRaw] : [];
    const authors = authorList
      .map((a) => cleanText((a as Record<string, unknown>)["name"]))
      .filter(Boolean);
    const published = cleanText(e["published"]);
    papers.push({
      arxiv_id: arxivId,
      title,
      authors,
      published,
      source_url: `https://arxiv.org/abs/${arxivId}`,
      pdf_url: `https://arxiv.org/pdf/${arxivId}`,
    });
  }
  return papers.slice(0, MAX_PAPERS_PER_RUN);
}

/**
 * Query the live arXiv API for the topic, newest first, capped at 10.
 * No key needed. Throws on a non-200 response or network failure; the
 * caller records the error on the run instead of crashing.
 */
export async function queryArxiv(topic: string, maxResults: number = MAX_PAPERS_PER_RUN): Promise<Paper[]> {
  const url = arxivQueryUrl(topic, maxResults);
  assertAllowedHost(url);
  const res = await fetch(url, {
    headers: { "User-Agent": "PaperTrail/0.1 (research agent; https://github.com/Raga-vibe/papertrail)" },
  });
  if (!res.ok) {
    throw new Error(`arXiv API returned HTTP ${res.status}`);
  }
  return parseArxivFeed(await res.text());
}

/**
 * Mock mode: load the seed papers from fixtures/*.json. These are real
 * arXiv papers on the topic, downloaded at kickoff — real IDs, real
 * metadata, no invented papers. No network needed. Each paper carries
 * the path of its fixture PDF so ingest can use it without a download.
 */
export function loadMockPapers(fixturesDir: string): Paper[] {
  const files = readdirSync(fixturesDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const papers: Paper[] = [];
  for (const file of files) {
    const data = JSON.parse(readFileSync(join(fixturesDir, file), "utf-8")) as Partial<Paper>;
    if (!data.arxiv_id || !data.title || !Array.isArray(data.authors) || !data.published) {
      throw new Error(`Fixture ${file} is missing required paper fields`);
    }
    const pdfFile = join(fixturesDir, file.replace(/\.json$/, ".pdf"));
    papers.push({
      arxiv_id: data.arxiv_id,
      title: data.title,
      authors: data.authors,
      published: data.published,
      source_url: data.source_url ?? `https://arxiv.org/abs/${data.arxiv_id}`,
      pdf_url: data.pdf_url ?? `https://arxiv.org/pdf/${data.arxiv_id}`,
      localPdfPath: pdfFile,
    });
  }
  return papers.slice(0, MAX_PAPERS_PER_RUN);
}
