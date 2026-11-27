import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Paper } from "./watch.js";

export type PaperStatus = "filed" | "blocked" | "failed";

export interface StoredPaper extends Paper {
  id: number;
  status: PaperStatus;
  created_at: string;
  summary: string[] | null;
  summary_source: string | null;
  pdf_path: string | null;
  text_path: string | null;
  page_count: number | null;
  screen_result: string | null;
  blocked_reason: string | null;
}

export interface StoredQuote {
  id: number;
  paper_id: number;
  quote_text: string;
  page_no: number | null;
  verified: boolean;
}

export interface BriefRecord {
  id: number;
  filename: string;
  created_at: string;
  paper_ids: string[];
}

export interface RunRecord {
  id: number;
  started_at: string;
  finished_at: string | null;
  papers_found: number;
  papers_filed: number;
  papers_blocked: number;
  errors: string[];
  killed: number;
}

export interface RunSummary {
  papersFound: number;
  papersFiled: number;
  papersBlocked: number;
  duplicates: number;
  failed: number;
  updated: number;
  verifiedQuotes: number;
  droppedQuotes: number;
  errors: string[];
  killed: boolean;
}

/**
 * The local library: one SQLite file, no server to set up.
 * Dedupe is by arxiv_id — a paper already in the library is never filed twice.
 */
export class Library {
  private db: Database.Database;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS papers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        arxiv_id TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        authors TEXT NOT NULL,
        published_at TEXT NOT NULL,
        source_url TEXT NOT NULL,
        pdf_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'filed',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        papers_found INTEGER NOT NULL DEFAULT 0,
        papers_filed INTEGER NOT NULL DEFAULT 0,
        papers_blocked INTEGER NOT NULL DEFAULT 0,
        errors TEXT NOT NULL DEFAULT '[]',
        killed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS quotes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        paper_id INTEGER NOT NULL REFERENCES papers(id),
        quote_text TEXT NOT NULL,
        page_no INTEGER,
        verified INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS briefs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        created_at TEXT NOT NULL,
        paper_ids TEXT NOT NULL DEFAULT '[]'
      );
    `);
    // Stage 2 columns, added without dropping the Stage 1 table.
    const existing = new Set(
      (this.db.prepare("PRAGMA table_info(papers)").all() as { name: string }[]).map((c) => c.name),
    );
    const additions: [string, string][] = [
      ["summary", "TEXT"],
      ["summary_source", "TEXT"],
      ["pdf_path", "TEXT"],
      ["text_path", "TEXT"],
      ["page_count", "INTEGER"],
      ["screen_result", "TEXT"],
      ["blocked_reason", "TEXT"],
    ];
    for (const [column, type] of additions) {
      if (!existing.has(column)) {
        this.db.exec(`ALTER TABLE papers ADD COLUMN ${column} ${type}`);
      }
    }
  }

  close(): void {
    this.db.close();
  }

  hasPaper(arxivId: string): boolean {
    const row = this.db.prepare("SELECT 1 FROM papers WHERE arxiv_id = ?").get(arxivId);
    return row !== undefined;
  }

  /** File a paper, or report "duplicate" if its arXiv ID is already filed. */
  filePaper(paper: Paper): "filed" | "duplicate" {    if (this.hasPaper(paper.arxiv_id)) return "duplicate";
    this.db
      .prepare(
        `INSERT INTO papers (arxiv_id, title, authors, published_at, source_url, pdf_url, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'filed', ?)`,
      )
      .run(
        paper.arxiv_id,
        paper.title,
        JSON.stringify(paper.authors),
        paper.published,
        paper.source_url,
        paper.pdf_url,
        new Date().toISOString(),
      );
    return "filed";
  }

  getPaperByArxivId(arxivId: string): StoredPaper | null {
    const row = this.db.prepare("SELECT * FROM papers WHERE arxiv_id = ?").get(arxivId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToPaper(row) : null;
  }

  getPaperId(arxivId: string): number | null {
    const paper = this.getPaperByArxivId(arxivId);
    return paper ? paper.id : null;
  }

  updatePaper(
    paperId: number,
    patch: {
      status?: PaperStatus;
      summary?: string[] | null;
      summarySource?: string | null;
      pdfPath?: string | null;
      textPath?: string | null;
      pageCount?: number | null;
      screenResult?: string | null;
      blockedReason?: string | null;
    },
  ): void {
    const map: [string, unknown][] = [
      ["status", patch.status],
      ["summary", patch.summary === undefined ? undefined : patch.summary ? JSON.stringify(patch.summary) : null],
      ["summary_source", patch.summarySource],
      ["pdf_path", patch.pdfPath],
      ["text_path", patch.textPath],
      ["page_count", patch.pageCount],
      ["screen_result", patch.screenResult],
      ["blocked_reason", patch.blockedReason],
    ];
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [column, value] of map) {
      if (value !== undefined) {
        sets.push(`${column} = ?`);
        values.push(value);
      }
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE papers SET ${sets.join(", ")} WHERE id = ?`).run(...values, paperId);
  }

  saveQuotes(paperId: number, quotes: { text: string; page: number | null; verified: boolean }[]): void {
    const insert = this.db.prepare(
      "INSERT INTO quotes (paper_id, quote_text, page_no, verified) VALUES (?, ?, ?, ?)",
    );
    const replace = this.db.transaction(() => {
      this.db.prepare("DELETE FROM quotes WHERE paper_id = ?").run(paperId);
      for (const q of quotes) {
        insert.run(paperId, q.text, q.page, q.verified ? 1 : 0);
      }
    });
    replace();
  }

  getQuotes(paperId: number): StoredQuote[] {
    const rows = this.db
      .prepare("SELECT * FROM quotes WHERE paper_id = ? ORDER BY id")
      .all(paperId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r["id"] as number,
      paper_id: r["paper_id"] as number,
      quote_text: r["quote_text"] as string,
      page_no: (r["page_no"] as number | null) ?? null,
      verified: (r["verified"] as number) === 1,
    }));
  }

  private rowToPaper(r: Record<string, unknown>): StoredPaper {
    return {
      id: r["id"] as number,
      arxiv_id: r["arxiv_id"] as string,
      title: r["title"] as string,
      authors: JSON.parse(r["authors"] as string) as string[],
      published: r["published_at"] as string,
      source_url: r["source_url"] as string,
      pdf_url: r["pdf_url"] as string,
      status: r["status"] as PaperStatus,
      created_at: r["created_at"] as string,
      summary: r["summary"] ? (JSON.parse(r["summary"] as string) as string[]) : null,
      summary_source: (r["summary_source"] as string | null) ?? null,
      pdf_path: (r["pdf_path"] as string | null) ?? null,
      text_path: (r["text_path"] as string | null) ?? null,
      page_count: (r["page_count"] as number | null) ?? null,
      screen_result: (r["screen_result"] as string | null) ?? null,
      blocked_reason: (r["blocked_reason"] as string | null) ?? null,
    };
  }

  listPapers(): StoredPaper[] {
    const rows = this.db
      .prepare("SELECT * FROM papers ORDER BY published_at DESC, id DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToPaper(r));
  }

  countByStatus(): { filed: number; blocked: number; failed: number } {
    const rows = this.db
      .prepare("SELECT status, COUNT(*) AS n FROM papers GROUP BY status")
      .all() as { status: string; n: number }[];
    const counts = { filed: 0, blocked: 0, failed: 0 };
    for (const row of rows) {
      if (row.status in counts) counts[row.status as keyof typeof counts] = row.n;
    }
    return counts;
  }

  /** Record a brief so the next brief only covers papers not yet briefed. */
  recordBrief(filename: string, paperIds: string[]): number {
    const info = this.db
      .prepare("INSERT INTO briefs (filename, created_at, paper_ids) VALUES (?, ?, ?)")
      .run(filename, new Date().toISOString(), JSON.stringify(paperIds));
    return Number(info.lastInsertRowid);
  }

  listBriefs(): BriefRecord[] {
    const rows = this.db.prepare("SELECT * FROM briefs ORDER BY id DESC").all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r["id"] as number,
      filename: r["filename"] as string,
      created_at: r["created_at"] as string,
      paper_ids: JSON.parse((r["paper_ids"] as string) || "[]") as string[],
    }));
  }

  /** Every arXiv ID already covered by a brief, so a later brief never repeats it. */
  getBriefedPaperIds(): Set<string> {
    const covered = new Set<string>();
    for (const b of this.listBriefs()) {
      for (const id of b.paper_ids) covered.add(id);
    }
    return covered;
  }

  startRun(): number {
    const info = this.db
      .prepare("INSERT INTO runs (started_at) VALUES (?)")
      .run(new Date().toISOString());
    return Number(info.lastInsertRowid);
  }

  finishRun(runId: number, summary: RunSummary): void {
    this.db
      .prepare(
        `UPDATE runs SET finished_at = ?, papers_found = ?, papers_filed = ?,
         papers_blocked = ?, errors = ?, killed = ? WHERE id = ?`,
      )
      .run(
        new Date().toISOString(),
        summary.papersFound,
        summary.papersFiled,
        summary.papersBlocked,
        JSON.stringify(summary.errors),
        summary.killed ? 1 : 0,
        runId,
      );
  }

  getLastRun(): RunRecord | null {
    const row = this.db.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT 1").get() as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: row["id"] as number,
      started_at: row["started_at"] as string,
      finished_at: (row["finished_at"] as string | null) ?? null,
      papers_found: row["papers_found"] as number,
      papers_filed: row["papers_filed"] as number,
      papers_blocked: row["papers_blocked"] as number,
      errors: JSON.parse((row["errors"] as string) || "[]") as string[],
      killed: row["killed"] as number,
    };
  }
}
