import type { z } from "zod";
import type { ApiAnswer, ApiClient } from "./api-client.ts";
import { toolError } from "./errors.ts";
import { berlinTime } from "./format.ts";
import {
  type EntryOf,
  type HandleKind,
  type HandleRegistry,
  type IdLedger,
  type LedgerCall,
  LedgerFullError,
} from "./ledger.ts";
import {
  type ErrorResult,
  type Provenance,
  type SourcesOf,
  successSchema,
  type ToolError,
  type ToolName,
  type ToolResult,
} from "./result.ts";
import { columnForm, expandTables, packTables, TABLE_TEXT } from "./table.ts";

export interface ToolContext {
  readonly api: ApiClient;
  readonly ledger: IdLedger;
  /** Told about a failure inside the tool itself (a bug), which the model sees as `internal_error`. */
  readonly onInternalError?: (tool: ToolName, error: unknown) => void;
  /** Cancels the call: a request in flight stops and the result is `aborted`. */
  readonly signal?: AbortSignal | undefined;
  /**
   * `columns` (the default, what a model gets): tables as column names once and rows as arrays;
   * `rows`: every table as row objects, for a card or a test.
   */
  readonly form?: "columns" | "rows";
  /**
   * The instant of the world the viewer's map shows (live, replay or playback), as an ISO time. A tool
   * whose route depends on now passes it on as `at`; without it the route reads at its own now.
   */
  readonly at?: string | undefined;
}

/**
 * Characters of a result's JSON text, as a model gets it (tables in column form): `typicalChars` and
 * `worstChars` are the typical and the largest recorded answer plus 15 %, rounded up to a hundred;
 * `ceilingChars` is the largest any result can be, every list at its cap and every string at its
 * longest, computed from the output schema.
 */
export interface ToolBudget {
  readonly typicalChars: number;
  readonly worstChars: number;
  readonly ceilingChars: number;
}

/** A tool failure raised inside a run; the wrapper returns it as a typed error result. */
export class ToolFailure extends Error {
  override readonly name = "ToolFailure";
  readonly error: ToolError;

  constructor(error: ToolError) {
    super(error.code);
    this.error = error;
  }
}

export type SourcePart = Omit<Provenance, "routes" | "fetchedAt">;

export interface RunScope {
  /** This call's registrations: shown when the call succeeds, dropped when it fails. */
  readonly ledger: HandleRegistry;
  /** The instant the map shows, or null: a route that depends on now takes it as `at`. */
  readonly at: string | null;
  /** Calls a route; `template` (such as `/api/v1/trains/{id}`) is what the provenance names. */
  get(
    template: string,
    path: string,
    query?: URLSearchParams,
    timeoutMs?: number,
  ): Promise<ApiAnswer>;
  /** Like `get`, and the body checked against the route's contract; failures become tool errors. */
  read<S extends z.ZodType>(
    schema: S,
    template: string,
    path: string,
    query?: URLSearchParams,
    timeoutMs?: number,
  ): Promise<z.output<S>>;
  resolve<K extends HandleKind>(handle: string, kind: K, path: string): EntryOf<K>;
}

export interface ToolSpec<I extends z.ZodType, D extends z.ZodType> {
  readonly name: ToolName;
  readonly description: string;
  readonly input: I;
  readonly data: D;
  readonly budget: ToolBudget;
  /** Which sources the tool's results name, and at most how many. */
  readonly sources: SourcesOf;
  readonly run: (
    input: z.output<I>,
    scope: RunScope,
  ) => Promise<{ data: z.output<D>; source: SourcePart }>;
}

export interface ToolDefinition<I extends z.ZodType = z.ZodType, D extends z.ZodType = z.ZodType> {
  readonly name: ToolName;
  readonly description: string;
  readonly input: I;
  /** The data in row form, with its tables as lists of row objects. */
  readonly data: D;
  /** The whole success result in column form, what a model gets; for JSON Schema snapshots. */
  readonly output: z.ZodType;
  /** The whole success result in row form. */
  readonly rowOutput: z.ZodType;
  readonly budget: ToolBudget;
  execute(input: unknown, context: ToolContext): Promise<ToolResult<unknown>>;
  /** A column-form result with every table expanded to row objects; an error result as it is. */
  rows(result: ToolResult<unknown>): ToolResult<z.output<D>>;
}

function scopeOf(
  context: ToolContext,
  call: LedgerCall,
  routes: string[],
  times: number[],
): RunScope {
  const get: RunScope["get"] = async (template, path, query, timeoutMs) => {
    if (!routes.includes(template)) routes.push(template);
    const answer = await context.api.get(path, query, {
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      signal: context.signal,
    });
    times.push(answer.fetchedAt);
    return answer;
  };
  return {
    ledger: call,
    at: context.at ?? null,
    get,
    async read(schema, template, path, query, timeoutMs) {
      const answer = await get(template, path, query, timeoutMs);
      if (!answer.ok) throw new ToolFailure(answer.error);
      const parsed = schema.safeParse(answer.body);
      if (!parsed.success)
        throw new ToolFailure(toolError("contract_mismatch", { httpStatus: 200 }));
      return parsed.data;
    },
    resolve(handle, kind, path) {
      const resolution = call.resolve(handle, kind);
      if (!resolution.ok) {
        throw new ToolFailure(
          toolError(resolution.code, {
            issues: [{ path, message: `${handle} is not a ${kind} handle of this conversation` }],
          }),
        );
      }
      return resolution.entry;
    },
  };
}

function failure(name: ToolName, error: ToolError, routes: string[], at: number): ErrorResult {
  return { ok: false, tool: name, error, routes, fetchedAt: berlinTime(at) };
}

/** A tool: input checked first, the routes read through the client, every failure typed. */
export function defineTool<I extends z.ZodType, D extends z.ZodType>(
  spec: ToolSpec<I, D>,
): ToolDefinition<I, D> {
  const rowOutput = successSchema(spec.name, spec.data, spec.sources);
  const columns = columnForm(spec.data);
  const output = successSchema(spec.name, columns, spec.sources);
  return {
    name: spec.name,
    description: columns === spec.data ? spec.description : `${spec.description} ${TABLE_TEXT}`,
    input: spec.input,
    data: spec.data,
    output,
    rowOutput,
    budget: spec.budget,
    rows(result) {
      if (!result.ok) return result;
      return { ...result, data: expandTables(spec.data, result.data) as z.output<D> };
    },
    async execute(raw, context) {
      const routes: string[] = [];
      const times: number[] = [];
      const latest = () => (times.length > 0 ? Math.max(...times) : context.api.now());
      const parsed = spec.input.safeParse(raw);
      if (!parsed.success) {
        return failure(spec.name, inputError(parsed.error), routes, latest());
      }
      const call = context.ledger.begin();
      try {
        const scope = scopeOf(context, call, routes, times);
        const { data, source } = await spec.run(parsed.data, scope);
        const rowResult = {
          ok: true as const,
          tool: spec.name,
          data,
          provenance: { routes, fetchedAt: berlinTime(latest()), ...source },
        };
        const checkedRows = rowOutput.safeParse(rowResult);
        if (!checkedRows.success) throw checkedRows.error;
        if (context.form === "rows") {
          call.commit();
          return rowResult;
        }
        const result = { ...rowResult, data: packTables(spec.data, rowResult.data) };
        const checked = output.safeParse(result);
        if (!checked.success) throw checked.error;
        call.commit();
        return result;
      } catch (error) {
        call.rollback();
        if (!(error instanceof ToolFailure || error instanceof LedgerFullError)) {
          context.onInternalError?.(spec.name, error);
        }
        return failure(spec.name, errorOf(error), routes, latest());
      }
    },
  };
}

function inputError(error: z.ZodError): ToolError {
  const issues = error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
  return toolError("invalid_input", { issues });
}

function errorOf(error: unknown): ToolError {
  if (error instanceof ToolFailure) return error.error;
  if (error instanceof LedgerFullError) return toolError("ledger_full");
  return toolError("internal_error");
}
