import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFParse } from "pdf-parse";
import type { Paper } from "./watch.js";

/** Hosts PaperTrail is allowed to download PDFs from. Nothing else. */
export const PDF_ALLOWLIST = ["arxiv.org", "export.arxiv.org"];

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
    writeFileSync(pdfPath, buffer);
  } else {
    const url = new URL(paper.pdf_url);
    if (!PDF_ALLOWLIST.includes(url.hostname)) {
      throw new Error(`PDF host not on the allowlist: ${url.hostname}`);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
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
      buffer = Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timeout);
    }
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
  writeFileSync(textPath, text, "utf-8");
  return { pdfPath, textPath, text, pageCount };
}
