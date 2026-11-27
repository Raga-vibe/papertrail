import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export interface TraceEntry {
  ts: string;
  runId: number;
  tool: string;
  input: string;
  output: string;
  result: "ok" | "skipped" | "blocked" | "failed";
  [key: string]: unknown;
}

/**
 * The audit trail: one JSONL file per run, one line per tool call.
 * A judge can read what the agent saw, decided, called, and got back
 * without SQL. Nothing is written here that is not also in the run record.
 */
export class Trace {
  readonly filePath: string;
  private readonly id: number;

  constructor(runId: number, tracesDir: string) {
    mkdirSync(tracesDir, { recursive: true });
    this.id = runId;
    this.filePath = join(tracesDir, `${runId}.jsonl`);
  }

  log(
    tool: string,
    input: string,
    output: string,
    result: TraceEntry["result"],
    extra: Record<string, unknown> = {},
  ): void {
    const entry: TraceEntry = {
      ts: new Date().toISOString(),
      runId: this.id,
      tool,
      input,
      output,
      result,
      ...extra,
    };
    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, "utf-8");
  }
}
