import { z } from "zod";

/**
 * Tables: a list of uniform rows is written as columns, the keys once and each row as an array in
 * that order, so a result does not repeat its keys on every row. A tool declares such a list with
 * `table(rowSchema, max)` in its row-form data schema; the column form, its schema and the way back
 * are derived from that one declaration. Nested objects of a row become dotted columns
 * (`arrival.scheduled`); a nested object that is null has every one of its columns null; a column
 * that only one kind of a union has is null in the rows of the other kinds.
 */

type Schema = z.ZodType;

interface TableDeclaration {
  readonly row: Schema;
  readonly max: number;
}

const TABLES = new WeakMap<Schema, TableDeclaration>();

/**
 * A list of uniform rows, written as columns in a tool result. Describe it here: a wrapper made
 * later (`.describe()` on the list) would hide the declaration; `.optional()` and `.nullable()` are
 * fine.
 */
export function table<R extends Schema>(row: R, max: number, description?: string) {
  const list = description ? z.array(row).max(max).describe(description) : z.array(row).max(max);
  TABLES.set(list, { row, max });
  return list;
}

/** The sentence the description of every tool with a table carries. */
export const TABLE_TEXT =
  "A table comes as columns, its field names once (a dotted name such as arrival.scheduled is a field inside a field), and rows, one array per row with its values in the order of columns, null kept as null.";

/** A table as a result holds it: the column names once, then one array per row in that order. */
export interface Table {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly unknown[])[];
}

interface Column {
  readonly key: string;
  readonly schema: Schema;
}

function unwrapped(schema: Schema): { inner: Schema; nullable: boolean } {
  let inner = schema;
  let nullable = false;
  for (;;) {
    if (inner instanceof z.ZodNullable) {
      nullable = true;
      inner = inner.unwrap() as Schema;
    } else return { inner, nullable };
  }
}

function objectOptions(schema: Schema): z.ZodObject[] | null {
  if (schema instanceof z.ZodObject) return [schema];
  if (
    schema instanceof z.ZodUnion &&
    schema.options.every((option) => option instanceof z.ZodObject)
  ) {
    return schema.options as z.ZodObject[];
  }
  return null;
}

function isOptional(schema: Schema): boolean {
  let inner = schema;
  for (;;) {
    if (inner instanceof z.ZodOptional) return true;
    if (!(inner instanceof z.ZodNullable)) return false;
    inner = inner.unwrap() as Schema;
  }
}

/** True when an object always has a value that is not null, so all-null cells can only mean null. */
function hasRequiredLeaf(option: z.ZodObject): boolean {
  return Object.values(option.shape).some((field) => {
    if (field instanceof z.ZodNullable || field instanceof z.ZodOptional) return false;
    const options = objectOptions(field as Schema);
    return options === null || options.every(hasRequiredLeaf);
  });
}

/**
 * Refuses a part of a row that the columns could not give back exactly: an optional key (a row keeps
 * every key), a table inside a row, a nullable object whose fields can all be null, a union of
 * objects without a literal key that tells them apart.
 */
function checkColumn(schema: Schema, prefix: string): void {
  if (isOptional(schema)) throw new Error(`table column ${prefix} is optional; use nullable`);
  if (TABLES.has(schema)) throw new Error(`table column ${prefix} is itself a table`);
  const { inner, nullable } = unwrapped(schema);
  const options = objectOptions(inner);
  if (options === null) return;
  if (nullable && !options.every(hasRequiredLeaf)) {
    throw new Error(`table column group ${prefix} is nullable but has no field that is never null`);
  }
  if (options.length > 1 && discriminatorOf(options) === null) {
    throw new Error(`table column group ${prefix} is a union without a literal key in every kind`);
  }
}

/**
 * The leaf columns of a row schema, nested objects and unions of objects flattened; refused when the
 * tool is defined if the columns could not give the row back exactly (`checkColumn`).
 */
function columnsOf(schema: Schema, prefix: string, outerNullable: boolean): Column[] {
  checkColumn(schema, prefix);
  const { inner, nullable } = unwrapped(schema);
  const options = objectOptions(inner);
  if (options === null) {
    const leaf = outerNullable && !nullable ? schema.nullable() : schema;
    return [{ key: prefix, schema: leaf }];
  }
  const union = options.length > 1;
  const byKey = new Map<string, Schema[]>();
  const seen: string[] = [];
  for (const option of options) {
    for (const [key, value] of Object.entries(option.shape)) {
      if (!byKey.has(key)) {
        byKey.set(key, []);
        seen.push(key);
      }
      byKey.get(key)?.push(value as Schema);
    }
  }
  return seen.flatMap((key) => {
    const schemas = byKey.get(key) ?? [];
    const partial = union && schemas.length < options.length;
    const merged =
      schemas.length === 1 || schemas.every((candidate) => candidate === schemas[0])
        ? (schemas[0] as Schema)
        : z.union(schemas as [Schema, Schema, ...Schema[]]);
    const name = prefix === "" ? key : `${prefix}.${key}`;
    return columnsOf(merged, name, outerNullable || nullable || partial);
  });
}

const columnCache = new WeakMap<Schema, Column[]>();

function columnsOfRow(row: Schema): Column[] {
  let columns = columnCache.get(row);
  if (columns === undefined) {
    columns = columnsOf(row, "", false);
    columnCache.set(row, columns);
  }
  return columns;
}

/** The column names of a table's rows. */
export function columnNames(row: Schema): string[] {
  return columnsOfRow(row).map((column) => column.key);
}

function tableSchema(declaration: TableDeclaration): Schema {
  const columns = columnsOfRow(declaration.row);
  const names: Schema[] = columns.map((column) => z.literal(column.key));
  const cells: Schema[] = columns.map((column) => column.schema);
  return z.strictObject({
    columns: z
      .tuple(names as [Schema, ...Schema[]])
      .describe("Column names, the keys of every row"),
    rows: z
      .array(z.tuple(cells as [Schema, ...Schema[]]))
      .max(declaration.max)
      .describe("One array per row, its values in the order of columns"),
  });
}

function withMeta(old: Schema, fresh: Schema): Schema {
  const meta = z.globalRegistry.get(old);
  return meta ? fresh.meta(meta) : fresh;
}

function maxItemsOf(list: Schema): number {
  const maxItems = (z.toJSONSchema(list) as { maxItems?: number }).maxItems;
  if (maxItems === undefined) throw new Error("a list around a table needs a maximum");
  return maxItems;
}

function objectColumnForm(schema: z.ZodObject): Schema {
  let changed = false;
  const shape: Record<string, Schema> = {};
  for (const [key, value] of Object.entries(schema.shape)) {
    shape[key] = columnForm(value as Schema);
    if (shape[key] !== value) changed = true;
  }
  return changed ? withMeta(schema, z.strictObject(shape)) : schema;
}

/** The column form of a data schema: every declared table replaced by its column schema. */
export function columnForm(schema: Schema): Schema {
  const declaration = TABLES.get(schema);
  if (declaration) return withMeta(schema, tableSchema(declaration));
  if (schema instanceof z.ZodObject) return objectColumnForm(schema);
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) {
    const inner = columnForm(schema.unwrap() as Schema);
    if (inner === schema.unwrap()) return schema;
    return withMeta(schema, schema instanceof z.ZodNullable ? inner.nullable() : inner.optional());
  }
  if (schema instanceof z.ZodArray) {
    const element = columnForm(schema.element as Schema);
    if (element === schema.element) return schema;
    return withMeta(schema, z.array(element).max(maxItemsOf(schema)));
  }
  return schema;
}

function valueAt(row: unknown, key: string): unknown {
  let value: unknown = row;
  for (const part of key.split(".")) {
    if (value === null || value === undefined || typeof value !== "object") return null;
    value = (value as Record<string, unknown>)[part];
  }
  return value === undefined ? null : value;
}

function packTable(declaration: TableDeclaration, rows: readonly unknown[]): Table {
  const keys = columnNames(declaration.row);
  return { columns: keys, rows: rows.map((row) => keys.map((key) => valueAt(row, key))) };
}

/** The literal key that tells the objects of a union apart, such as `status` or `kind`. */
function discriminatorOf(options: z.ZodObject[]): string | null {
  const first = options[0];
  if (!first) return null;
  for (const key of Object.keys(first.shape)) {
    if (options.every((option) => option.shape[key] instanceof z.ZodLiteral)) return key;
  }
  return null;
}

function literalOf(schema: Schema): unknown {
  return (schema as z.ZodLiteral)._zod.def.values[0];
}

function expandValue(schema: Schema, prefix: string, cells: ReadonlyMap<string, unknown>): unknown {
  const { inner, nullable } = unwrapped(schema);
  const options = objectOptions(inner);
  if (options === null) return cells.get(prefix) ?? null;
  const within = [...cells.entries()].filter(
    ([key]) => prefix === "" || key.startsWith(`${prefix}.`),
  );
  if (nullable && within.every(([, value]) => value === null)) return null;
  let chosen = options[0] as z.ZodObject;
  const discriminator = options.length > 1 ? discriminatorOf(options) : null;
  if (discriminator !== null) {
    const value = cells.get(prefix === "" ? discriminator : `${prefix}.${discriminator}`);
    chosen =
      options.find((option) => literalOf(option.shape[discriminator] as Schema) === value) ??
      chosen;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(chosen.shape)) {
    out[key] = expandValue(value as Schema, prefix === "" ? key : `${prefix}.${key}`, cells);
  }
  return out;
}

/** The row objects of a table, as the row form of the tool writes them. */
export function expandTable(row: Schema, packed: Table): Record<string, unknown>[] {
  return packed.rows.map((values) => {
    const cells = new Map(packed.columns.map((key, i) => [key, values[i] ?? null]));
    return expandValue(row, "", cells) as Record<string, unknown>;
  });
}

function mapData(
  schema: Schema,
  value: unknown,
  onTable: (declaration: TableDeclaration, value: unknown) => unknown,
): unknown {
  const declaration = TABLES.get(schema);
  if (declaration) return onTable(declaration, value);
  if (value === null || value === undefined) return value;
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) {
    return mapData(schema.unwrap() as Schema, value, onTable);
  }
  if (schema instanceof z.ZodObject && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const field = schema.shape[key] as Schema | undefined;
      out[key] = field ? mapData(field, item, onTable) : item;
    }
    return out;
  }
  if (schema instanceof z.ZodArray && Array.isArray(value)) {
    return value.map((item) => mapData(schema.element as Schema, item, onTable));
  }
  return value;
}

/** Row-form data to the column form its schema declares. */
export function packTables(schema: Schema, data: unknown): unknown {
  return mapData(schema, data, (declaration, value) =>
    packTable(declaration, value as readonly unknown[]),
  );
}

/** Column-form data back to its row form: every table expanded to its row objects. */
export function expandTables(schema: Schema, data: unknown): unknown {
  return mapData(schema, data, (declaration, value) =>
    expandTable(declaration.row, value as Table),
  );
}
