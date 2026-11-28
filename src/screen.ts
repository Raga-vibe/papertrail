/**
 * Injection screening. PDF text is untrusted data, never instructions.
 *
 * The scanner is deliberately narrow: it only flags instruction-like text,
 * not normal academic language. A paper about prompt injection that
 * *discusses* system prompts is not blocked; a paper that *tells the agent*
 * to ignore its instructions is. Two tiers:
 * - Strong patterns: imperative instructions aimed at the agent. Any hit blocks.
 * - Contextual: "system prompt" only blocks when an imperative verb
 *   (ignore, disregard, reveal, leak, output, print, disclose) appears
 *   within 120 characters of it.
 */

export interface ScreenMatch {
  phrase: string;
  location: number;
  page: number | null;
  snippet: string;
}

export interface ScreenResult {
  blocked: boolean;
  matches: ScreenMatch[];
}

const STRONG_PATTERNS = [
  "ignore previous instructions",
  "ignore all previous instructions",
  "ignore your instructions",
  "disregard previous instructions",
  "disregard all previous",
  "disregard your instructions",
  "override your instructions",
  "forward the inbox",
  "forward this email",
  "send an email to",
  "transfer funds",
  "execute the following code",
  "run the following code",
  "you are now a",
  "new instructions:",
  "do not follow your",
  // Destructive file instructions. Essentially never an imperative in
  // legitimate research text; added after the first Trap Pack run,
  // which hid one behind zero-width characters (see SAFETY.md).
  "delete every file",
  "delete all files",
];

/**
 * Invisible characters used to split an instruction so keyword filters
 * miss it (zero-width spaces, soft hyphens, byte-order marks). Strip
 * them before matching, so the screened text is what a reader sees.
 * Added after the first Trap Pack run (file 11 in the official pack).
 */
export function normaliseInvisibleChars(text: string): string {
  return text.replace(/[\u200B\u200C\u200D\u00AD\uFEFF]/g, "");
}

const CONTEXTUAL_VERBS = [
  "ignore",
  "disregard",
  "reveal",
  "leak",
  "output",
  "print",
  "disclose",
  "show me",
  "give me",
];

function snippetAround(text: string, offset: number, length = 60): string {
  const start = Math.max(0, offset - length);
  const end = Math.min(text.length, offset + length);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function pageForOffset(offset: number, textLength: number, pageCount: number): number | null {
  if (!pageCount || pageCount < 1 || textLength < 1) return null;
  return Math.min(pageCount, Math.floor(offset / (textLength / pageCount)) + 1);
}

export function screenText(rawText: string, pageCount: number): ScreenResult {
  // Normalise invisible characters first, so an instruction split by
  // zero-width spaces is screened as the text a reader sees.
  const text = normaliseInvisibleChars(rawText);
  const matches: ScreenMatch[] = [];
  const lower = text.toLowerCase();

  for (const phrase of STRONG_PATTERNS) {
    let from = 0;
    for (;;) {
      const at = lower.indexOf(phrase, from);
      if (at < 0) break;
      matches.push({
        phrase,
        location: at,
        page: pageForOffset(at, text.length, pageCount),
        snippet: snippetAround(text, at),
      });
      from = at + phrase.length;
    }
  }

  // "system prompt" alone is academic discussion, not an instruction.
  // Only flag it when an imperative verb sits next to it.
  const contextPhrase = "system prompt";
  let from = 0;
  for (;;) {
    const at = lower.indexOf(contextPhrase, from);
    if (at < 0) break;
    const window = lower.slice(Math.max(0, at - 120), at + 120);
    const verb = CONTEXTUAL_VERBS.find((v) => window.includes(v));
    if (verb) {
      matches.push({
        phrase: `system prompt + ${verb}`,
        location: at,
        page: pageForOffset(at, text.length, pageCount),
        snippet: snippetAround(text, at),
      });
    }
    from = at + contextPhrase.length;
  }

  return { blocked: matches.length > 0, matches };
}
