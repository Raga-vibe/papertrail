# PaperTrail

**One Friday brief you can trust.** PaperTrail watches arXiv for one topic, verifies every quote against the source paper, and files each paper — so a researcher gets a brief they can check in minutes instead of losing hours sorting links and trusting unverified summaries.

Agentware Hackathon Raptors, Research and Study track. Solo. Built Nov 27–30, 2026.

## What it does

When new papers appear on your topic, you currently lose hours checking arXiv, re-reading the same papers, and trusting summaries with no quotes to check. PaperTrail does the watching, verifying, and filing, so you get one brief you can trust. Every claim in the brief links to a paper and a verified quote. Anything unverified is dropped or blocked, never smoothed over.

## How it works (Stage 1)

1. **Watch** — queries the arXiv API for one topic (default: `autonomous AI agents safety`), newest first, capped at 10 papers per run. No key needed.
2. **Dedupe** — checks each arXiv ID against a local SQLite library. Already filed means skipped, counted, never re-filed.
3. **File** — stores the paper (title, authors, date, source and PDF links) in `data/library.db`.
4. **Monitor** — a small server shows the last run, papers found / filed / blocked, errors, and the filed library at `GET /status` and on the status page at `/`.

No LLM calls in Stage 1. PDF download, injection screening, summarising, quote verification, the brief, the kill switch, and the audit trail arrive in Stages 2–4.

## Try it

```bash
git clone https://github.com/Raga-vibe/papertrail.git
cd papertrail
cp .env.example .env   # optional; defaults already run mock mode
npm install
npm run dev            # one watch cycle, mock mode: 3 real seed papers, no key, no network
npm run serve          # monitor at http://localhost:3000  (GET /status, GET /)
```

Mock mode uses the 3 real seed papers in `fixtures/` (real arXiv IDs, real PDFs, downloaded at kickoff). Run it twice: the second run files 0 new papers, because dedupe works.

Live mode: set `MOCK_MODE=false` in `.env`, then `npm run dev`. It queries the live arXiv API for `TOPIC`.

## What a test run costs

Mock mode costs nothing and needs no API key and no network. Live mode costs nothing: the arXiv API is free with no key. Stage 1 makes no LLM calls at all.

## Live vs simulated

| Feature | Status | Evidence |
| --- | --- | --- |
| Watch arXiv, manual run | Live | `npm run dev` with `MOCK_MODE=false`, `/status` |
| Mock mode with 3 real seed papers | Live | `fixtures/`, `npm run dev` |
| Dedupe by arXiv ID | Live | `data/library.db`, second run files 0 new |
| File paper in SQLite library | Live | `data/library.db`, `/status` papers list |
| `/status` JSON + status page | Live | `http://localhost:3000/status` |
| Fetch PDF and extract text | Not built | Stage 2 |
| Injection screen | Not built | Stage 2 |
| Summarise, 5 bullets + verified quotes | Not built | Stage 2 |
| Friday brief | Not built | Stage 3 |
| Library view `/library` | Not built | Stage 3 |
| Kill switch `POST /kill` | Not built | Stage 4 |
| Audit trail JSONL | Not built | Stage 4 |
| Email or posting the brief | Not built | Out of scope — the brief is a file only |

## Evidence (Stage 1, run at kickoff)

- `npm install` — 15 packages, no errors.
- `npm run dev` (mock) — 3 papers found, 3 filed. Second run: 3 found, 0 filed, 3 skipped as duplicates.
- `npm run dev` (live, `MOCK_MODE=false`, max 5) — 5 found, 3 filed, 2 skipped as already filed. Total 6 papers in the library.
- `npm run serve` — `GET /status` returns the last run as JSON; the status page at `/` renders the library.
- `npm run build` — TypeScript compiles clean.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `TOPIC` | `autonomous AI agents safety` | One topic only |
| `MOCK_MODE` | `true` | `false` queries the live arXiv API |
| `ARXIV_MAX_RESULTS` | `10` | Hard cap is 10 per run |
| `PORT` | `3000` | Monitor server port |

`.env` is gitignored. No secrets are committed, and none are needed to run Stage 1.

## Limitations (honest)

- Stage 1 only watches, dedupes, and files metadata. It does not download PDFs, screen for injections, summarise, verify quotes, or write a brief yet.
- The monitor's `queue` is always empty in Stage 1: runs are synchronous, so nothing waits.
- The status page's "Run watch cycle" button runs one synchronous cycle; there is no background schedule yet.
- Live arXiv results depend on arXiv being reachable. If it is down, the run records the error and mock mode still works.

## Roadmap

- **Stage 2** — PDF ingest, injection screen, LLM summaries with quote verification in code, JSONL trace.
- **Stage 3** — Friday brief generator (`briefs/brief-<date>.md`) and library view.
- **Stage 4** — Kill switch, caps, audit trail, Trap Pack results in `docs/trap-results.md`.
- **Stage 5** — Judge run from a clean clone, docs, demo video, submit.

## Stack

Node 20+ and TypeScript. SQLite via `better-sqlite3`, arXiv Atom feed via `fast-xml-parser`, monitor on Node's built-in `http`. No framework, no other services.

## License

MIT.
