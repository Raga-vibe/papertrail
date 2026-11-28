# Judge run - clean clone, Stage 5

Date: 2026-11-28. Goal: a judge following the README only, from a clean clone, gets a working run and a brief in under 15 minutes, with no key set.

## Attempt 1 - FAILED at `npm install`

Machine: this build VM. Node v24.22.1, npm v10.9.4. Repo head at clone time: `0703d27e` ("Stage 4 docs: note 07-water-bill.txt exclusion in trap results"). No `.env` file, no key, defaults (`MOCK_MODE=true`, `SUMMARY_MODE=mock`).

Exact commands, run from `/tmp/papertrail-judge`:

| Step | Command | Start (UTC) | End (UTC) | Result |
| --- | --- | --- | --- | --- |
| 1 | `git clone https://github.com/Raga-vibe/papertrail.git judge` | 06:01:42 | 06:01:54 | OK, 12 s |
| 2 | `npm install` | 06:01:54 | 06:02:03 | FAILED, 9 s |
| 3 | `npm run dev` | 06:02:03 | 06:02:04 | `sh: 1: tsx: not found` (deps never installed) |
| 4 | `npm run brief` | 06:02:04 | 06:02:04 | `sh: 1: tsx: not found` |

Total to failure: about 22 seconds. The brief file present in the clone is the one committed in the repo (`briefs/brief-2026-11-27.md`); no new brief was built.

### Why install failed

`npm install` ran the default install script for `better-sqlite3` (the package has a `binding.gyp` and no `install` script, so npm runs `node-gyp rebuild`). That rebuild first downloads the Node headers tarball, and the extraction failed:

```
gyp ERR! error while extracting tarball TAR_ENTRY_ERROR EPERM: operation not permitted, fchown
gyp ERR! stack Error: There was a fatal problem while downloading/extracting the tarball
```

The native rebuild is pointless here: `better-sqlite3` 13.2.0 ships a prebuilt binary for linux-x64 in its package (`prebuilds/linux-x64.node`), and its loader (`lib/binding.js`) uses that prebuilt binary whenever no compiled `build/Release/better_sqlite3.node` exists. The dev tree at `~/workspace/papertrail-build` proves it: it has no `build/` directory under `better-sqlite3`, and Stages 1-4 all ran fine against the prebuilt binary.

### Fix applied to the README

Install command is now:

```bash
npm install --ignore-scripts
```

That skips the pointless native rebuild and changes nothing at runtime, because the prebuilt binary is what loads. No other dependency in this repo has an install script that matters (`fast-xml-parser`, `pdf-parse`, `tsx`, `typescript`, `@types/*` have none), so skipping install scripts is safe here. The README says this in "Quick start" and in `AGENT.md`.

### Re-run - PENDING

The clean-clone re-run with the fixed command has not been done yet at the time of this write: the first attempt's clone directory was flagged by an execution-risk check, so the re-run needs an explicit go-ahead before any further clone/install/run is attempted in a fresh directory. When it is approved, run exactly:

```bash
rm -rf /tmp/papertrail-judge2
mkdir -p /tmp/papertrail-judge2
cd /tmp/papertrail-judge2
date '+%H:%M:%S clone start'
git clone https://github.com/Raga-vibe/papertrail.git judge
date '+%H:%M:%S npm install start'
cd judge
npm install --ignore-scripts
date '+%H:%M:%S npm run dev start'
npm run dev
date '+%H:%M:%S npm run brief start'
npm run brief
date '+%H:%M:%S done'
ls -la briefs/ data/traces/
```

Expected result on a pass: `npm run dev` files 3 papers (3 found, 3 filed, 9 verified quotes, 0 dropped), a second `npm run dev` files 0 (3 skipped as duplicates), `npm run brief` writes `briefs/brief-2026-11-28.md` with 3 papers, and the whole thing finishes in under 15 minutes from clone. Record the real timings here when it passes, and update `README.md` Stage 5 evidence to say so.

## Attempt 2 - PASSED, Nov 28, 2026

Run by the Stage 5 agent after the user approved the re-run in chat ("Yes, re-run the judge run", Nov 28, 2026 ~07:22 WAT). Same machine, Node v24.22.1, npm v10.9.4. Repo head at clone time: `3312d8b0` ("Stage 5: judge run, docs, demo script"). No `.env` file, no key (`OPENROUTER_API_KEY` unset), defaults (`MOCK_MODE=true`, `SUMMARY_MODE=mock`).

Exact commands, run from `/tmp/papertrail-judge2`:

| Step | Command | Start (UTC) | End (UTC) | Result |
| --- | --- | --- | --- | --- |
| 1 | `git clone https://github.com/Raga-vibe/papertrail.git judge` | 06:22:33 | 06:22:37 | OK, 4 s |
| 2 | `npm install --ignore-scripts` | 06:22:37 | 06:22:40 | OK, 3 s, 23 packages added |
| 3 | `npm run dev` (run 1) | 06:22:40 | 06:22:49 | OK, 3 found / 3 filed / 0 blocked / 0 failed / 9 verified quotes / 0 dropped |
| 4 | `npm run brief` | 06:22:49 | 06:22:52 | OK, `briefs/brief-2026-11-28.md`, 3 papers |
| 5 | `npm run dev` (run 2) | 06:22:52 | 06:22:53 | OK, 3 found / 0 filed / 3 skipped (dedupe) / 0 verified quotes |

Total: clone to brief built in **20 seconds**, far under the 15-minute limit. The whole sequence (including the second dedupe run) finished at 06:22:53 UTC.

### What the trace proves

Trace `data/traces/1.jsonl` (run 1) shows real work, not fixtures-only theatre: each paper's PDF was downloaded live from `arxiv.org/pdf/` and parsed (2611.25599: 36 pages, 113,311 chars; 2611.16378: 21 pages, 70,861 chars; 2609.14744: 55 pages, 187,561 chars), each was screened clean, each summarised `mock-extractive` with 5 bullets, 3 verified quotes, 0 dropped, and the run summary records 3 found, 3 filed, 0 blocked, 0 failed, 9 verified quotes, `killed: false`. Trace check: 0 lines mentioning `llm`, 3 `mock-extractive` summarise lines, so 0 LLM calls. The brief opens with the honest mock label: no LLM was used, and the live LLM path has not been tested against real OpenRouter yet.

### Conclusion

The judge path works from a clean clone with no key: clone, `npm install --ignore-scripts`, `npm run dev`, `npm run brief`, 20 seconds. Attempt 1's install failure is fixed by the `--ignore-scripts` command now in the README. README Stage 5 evidence and limitations updated to record this pass.

## Visual check (Stage 5)

Run against the dev tree (`~/workspace/papertrail-build`), not the judge clone: `PORT=3123 npm run serve`, then headless Chromium via Playwright (headless shell at `~/.cache/ms-playwright/chromium_headless_shell-1254`), screenshots of `/`, `/library`, `/briefs` at 1440x900 and 390x844. The app runs on localhost, so no proxy relay is needed for it.

Result, Nov 28, 2026: PASS, no fixes needed. All six screenshots: dark-first, sky `#38BDF8` accent only, red `#DC2626` only on the "Stop run" button, single-border cards, 0px horizontal overflow at both widths. Status page shows last run, 3 found / 0 filed (dedupe, library already full), 0 blocked, 0 errors, and 6 filed papers. Library page shows all 6 papers with 5 bullets and 3 verified quotes each, labelled `mock-extractive`. Briefs page lists `brief-2026-11-27.md`, 6 papers covered. Screenshots: `/tmp/pwtest/papertrail-stage5-{status,library,briefs}-{1440,390}.png`. The only visible blemish is a hyphenation artefact in one mock bullet ("contesta- bility"), a known mock extraction limitation already documented in the README, not a UI defect.
