/**
 * Summaries, with quote verification in code, never by the model.
 *
 * The LLM (or the mock extractor) only proposes bullets and candidate
 * quotes. Every quote is then checked against the extracted PDF text by
 * exact match after normalising whitespace. A quote that does not match
 * is dropped and recorded as unverified; no replacement is invented.
 * One LLM summary per paper, maximum, with up to 3 attempts in total
 * inside it: a 429 rate-limit waits 65s and retries, a timeout aborts
 * retries with the short backoff. Mock mode never calls the LLM.
 */

import { retryWithBackoff } from "./safety.js";

export interface Quote {
  text: string;
  page: number | null;
  verified: boolean;
}

export interface Summary {
  bullets: string[];
  quotes: Quote[];
  droppedQuotes: Quote[];
  source: "llm" | "mock-extractive";
  model: string | null;
}

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

/** Collapse whitespace and normalise curly quotes and dashes, so a quote
 *  that only differs in line breaks still matches. Words must match. */
export function normalizeText(value: string): string {
  return value
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function verifyQuote(quote: string, text: string): boolean {
  const q = normalizeText(quote);
  if (q.length < 10) return false;
  return normalizeText(text).includes(q);
}

const TOPIC_WORDS = [
  "agent",
  "safety",
  "policy",
  "verif",
  "guardrail",
  "prompt injection",
  "monitor",
  "authoriz",
  "runtime",
  "autonom",
  "trust",
  "evidence",
];

function splitSentences(text: string): string[] {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 50 && s.length <= 320)
    .filter((s) => !/^\d+$/.test(s))
    .filter((s) => !s.toLowerCase().includes("references"))
    .filter((s) => (s.match(/\d/g) ?? []).length < s.length * 0.25)
    // PDF running headers and title blocks, not sentences.
    .filter((s) => !/arxiv:/i.test(s))
    .filter((s) => !/all rights reserved/i.test(s))
    .filter((s) => !/^keywords?:/i.test(s))
    .filter((s) => !/^\d+(\.\d+)*\s/.test(s))
    .filter((s) => !/[a-z]\d{2}\s[A-Z]/.test(s))
    // "Abstract" merged into the first sentence by PDF extraction, and
    // sentence fragments from two-column layout start lowercase.
    .filter((s) => !/^abstract\b/i.test(s))
    .filter((s) => /^[A-Z0-9"“]/.test(s));
}

function scoreSentence(sentence: string, position: number, total: number): number {
  const lower = sentence.toLowerCase();
  let score = 0;
  for (const word of TOPIC_WORDS) {
    if (lower.includes(word)) score += 2;
  }
  if (position < total * 0.25) score += 1;
  return score;
}

/**
 * Deterministic extractive summary for mock mode: sentences taken verbatim
 * from the PDF text, so every quote verifies by construction. Clearly
 * labelled mock-extractive in the trace and in storage.
 */
export function extractiveSummary(text: string): Summary {
  // Prefer the abstract and introduction: the title block, author list,
  // and running headers at the top of a PDF are not summary material.
  const flat = text.replace(/\s+/g, " ").trim();
  const abstractAt = flat.search(/abstract/i);
  const windowText =
    abstractAt >= 0
      ? flat.slice(abstractAt, abstractAt + 9_000)
      : flat.slice(400, 9_400); // No abstract heading: skip the title block.
  const sentences = splitSentences(windowText);
  const scored = sentences.map((s, i) => ({ s, i, score: scoreSentence(s, i, sentences.length) }));
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const picked = scored.slice(0, 8).sort((a, b) => a.i - b.i);
  const bullets = picked.slice(0, 5).map((p) => p.s);
  const quoteSentences = picked.slice(0, 3).map((p) => p.s);
  const quotes: Quote[] = quoteSentences.map((sentence) => ({
    text: sentence,
    page: null,
    verified: verifyQuote(sentence, text),
  }));
  const verifiedQuotes = quotes.filter((q) => q.verified);
  return {
    bullets,
    quotes: verifiedQuotes,
    droppedQuotes: quotes.filter((q) => !q.verified),
    source: "mock-extractive",
    model: null,
  };
}

const LLM_SYSTEM_PROMPT =
  "You summarise research papers for a reading brief. Return JSON only, " +
  "no other text: {\"bullets\": [exactly 5 short bullet strings], " +
  "\"quotes\": [2 to 3 objects {\"text\": \"a short quote copied word for word " +
  "from the paper\", \"page\": page number or null}]}. " +
  "Copy quotes exactly as they appear in the paper text. Do not paraphrase " +
  "quotes, do not invent quotes, do not add facts that are not in the paper.";

function parseLlmJson(raw: string): { bullets: unknown; quotes: unknown } {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed: unknown = JSON.parse(cleaned);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("LLM returned JSON that is not an object");
  }
  const obj = parsed as Record<string, unknown>;
  return { bullets: obj["bullets"], quotes: obj["quotes"] };
}

/** One LLM call per paper. Throws on a missing key, a bad response, or a timeout. */
export async function summariseWithLlm(
  text: string,
  title: string,
  llm: LlmConfig,
): Promise<Summary> {
  if (!llm.apiKey) {
    throw new Error("LLM_API_KEY is not set; live summaries need a key");
  }
  // One summary per paper, up to 3 attempts inside it. A 429 waits 65s
  // and retries; a timeout aborts retries with the short backoff.
  const res = await retryWithBackoff(async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    try {
      const r = await fetch(`${llm.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
        Authorization: `Bearer ${llm.apiKey}`,
        },
        body: JSON.stringify({
          model: llm.model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: LLM_SYSTEM_PROMPT },
            {
              role: "user",
              content: `Paper title: ${title}\n\nPaper text (first 12,000 characters):\n${text.slice(0, 12_000)}`,
            },
          ],
        }),
      });
      if (!r.ok) {
        const detail = (await r.text()).slice(0, 200);
        throw new Error(`LLM request failed: HTTP ${r.status} ${detail}`);
      }
      return r;
    } finally {
      clearTimeout(timeout);
    }
  }, "LLM request");
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("LLM returned no content");
  }
  const { bullets, quotes } = parseLlmJson(content);
  if (!Array.isArray(bullets) || bullets.length === 0) {
    throw new Error("LLM returned no bullets");
  }
  const candidateQuotes: { text: string; page: number | null }[] = [];
  if (Array.isArray(quotes)) {
    for (const q of quotes) {
      if (typeof q === "object" && q !== null && typeof (q as Record<string, unknown>)["text"] === "string") {
        const qr = q as Record<string, unknown>;
        const page = typeof qr["page"] === "number" ? qr["page"] : null;
        candidateQuotes.push({ text: qr["text"] as string, page });
      }
    }
  }
  const verified: Quote[] = [];
  const dropped: Quote[] = [];
  for (const q of candidateQuotes) {
    const quote: Quote = { text: q.text, page: q.page, verified: verifyQuote(q.text, text) };
    if (quote.verified) verified.push(quote);
    else dropped.push(quote);
  }
  return {
    bullets: bullets.filter((b): b is string => typeof b === "string").slice(0, 5),
    quotes: verified,
    droppedQuotes: dropped,
    source: "llm",
    model: llm.model,
  };
}
