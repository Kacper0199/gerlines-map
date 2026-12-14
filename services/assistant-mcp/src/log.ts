/** One structured event; written as a JSON line on stderr, since stdout carries the protocol. */
export type LogEvent = { readonly event: string } & Readonly<Record<string, unknown>>;

export type Logger = (event: LogEvent) => void;

export const silentLogger: Logger = () => undefined;

export function stderrLogger(
  write: (line: string) => void = (line) => void process.stderr.write(line),
  now: () => Date = () => new Date(),
): Logger {
  return (event) => write(`${JSON.stringify({ at: now().toISOString(), ...event })}\n`);
}

/** What a log line keeps of an unexpected error: its class and a short message, never a stack. */
export function errorSummary(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message.slice(0, 200) };
  return { name: typeof error, message: "" };
}

/** Transport messages of the SDK that hold no request text, kept in the log as they are. */
const FIXED_TRANSPORT_MESSAGES = [
  /^ReadBuffer exceeded maximum size of \d+ bytes$/,
  /^StdioServerTransport is closed$/,
];
const ISSUE_CODE = /^[a-z_]{1,40}$/;
const PATH_KEY = /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/;
const ISSUES_KEPT = 10;

export interface IssueSummary {
  readonly code: string;
  readonly path: (string | number)[];
}

/** A path key as the log keeps it: an index, a plain key, or `*` for anything else. */
function pathKey(key: unknown): string | number {
  if (typeof key === "number") return key;
  return typeof key === "string" && PATH_KEY.test(key) ? key : "*";
}

/** The code and path of each issue, nested union issues included. */
function issuesOf(issues: readonly unknown[], out: IssueSummary[]): IssueSummary[] {
  for (const issue of issues) {
    if (out.length >= ISSUES_KEPT || typeof issue !== "object" || issue === null) continue;
    const { code, path, errors } = issue as { code?: unknown; path?: unknown; errors?: unknown };
    out.push({
      code: typeof code === "string" && ISSUE_CODE.test(code) ? code : "other",
      path: (Array.isArray(path) ? path : []).slice(0, 10).map(pathKey),
    });
    const branches = Array.isArray(errors) ? errors.filter(Array.isArray) : [];
    for (const branch of branches) issuesOf(branch, out);
  }
  return out;
}

/**
 * What a log line keeps of an error the transport reports: never the text of a request. A message
 * that failed the JSON-RPC schema (a `ZodError`) gives its issue codes and paths only; another
 * error gives its class, a system error code, and its message only when it is fixed SDK text.
 */
export function transportErrorSummary(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: typeof error };
  const issues = (error as { issues?: unknown }).issues;
  if (Array.isArray(issues)) return { name: error.name, issues: issuesOf(issues, []) };
  const code = (error as { code?: unknown }).code;
  return {
    name: error.name,
    ...(typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? { code } : {}),
    ...(FIXED_TRANSPORT_MESSAGES.some((fixed) => fixed.test(error.message))
      ? { message: error.message }
      : {}),
  };
}
