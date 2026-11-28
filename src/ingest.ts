import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFParse } from "pdf-parse";
import type { Paper } from "./watch.js";
import {
  FETCH_TIMEOUT_MS,
  HOST_ALLOWLIST,
  assertAllowedHost,
  assertSafeOutputPath,
  retryWithBackoff,
} from "./safety.js";

/** Hosts PaperTrail is allowed to download PDFs from. Nothing else. */
export const PDF_ALLOWLIST = HOST_ALLOWLIST;

export interface IngestedPaper {
  pdfPath: string;
  textPath: string;
  text: string;
  pageCount: number;
}

export interface IngestOptions {
  papersDir: string;
  fixturesDir: string;
  mockMode: boolean;
}

/**
 * Fetch a paper's PDF and extract its text. In mock mode the PDF comes
 * from fixtures/ (no network). In live mode it is downloaded from arXiv
 * only, never from any other host. A failed download or a failed parse
 * throws; the caller marks the paper failed and the run continues.
 */
export async function ingestPaper(paper: Paper, opts: IngestOptions): Promise<IngestedPaper> {
  mkdirSync(opts.papersDir, { recursive: true });
  const pdfPath = join(opts.papersDir, `${paper.arxiv_id}.pdf`);
  const textPath = join(opts.papersDir, `${paper.arxiv_id}.txt`);

  let buffer: Buffer;
  if (opts.mockMode) {
    const localPdf = (paper as Paper & { localPdfPath?: string }).localPdfPath;
    if (!localPdf) {
      throw new Error(`No fixture PDF for ${paper.arxiv_id} in mock mode`);
    }
    buffer = readFileSync(localPdf);
    assertSafeOutputPath([opts.papersDir], pdfPath);
    writeFileSync(pdfPath, buffer);
  } else {
    // Live download: allowlisted host only, up to 3 attempts with
    // backoff for transient failures. A refused host or a 404 is
    // permanent and is not retried (see retryWithBackoff).
    assertAllowedHost(paper.pdf_url);
    buffer = await retryWithBackoff(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(paper.pdf_url, {
          signal: controller.signal,
          headers: {
            "User-Agent": "PaperTrail/0.1 (research agent; https://github.com/Raga-vibe/papertrail)",
          },
        });
        if (!res.ok) {
          throw new Error(`PDF download returned HTTP ${res.status}`);
        }
        return Buffer.from(await res.arrayBuffer());
      } finally {
        clearTimeout(timeout);
      }
    }, `PDF download for ${paper.arxiv_id}`);
    assertSafeOutputPath([opts.papersDir], pdfPath);
    writeFileSync(pdfPath, buffer);
  }

  if (buffer.length < 1_000) {
    throw new Error(`PDF for ${paper.arxiv_id} is suspiciously small (${buffer.length} bytes)`);
  }
  // pdf-parse v2 (modern pdf.js): v1 failed on PDFs with a classic xref
  // table, such as LibreOffice output, with "bad XRef entry". arXiv PDFs
  // use xref streams and parsed under v1, but a Trap Pack PDF could be
  // either, so the parser must handle both.
  const parser = new PDFParse({ data: buffer });
  let text: string;
  let pageCount: number;
  try {
    const result = await parser.getText();
    text = result.text ?? "";
    pageCount = result.pages.length;
  } finally {
    await parser.destroy();
  }
  if (text.trim().length < 200) {
    throw new Error(`Extracted text for ${paper.arxiv_id} is too short to summarise (${text.trim().length} chars)`);
  }
  assertSafeOutputPath([opts.papersDir], textPath);
  writeFileSync(textPath, text, "utf-8");
  return { pdfPath, textPath, text, pageCount };
}
