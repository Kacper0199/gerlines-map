/** The class name of a thrown error for a log line, never its message; anything else thrown, as text. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : String(error);
}
