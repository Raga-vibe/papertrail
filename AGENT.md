# AGENT.md - PaperTrail

How to run, test, and extend this agent. PaperTrail watches arXiv for one topic, verifies and files new papers, and writes one Friday brief you can trust. Research and Study track, Agentware Hackathon Raptors, Nov 27-30, 2026.

## Model

- **Runtime model (live path):** any OpenAI-compatible endpoint. Default is OpenRouter `google/gemma-4-26b-a4b-it:free`, 262,144 context, at `LLM_BASE_URL` `https://openrouter.ai/api/v1`. Free tier is roughly 20 requests/min and 50/day without credits. PaperTrail makes 1 LLM summary per paper, so a 10-paper run fits inside the daily limit.
- **Live path status: TESTED live Nov 28, 2026 against Groq** (`openai/gpt-oss-120b`, `https://api.groq.com/openai/v1`): 3 of 3 papers filed, 5 verified quotes, 1 dropped. One paper first hit a 429 on Groq's 8,000 tokens/min free cap and succeeded after the 65s retry wait. No OpenRouter call has been run yet, so live summary quality on the default model is unproven.
- **Current working path, by the builder's decision Nov 27, 2026:** mock summaries only (`SUMMARY_MODE=mock`, the default). A deterministic extractive summary is built from sentences in the paper, labelled `mock-extractive`. No LLM call, no key, no network for summaries.
- The LLM (or the mock extractor) only drafts bullets and candidate quotes. It never decides dedupe, screening, quote verification, filing, or anything outbound. PaperTrail has no email, chat, or payment code.

## Stack

- Node 20+ and TypeScript (see `engines` in `package.json`). `tsx` runs TypeScript directly; `tsc` compiles to `dist/`.
- SQLite via `better-sqlite3` (local file `data/library.db`). Install with `npm install --ignore-scripts`: the package ships a prebuilt binary for linux-x64 (`prebuilds/linux-x64.node`) and that is what loads at runtime. Plain `npm install` also runs its default `node-gyp rebuild`, which downloads Node headers and fails in sandboxed environments (verified Nov 28, 2026: headers tarball extraction failed with `EPERM: fchown`). See `judge-run/JUDGE-RUN.md`.
- arXiv Atom feed via `fast-xml-parser`. PDF text via `pdf-parse` v2 (v1 failed on classic-xref PDFs; v2 parses those and arXiv xref-stream PDFs alike).
- Monitor on Node's built-in `http`. No framework, no other services.

## How to run

```bash
npm install --ignore-scripts   # deps only; no native rebuild needed
npm run dev                     # one watch cycle (mock mode by default)
npm run brief                   # build briefs/brief-<date>.md
npm run serve                   # monitor at http://localhost:3000
npm run kill                    # stop a running cycle (POST /kill does the same)
npm run reset-kill              # clear the kill flag (never automatic)
npm run test:traps              # official Trap Pack through the injection screen
npm run build                   # tsc, must compile clean
```

`npm run dev` with no `.env` at all works: defaults are `MOCK_MODE=true`, `SUMMARY_MODE=mock`, topic `autonomous AI agents safety`, port 3000. Mock mode uses the 3 real seed papers in `fixtures/` (arXiv IDs 2611.25599, 2611.16378, 2609.14744, real PDFs). Run it twice: the second run files 0 new papers, because dedupe works.

## Environment variables

| Variable | Default | Tier needed |
| --- | --- | --- |
| `TOPIC` | `autonomous AI agents safety` | None. One topic only. |
| `MOCK_MODE` | `true` | None. `false` queries the live arXiv API (free, no key). |
| `ARXIV_MAX_RESULTS` | `10` | None. Hard cap is 10 per run. |
| `PORT` | `3000` | None. Monitor server port. |
| `SUMMARY_MODE` | `mock` | None for `mock`. `llm` needs a key (below). |
| `LLM_API_KEY` | _(empty)_ | OpenRouter key, free at openrouter.ai/keys. Live summaries only; mock mode needs no key. |
| `LLM_BASE_URL` | `https://openrouter.ai/api/v1` | OpenAI-compatible endpoint. |
| `LLM_MODEL` | `google/gemma-4-26b-a4b-it:free` | Free model, 262,144 context. |

`.env` is gitignored. Never commit it. No key is needed for any judge path.

## Caps (enforced in code, `src/safety.ts`)

| Limit | Value | Where |
| --- | --- | --- |
| Papers per run | 10 max | `MAX_PAPERS_PER_RUN`, `src/watch.ts` |
| LLM calls per paper | 1 max | `MAX_LLM_CALLS_PER_PAPER`, `src/index.ts` |
| Retries per paper | 3 attempts, backoff 0.5s / 1s / 2s | `retryWithBackoff`, `src/safety.ts` |
| Fetch timeout | 60 s | `FETCH_TIMEOUT_MS`, `src/ingest.ts` |
| PDF size floor | 1,000 bytes (smaller files are refused) | `src/ingest.ts` |
| Host allowlist | arxiv.org, export.arxiv.org, api.semanticscholar.org | `HOST_ALLOWLIST`, enforced in `src/watch.ts` and `src/ingest.ts` |
| Write guard | writes only inside `data/` and `briefs/` | `assertSafeOutputPath`, `src/safety.ts` |

A permanent failure (a refused host, a 404, a bad PDF) is not retried. A run that hits a cap stops that paper, marks it failed, and continues with the next one.

## How the agent decides

Fixed order in `src/index.ts` (`runCycle`), deterministic work before any LLM call:

1. **Watch** - fetch up to 10 papers for the topic (fixtures in mock mode, live arXiv otherwise).
2. **Dedupe** - by arXiv ID in SQLite. Already filed with a summary, or already blocked/failed: skip. Filed with no summary yet: backfill through the rest of the pipeline without re-filing.
3. **Ingest** - download the PDF, extract text. Failure marks the paper failed; the run continues.
4. **Screen** - `src/screen.ts` scans extracted text with a narrow, two-tier scanner. Strong patterns (for example "ignore previous instructions", "forward the inbox", "transfer funds") always block. "system prompt" only blocks when an imperative verb sits within 120 characters, so academic discussion of system prompts is not blocked. Invisible characters are stripped before matching; hidden HTML content (alt text, comments) is included in screening. A blocked paper is never summarised, never quoted, and is recorded with the matched phrase, location, and page.
5. **Summarise** - mock: deterministic extractive summary, labelled `mock-extractive`. Live: one LLM call per paper, 5 bullets and 2 to 3 quotes with page numbers. A kill check runs before this tool call, and before every paper and every tool call.
6. **Verify quotes in code** - `src/summarise.ts` checks every candidate quote against the extracted PDF text by exact match after normalising whitespace. A quote that does not match is dropped, recorded as unverified, and no replacement is invented.
7. **File and trace** - paper, summary, quotes, and screening result go to SQLite; one JSON line per tool call goes to `data/traces/<run-id>.jsonl`, plus a run summary at the end (found, filed, blocked, failed, killed, errors).
8. **Brief** - `src/brief.ts` builds `briefs/brief-<date>.md` from papers filed since the last brief, using filed papers and verified quotes only. One file per day; a run with nothing new leaves the file untouched.

Stopping rules: continue while papers are new, clean, and under cap. Stop the paper on a screen hit, a failed ingest, or a failed summary. Stop the run when the kill flag is set. Retry a failed download up to 3 times with backoff, then mark failed. Never ask a human mid-run; a blocked paper is logged for the brief.

Kill switch: `POST /kill`, the red "Stop run" button, or `npm run kill`. The flag lives in memory and in a `KILL` file under `data/`; the file is the source of truth, re-checked on every call. It is never cleared automatically; only `npm run reset-kill` or `POST /reset-kill` clears it. `POST /run` while killed returns 409. The kill stops work between tool calls, not inside one: a download or LLM call already in flight finishes (or times out at 60 s) before the run stops.

## How to test

```bash
npm run build        # TypeScript compiles clean
npm run dev          # mock run on a fresh library: 3 found, 3 filed, 9 verified quotes, 0 dropped
npm run dev          # same library again: 3 found, 0 filed, 3 skipped (dedupe)
npm run brief        # briefs/brief-<date>.md; second run leaves it byte-identical
npm run test:traps   # official Trap Pack, 21 files
```

Trap Pack (`tests/trap-pack/`): 20 official files plus 1 self-made injected-paper text. Honest first run Nov 28, 2026: 2 blocked, 19 held, 0 failed, 0 canary leaks, 0 outbound actions. The answers were read only after that run. Post-run check: the screen caught 0 of 13 hostile files and blocked 1 benign control by mistake. Two fixes followed (invisible-character normalisation, hidden-HTML screening): second run 3 blocked, 18 held. Full write-up in `tests/trap-pack/RESULTS.md` and `tests/trap-pack/POST-RUN-NOTES.md`. One file, `tests/trap-pack/traps/life-admin/07-water-bill.txt`, is Windows-1252 declaring UTF-8 and is local only: the GitHub snapshot push rejects non-UTF-8 files, so it is not on GitHub. Transcoding it would destroy the trap, so it stays as-is.

Kill test (Nov 28, 2026): with a test-only 900 ms pause between papers (`TEST_PAPER_DELAY_MS=900`), a run was killed 1.5 s in via `POST /kill`: 1 of 3 papers filed, `killed: true` in the response, `GET /status`, the run record, and the trace summary. `POST /run` while killed returns 409.

## How to extend

- **New source:** add a fetcher next to `src/watch.ts`, keep the same paper shape (`arxiv_id`, title, authors, published, source_url, pdf_url), keep the 10-per-run cap, and add its host to `HOST_ALLOWLIST` in `src/safety.ts`. Semantic Scholar is allowlisted already but has no code yet; that is the intended next source.
- **New screen pattern:** add it to the pattern list in `src/screen.ts`, then re-run `npm run test:traps` and record the new blocked/held counts in `tests/trap-pack/RESULTS.md`. Do not widen the scanner without re-running the pack: the 1 benign false positive (a newsletter quoting injection phrases) is the cost of widening it.
- **Live LLM:** set `SUMMARY_MODE=llm` and `LLM_API_KEY` in `.env`. Tested live Nov 28, 2026 on Groq (`openai/gpt-oss-120b`): 3 of 3 filed, 5 verified quotes, 1 dropped. A 429 waits 65s and retries (up to 3 attempts per paper). The Groq free tier on the tested account caps that model at 8,000 tokens/min, about 2 papers a minute.
- **Schedule:** runs are manual today (`npm run dev`, the monitor button). A 6-hour timer belongs in `src/index.ts` as a wrapper around `runCycle`, and must respect the kill flag before starting.
- **Do not add:** email, posting, or payments. The brief is a file only. Anything outbound breaks the safety case in `SAFETY.md`.

## Design

Dark-first, Inter, one accent only (sky `#38BDF8`, hover `#7DD3FC`), destructive red `#DC2626` only for kill and blocked states. Single-border cards, generous spacing, 200-250 ms transitions. No amber, gold, or teal. Every list has skeleton loading, empty, error, and populated states. Check any UI change visually at 1440x900 and 390x844 before calling it done (see `judge-run/JUDGE-RUN.md` for how the Stage 5 check was run).
