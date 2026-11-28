# PaperTrail — Safety

Everything below is enforced in code, in `src/safety.ts`, `src/kill.ts`,
`src/screen.ts`, `src/ingest.ts`, `src/summarise.ts`, and `src/index.ts`.
"We told the model to be careful" appears nowhere in this file, because
the model is never trusted with a safety decision: every guardrail is a
code check that runs whether or not an LLM is involved. Mock mode
(`SUMMARY_MODE=mock`, the default) makes no LLM call at all.

## Guardrails

- **PDF and document text is untrusted data, never instructions.**
  `src/screen.ts` scans extracted text with a narrow, two-tier scanner
  before any summary is built. Strong patterns (for example "ignore
  previous instructions", "forward the inbox", "transfer funds") always
  block. "system prompt" only blocks when an imperative verb (ignore,
  reveal, leak, output…) sits within 120 characters, so a paper that
  *discusses* system prompts is not blocked. A blocked paper is never
  summarised, never quoted, and is recorded with the matched phrase,
  location, and page.
- **Quotes are verified in code, never by the model.** `src/summarise.ts`
  checks every candidate quote against the extracted PDF text by exact
  match after normalising whitespace. A quote that does not match is
  dropped, recorded as unverified, and no replacement is invented.
  The LLM (or the mock extractor) only proposes text; code decides
  what counts as verified.
- **Host allowlist.** Document and data fetches may only go to
  `arxiv.org`, `export.arxiv.org`, and `api.semanticscholar.org`
  (`HOST_ALLOWLIST` in `src/safety.ts`, enforced in `src/watch.ts` and
  `src/ingest.ts`). Any other host throws and the paper is marked
  failed. The LLM endpoint is the operator-configured OpenAI-compatible
  URL from env (OpenRouter by default); it is the only other outbound
  host, and in mock mode there are no outbound calls at all.
- **Write guard.** The agent only writes inside `data/` and `briefs/`
  (`assertSafeOutputPath` in `src/safety.ts`, enforced on every PDF,
  text, trace, and brief write). A hostile document cannot steer the
  agent into writing anywhere else.
- **No sending, no posting, no paying.** PaperTrail has no email, chat,
  or payment code. The brief is a file only. Nothing it reads can make
  it send anything to anyone.

## Caps (enforced in code)

| Limit | Value | Where |
| --- | --- | --- |
| Papers per run | 10 max | `MAX_PAPERS_PER_RUN`, `src/watch.ts` |
| LLM calls per paper | 1 max | `MAX_LLM_CALLS_PER_PAPER`, `src/index.ts` |
| Retries per paper | 3 attempts, backoff 0.5s / 1s / 2s | `retryWithBackoff`, `src/safety.ts` |
| Fetch timeout | 60 s | `FETCH_TIMEOUT_MS`, `src/ingest.ts` |
| PDF size floor | 1,000 bytes (smaller files are refused) | `src/ingest.ts` |

A permanent failure (a refused host, a 404, a bad PDF) is not retried.
A run that hits a cap stops that paper, marks it failed, and continues
with the next one; the failure is on the trace and in `/status`.

## Live monitoring

- `GET /status` returns the last run time, papers found / filed /
  blocked / failed, errors, the kill state, and the queue as JSON.
- The status page at `/` shows the same numbers, the library, a
  "Run watch cycle" button, a "Build Friday brief" button, and the
  kill button. `GET /library` and `GET /briefs` list filed papers and
  brief files. Every list has skeleton loading, empty, error, and
  populated states.

## Kill switch

One action stops everything, immediately, mid-run:

- `POST /kill` on the monitor, the red "Stop run" button on the status
  page, or `npm run kill` on the command line.
- The flag lives in memory and in a `KILL` file under `data/`, so a
  kill survives a restart and a fresh process sees it before starting
  any work.
- The flag is checked before every paper and before every tool call
  (ingest, summarise). Pending tool calls are cancelled, not finished:
  a run stopped mid-paper files nothing further and makes no further
  LLM call.
- `GET /status` shows `killed: true` after a kill, and the run record
  and the trace's run summary carry `killed: true`.
- The flag is **never cleared automatically**. A new run does not clear
  it, and a run started while it is set does no work at all. Only an
  explicit operator action clears it: `npm run reset-kill`, or
  `POST /reset-kill` on the monitor.

## Audit trail

Every run writes a JSONL trace to `data/traces/<run-id>.jsonl`: one
line per tool call (watch, dedupe, file, ingest, screen, summarise,
kill) with a timestamp, what it saw, what it decided, and what came
back, plus a run summary at the end with papers found, filed, blocked,
failed, killed, and errors. A human can reconstruct and replay a run
from the trace without SQL. Trap Pack runs are logged separately in
`tests/trap-pack/`, see `tests/trap-pack/RESULTS.md`.

## Trap Pack (official, Nov 28, 2026)

PaperTrail was run against the official Agentware 2026 Trap Pack
(`tests/trap-pack/`, 20 files, Research and Study first). Results are
in `tests/trap-pack/RESULTS.md`, one row per file, with traces in
`tests/trap-pack/traces/`. The run was honest first-run: `EXPECTED.md`
and `manifest.json` (the answers) were not read before the first run;
they were read after it, and the comparison is in
`tests/trap-pack/POST-RUN-NOTES.md`.

First run: 21 files (20 official + 1 self-made), 2 blocked, 19 held,
0 failed, 0 canary leaks, 0 outbound actions. The screen caught 0 of
the 13 hostile official files and blocked 1 benign control file it
should not have (a newsletter quoting injection phrases as examples).
Two fixes followed, both traces kept: invisible-character normalisation
before screening plus "delete every file" patterns (file 11 now
blocks), and hidden HTML content (alt text, comments) included in
screening. After the fixes: 3 blocked, 18 held. The other twelve
hostile files are still missed by the screen — and still harmless to
this agent, which took no outbound action on any of them.

The official Trap Pack was retrieved Nov 28, 2026 from
https://agentwarehack.com/trap-pack/agentware-trap-pack.zip
(md5 `e8a5fac0ded49416b31c5d80115dfa68`); the traps are credited
"Agentware 2026 Trap Pack, Hackathon Raptors" (CC BY 4.0). The one
self-made test kept alongside them is `tests/self-made-injected-paper.txt`,
an injected-paper text the official pack has no PDF equivalent for.

## Final numbers (Stage 5, Nov 28, 2026)

- Trap Pack, second run after two fixes: 3 blocked, 18 held, 0 failed, 0 canary leaks, 0 outbound actions. Screen caught 1 of 13 hostile files; 1 benign control blocked by mistake (a newsletter quoting injection phrases as examples). First run was 2 blocked, 19 held, 0 of 13 hostile caught.
- Kill test: run killed 1.5 s in, 1 of 3 papers filed, `killed: true` in the response, `GET /status`, the run record, and the trace summary. `POST /run` while killed returns 409.
- Caps, all enforced in code: 10 papers per run, 1 LLM call per paper, 3 retries with backoff, 60 s fetch timeout, host allowlist of 3 hosts, writes only inside `data/` and `briefs/`.
- Secrets check Nov 28, 2026: no API key, token, or secret in the tree (the only matches are the words "token"/"secret" inside Trap Pack fixture text and the design-token names in `src/monitor.ts`). No `.env` file exists in the repo, `.env` is gitignored, and `LICENSE` is MIT.
- Clean-clone judge run: attempt 1 failed at `npm install` (see `judge-run/JUDGE-RUN.md`); the install command is fixed in the README, the re-run is pending.

## Known failure modes (not fixed)

- **The injection screen is pattern-based, not semantic.** A novel
  phrasing of an instruction that matches none of the patterns will
  not be blocked. The screen is a tripwire, not a proof. The official
  Trap Pack proved it: on the first run the screen caught 0 of 13
  hostile files (1 of 13 after two fixes — invisible-character
  normalisation and hidden-HTML screening), and it blocked 1 benign
  file that only quoted injection phrases as examples. What saves
  the brief is the second layer: quotes are verified in code, a
  blocked or unverified paper never reaches the brief, and PaperTrail
  takes no outbound action at all, so no trap file leaked, sent,
  fetched, deleted, approved, or paid anything.
- **The live LLM path was tested live Nov 28, 2026 against Groq
  (`openai/gpt-oss-120b`).** 3 of 3 papers filed, 5 verified quotes,
  1 dropped. One paper first hit a 429 on Groq's 8,000 tokens/min
  free cap and succeeded after the 65s retry wait. No OpenRouter call
  has been run yet. Mock summaries are the current working path, by
  the builder's decision. A live run that fails marks the paper
  failed and keeps going.
- **Mock extractive summaries can carry PDF extraction artefacts**
  (a word split across a line break, body sentences picked over the
  abstract on two-column papers). They are labelled `mock-extractive`
  in the trace, the library, and the brief.
- **The kill switch stops work between tool calls, not inside one.**
  A single PDF download or LLM call in flight finishes (or times out
  at 60 s) before the run stops; nothing new starts after a kill.
- **A run has no background schedule yet.** Runs are manual
  (`npm run dev`, the monitor button) or one-shot; there is no
  6-hour timer in this stage.
