const POSITION = /^\d+$/;

interface Packed {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly unknown[])[];
}

function isPacked(node: unknown): node is Packed {
  if (typeof node !== "object" || node === null) return false;
  const { columns, rows } = node as { columns?: unknown; rows?: unknown };
  return (
    Array.isArray(columns) &&
    columns.every((column) => typeof column === "string") &&
    Array.isArray(rows) &&
    rows.every((row) => Array.isArray(row))
  );
}

interface Step {
  /** Row-form segments this step adds. */
  readonly out: readonly string[];
  readonly node: unknown;
  /** Segments of the path this step used. */
  readonly used: number;
}

/** A cell named as the column form shows it: `rows`, the row's position, the column's position. */
function cellByPosition(table: Packed, rest: readonly string[]): Step | null {
  const [marker, row, column] = rest;
  if (marker !== "rows" || !POSITION.test(row ?? "") || !POSITION.test(column ?? "")) return null;
  const name = table.columns[Number(column)];
  const cells = table.rows[Number(row)];
  if (name === undefined || cells === undefined) return null;
  return { out: [row as string, ...name.split(".")], node: cells[Number(column)], used: 3 };
}

/** A cell named in row form, the row's position and then the column's name, which may be dotted. */
function cellByName(table: Packed, rest: readonly string[]): Step | null {
  const cells = POSITION.test(rest[0] ?? "") ? table.rows[Number(rest[0])] : undefined;
  if (cells === undefined) return null;
  for (let length = rest.length - 1; length > 0; length -= 1) {
    const column = table.columns.indexOf(rest.slice(1, 1 + length).join("."));
    if (column >= 0) {
      return { out: rest.slice(0, 1 + length), node: cells[column], used: 1 + length };
    }
  }
  return null;
}

function stepOf(node: unknown, rest: readonly string[]): Step | null {
  if (isPacked(node)) return cellByPosition(node, rest) ?? cellByName(node, rest);
  const segment = rest[0];
  if (segment === undefined || typeof node !== "object" || node === null) return null;
  const child = Array.isArray(node)
    ? node[Number(segment)]
    : (node as Record<string, unknown>)[segment];
  return { out: [segment], node: child, used: 1 };
}

/**
 * The row-form path of a path a model read off the column form of a result. A table reaches a
 * model as column names once and rows as arrays, so a model may name a cell as it sees it:
 * `byCategory.rows.0.4`, row 0 and column 4. That is the cell `byCategory.0.punctual6Percent` of
 * the row form, and this gives that path. Any other path comes back as it is, so every failure
 * of the resolver stays the resolver's.
 */
export function rowFormSegments(result: unknown, segments: readonly string[]): readonly string[] {
  if (!segments.includes("rows")) return segments;
  const inProvenance = segments[0] === "provenance";
  const record = (typeof result === "object" && result !== null ? result : {}) as Record<
    string,
    unknown
  >;
  let node: unknown = inProvenance ? record.provenance : record.data;
  const out: string[] = inProvenance ? ["provenance"] : [];
  let at = inProvenance ? 1 : 0;
  while (at < segments.length) {
    const step = stepOf(node, segments.slice(at));
    if (step === null) return [...out, ...segments.slice(at)];
    out.push(...step.out);
    node = step.node;
    at += step.used;
  }
  return out;
}
