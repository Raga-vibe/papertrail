/**
 * The kill switch. One action stops everything, immediately, mid-run.
 *
 * State lives in two places that agree with each other:
 * - an in-memory flag, so a running cycle sees the kill at once;
 * - a KILL file under data/, so a kill survives a restart and a fresh
 *   process sees it before it starts any work.
 *
 * The flag is checked before every paper and before every tool call
 * (ingest, screen, summarise). It is never cleared automatically: a
 * new run does not clear it. Only an explicit operator action clears
 * it — `npm run reset-kill` on the command line, or POST /reset-kill
 * on the monitor. A run that starts while the flag is set does no
 * work at all and reports killed: true.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface KillInfo {
  at: string;
  reason: string;
}

export class KillSwitch {
  readonly filePath: string;
  private flagged: boolean;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.filePath = join(dataDir, "KILL");
    this.flagged = existsSync(this.filePath);
  }

  /**
   * True when a kill has been requested and not yet explicitly cleared.
   * The KILL file is the source of truth and is re-checked on every
   * call: a kill requested by another process (for example `npm run
   * kill` in a second terminal) stops this process's run, and a reset
   * by another process (`npm run reset-kill`) clears it here too.
   * The in-memory flag is only a cache, never trusted on its own.
   */
  isKilled(): boolean {
    if (existsSync(this.filePath)) {
      this.flagged = true;
      return true;
    }
    this.flagged = false;
    return false;
  }

  /** Request a stop. Idempotent: a second kill just returns the first one. */
  requestKill(reason = "operator kill"): KillInfo {
    if (this.isKilled()) {
      return this.readInfo() ?? { at: new Date().toISOString(), reason };
    }
    const info: KillInfo = { at: new Date().toISOString(), reason };
    writeFileSync(this.filePath, `${JSON.stringify(info, null, 2)}\n`, "utf-8");
    this.flagged = true;
    return info;
  }

  /** Explicit operator reset. Returns true when a kill flag was cleared. */
  clearKill(): boolean {
    const had = this.isKilled();
    if (existsSync(this.filePath)) rmSync(this.filePath);
    this.flagged = false;
    return had;
  }

  readInfo(): KillInfo | null {
    if (!existsSync(this.filePath)) return null;
    try {
      return JSON.parse(readFileSync(this.filePath, "utf-8")) as KillInfo;
    } catch {
      return { at: "", reason: "kill requested (unreadable KILL file)" };
    }
  }
}
