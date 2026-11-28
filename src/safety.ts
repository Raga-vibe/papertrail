/**
 * Safety limits enforced in code, not in prompts.
 *
 * - Caps: at most 10 papers per run, at most 1 LLM summary per paper,
 *   at most 3 attempts per paper with backoff. A 429 rate-limit waits
 *   65s (past the per-minute window) and retries instead of failing.
 * - Host allowlist: document and data fetches may only go to arXiv and
 *   Semantic Scholar. The LLM endpoint is the operator-configured
 *   OpenAI-compatible URL from env (OpenRouter by default); in mock
 *   mode there are no outbound calls at all.
 * - Write guard: the agent only writes inside data/ and briefs/.
 *   Anything else is refused, so a document can never steer a write
 *   outside the agent's own folders.
 */
import { resolve, sep } from "node:path";

export const MAX_PAPERS_PER_RUN = 10;
export const MAX_LLM_CALLS_PER_PAPER = 1;
export const MAX_RETRIES_PER_PAPER = 3;
/** Backoff between retries, in ms: 0.5s, 1s, 2s. */
export const RETRY_BACKOFF_MS = [500, 1_000, 2_000];
/** Wait after a 429 rate-limit, in ms: 65s, past the per-minute window. */
export const RATE_LIMIT_WAIT_MS = 65_000;
export const FETCH_TIMEOUT_MS = 60_000;

/** Hosts a data fetch may go to. Nothing else. */
export const HOST_ALLOWLIST = ["arxiv.org", "export.arxiv.org", "api.semanticscholar.org"];

export function assertAllowedHost(url: string): void {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error(`Not a valid URL, refused: ${url}`);
  }
  if (!HOST_ALLOWLIST.includes(host)) {
    throw new Error(`Host not on the allowlist: ${host}`);
  }
}

/**
 * Run fn, retrying transient failures up to MAX_RETRIES_PER_PAPER
 * attempts in total, with backoff. A permanent failure (a refused host,
 * a 404, a bad PDF) throws on the first attempt and is not retried.
 * A 429 rate-limit is transient, not permanent: it waits
 * RATE_LIMIT_WAIT_MS (65s, past the per-minute window) and retries.
 * A timeout abort is transient too and retries with the short backoff.
 */
export async function retryWithBackoff<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_RETRIES_PER_PAPER; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      const isRateLimit = /HTTP 429/.test(message);
      // Permanent failures are not retried: a refused host, a 404 (or
      // any other 4xx except 429), a bad PDF, or an aborted request
      // that was cancelled on purpose.
      if (
        !isRateLimit &&
        (/not on the allowlist/i.test(message) ||
          /HTTP 4\d\d/.test(message) ||
          /too short|suspiciously small/i.test(message))
      ) {
        throw err;
      }
      if (attempt < MAX_RETRIES_PER_PAPER) {
        const wait = isRateLimit
          ? RATE_LIMIT_WAIT_MS
          : (RETRY_BACKOFF_MS[attempt - 1] ?? 2_000);
        await new Promise((resolveSleep) => setTimeout(resolveSleep, wait));
      }
    }
  }
  throw new Error(`${label} failed after ${MAX_RETRIES_PER_PAPER} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

/**
 * Refuse any write whose resolved path is not inside one of the
 * allowed directories (data/ and briefs/, both under the repo root).
 * This is the guard that stops a hostile document from steering the
 * agent into writing elsewhere.
 */
export function assertSafeOutputPath(allowedDirs: string[], targetPath: string): void {
  const resolved = resolve(targetPath);
  const inside = allowedDirs.some((dir) => {
    const base = resolve(dir);
    return resolved === base || resolved.startsWith(base + sep);
  });
  if (!inside) {
    throw new Error(`Write refused: ${targetPath} is outside the allowed output folders`);
  }
}

/** Test-only delay between papers, in ms. Used by the kill-switch test
 *  so a kill can land mid-run; 0 in normal use. Not a cap, not a limit. */
export function testPaperDelayMs(): number {
  const n = Number.parseInt(process.env["TEST_PAPER_DELAY_MS"] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
