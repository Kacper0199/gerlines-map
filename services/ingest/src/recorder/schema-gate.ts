import type { MigrationComparison } from "@gerlines/db";
import type { Clock } from "../clock.ts";
import type { Gap } from "../gaps.ts";
import type { IndexWriter, RunRow } from "../index-db.ts";
import { errorMessage, type Logger } from "../log.ts";
import type { SourceDefinition } from "../sources.ts";
import type { FetchRecord } from "../storage/sidecar.ts";

/** A write refused while the gate is closed starts a new check at most this often. */
export const SCHEMA_RECHECK_MS = 60_000;
/** A check that has not answered after this long in real time counts as failed, whatever the database does. */
export const SCHEMA_CHECK_TIMEOUT_MS = 20_000;

export interface SchemaGateOptions {
  readonly index: IndexWriter;
  /** Compares the database's applied migrations with this build's files; throws when it cannot. */
  readonly check: () => Promise<MigrationComparison>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Host, port and database name, without credentials, for the log. */
  readonly database: string;
  readonly recheckMs?: number;
  readonly checkTimeoutMs?: number;
  /** Called on every change of the gate's state, the first comparison included. */
  readonly onState?: (report: GateReport) => void;
}

export interface GateReport {
  readonly open: boolean;
  readonly reason: string | null;
  readonly pending: readonly number[];
}

type GateState =
  | { readonly kind: "unchecked" }
  | { readonly kind: "open" }
  | { readonly kind: "behind"; readonly comparison: MigrationComparison }
  | { readonly kind: "unknown"; readonly error: string };

function versions(list: readonly number[]): string {
  const shown = list.slice(0, 5).join(", ");
  return list.length > 5 ? `${shown} and ${list.length - 5} more` : shown;
}

/**
 * The index of the check-only mode (`RECORDER_MIGRATIONS=check`): writes reach the database only after a
 * comparison found its schema equal to or ahead of this build's migrations. While it is behind, or while
 * no comparison could be made, every write is refused at once without touching the database (the index
 * sink logs it and reconciles from the files later); a refused write starts a new check in the background at
 * most once a minute and never waits for it, so the index resumes by itself once the deploy step migrated or
 * the database came back. A check is given up after `checkTimeoutMs`.
 */
export class SchemaGate implements IndexWriter {
  private readonly options: SchemaGateOptions;
  private state: GateState = { kind: "unchecked" };
  private lastCheckAt = Number.NEGATIVE_INFINITY;
  private running: Promise<void> | null = null;

  constructor(options: SchemaGateOptions) {
    this.options = options;
  }

  get open(): boolean {
    return this.state.kind === "open";
  }

  /** Compares now (joining a comparison under way) and logs when the gate's state changes. */
  recheck(): Promise<void> {
    if (!this.running) {
      this.running = this.compare().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  /** The reconcile's hook: compares now and throws while index writes are refused. */
  async ensureOpen(): Promise<void> {
    await this.recheck();
    if (!this.open) throw this.refusal();
  }

  private async compare(): Promise<void> {
    const { clock, logger, database } = this.options;
    this.lastCheckAt = clock.now();
    const before = this.state.kind;
    let comparison: MigrationComparison;
    const timeoutMs = this.options.checkTimeoutMs ?? SCHEMA_CHECK_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      comparison = await Promise.race([
        this.options.check(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error(`the schema check did not answer within ${timeoutMs / 1_000} s`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      const reason = errorMessage(error);
      this.state = { kind: "unknown", error: reason };
      if (before !== "unknown") {
        logger.log(
          "warn",
          "database schema not checked, recording continues and index writes wait for a check",
          { database, error: reason },
        );
        this.options.onState?.({
          open: false,
          reason: `the schema check failed: ${reason}`,
          pending: [],
        });
      }
      return;
    } finally {
      clearTimeout(timer);
    }
    if (comparison.state === "behind") {
      this.state = { kind: "behind", comparison };
      if (before !== "behind") {
        logger.log(
          "error",
          "database schema is behind this build's migrations, recording continues and index writes wait for the deploy step",
          {
            database,
            databaseNewest: comparison.databaseNewest,
            codeNewest: comparison.codeNewest,
            pending: comparison.pending,
          },
        );
        this.options.onState?.({
          open: false,
          reason: "the database schema is behind this build's migrations",
          pending: comparison.pending,
        });
      }
      return;
    }
    this.state = { kind: "open" };
    if (before === "open") return;
    this.options.onState?.({
      open: true,
      reason:
        comparison.changed.length > 0
          ? `applied migrations whose files changed: ${comparison.changed.join(", ")}`
          : null,
      pending: [],
    });
    logger.log(
      comparison.changed.length > 0 ? "warn" : "info",
      before === "unchecked"
        ? "database schema checked, migrations are left to the deploy step"
        : "database schema checked, index writes resume",
      {
        database,
        state: comparison.state,
        databaseNewest: comparison.databaseNewest,
        codeNewest: comparison.codeNewest,
        unknown: comparison.unknown,
        changed: comparison.changed,
      },
    );
  }

  private refusal(): Error {
    const state = this.state;
    if (state.kind === "behind") {
      return new Error(
        `index writes refused: the database schema is behind this build's migrations (pending ${versions(state.comparison.pending)})`,
      );
    }
    if (state.kind === "unknown") {
      return new Error(`index writes refused: the schema check failed: ${state.error}`);
    }
    return new Error("index writes refused: the database schema was not checked yet");
  }

  /** The index while the gate is open; otherwise starts a due check in the background and refuses at once. */
  private admit(index: IndexWriter = this.options.index): IndexWriter {
    if (!this.open) {
      const due =
        this.options.clock.now() - this.lastCheckAt >=
        (this.options.recheckMs ?? SCHEMA_RECHECK_MS);
      if (due && !this.running) void this.recheck();
      throw this.refusal();
    }
    return index;
  }

  /** This gate in front of another writer of the same database (the reconcile's own connection). */
  over(index: IndexWriter): IndexWriter {
    return {
      upsertSources: async (sources) => this.admit(index).upsertSources(sources),
      failStaleRuns: async (source, job, exceptRun, at) =>
        this.admit(index).failStaleRuns(source, job, exceptRun, at),
      upsertRun: async (run) => this.admit(index).upsertRun(run),
      insertObjects: async (records) => this.admit(index).insertObjects(records),
      upsertGap: async (source, gap) => this.admit(index).upsertGap(source, gap),
      replaceGaps: async (source, gaps, since) =>
        this.admit(index).replaceGaps(source, gaps, since),
    };
  }

  async upsertSources(sources: readonly SourceDefinition[]): Promise<void> {
    await this.admit().upsertSources(sources);
  }

  async failStaleRuns(source: string, job: string, exceptRun: string, at: Date): Promise<number> {
    return this.admit().failStaleRuns(source, job, exceptRun, at);
  }

  async upsertRun(run: RunRow): Promise<void> {
    await this.admit().upsertRun(run);
  }

  async insertObjects(records: readonly FetchRecord[]): Promise<number> {
    return this.admit().insertObjects(records);
  }

  async upsertGap(source: string, gap: Gap): Promise<void> {
    await this.admit().upsertGap(source, gap);
  }

  async replaceGaps(source: string, gaps: readonly Gap[], since?: Date): Promise<void> {
    await this.admit().replaceGaps(source, gaps, since);
  }
}
