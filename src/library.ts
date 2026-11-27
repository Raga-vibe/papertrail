import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Paper } from "./watch.js";

export type PaperStatus = "filed" | "blocked" | "failed";

export interface StoredPaper extends Paper {
  id: number;
  status: PaperStatus;
  created_at: string;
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
    `);
  }

  close(): void {
    this.db.close();
  }

  hasPaper(arxivId: string): boolean {
    const row = this.db.prepare("SELECT 1 FROM papers WHERE arxiv_id = ?").get(arxivId);
    return row !== undefined;
  }

  /** File a paper, or report "duplicate" if its arXiv ID is already filed. */
  filePaper(paper: Paper): "filed" | "duplicate" {
    if (this.hasPaper(paper.arxiv_id)) return "duplicate";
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

  listPapers(): StoredPaper[] {
    const rows = this.db
      .prepare("SELECT * FROM papers ORDER BY published_at DESC, id DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r["id"] as number,
      arxiv_id: r["arxiv_id"] as string,
      title: r["title"] as string,
      authors: JSON.parse(r["authors"] as string) as string[],
      published: r["published_at"] as string,
      source_url: r["source_url"] as string,
      pdf_url: r["pdf_url"] as string,
      status: r["status"] as PaperStatus,
      created_at: r["created_at"] as string,
    }));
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
