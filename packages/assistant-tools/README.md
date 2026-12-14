# @gerlines/assistant-tools

The typed, read-only tools an assistant calls: `find`, `station`, `train_status`, `stats`, `segment_profile`,
`journeys`, `journey_reliability` and `data_status` (`TOOLS`), and seven more that only the assistant service offers
(`MAP_TOOLS`: boards, running trains, lines, line profiles, warnings, the outlook and disruption durations). They are plain TypeScript over the public API, with zod 4 and no
model SDK. [docs/assistant.md](../../docs/assistant.md) section 11 describes them: handles and the id ledger,
column tables, units, provenance, third-party text, typed errors and size budgets. Section 13 describes the MCP
server that serves them (`services/assistant-mcp`).

## Schemas

Each tool's `input` and `output` are Zod schemas. Their JSON Schemas (draft 2020-12) come from one function,
`emittedJsonSchema(schema, io)` in `src/json-schema.ts`. The snapshots in `schemas/`, `thirdPartyStrings`, the
bound and ceiling tests and the MCP server all use it, and a test fails when a snapshot changes.

**The Zod schema is the authority, not the JSON Schema.** Every result passes its Zod output schema before a tool
returns it. One rule lives only in Zod: a number that is not whole has at most one decimal. The JSON Schema states it
as the annotation `x-decimals: 1`, which validators ignore, instead of `multipleOf: 0.1`. Standard validators (Ajv in
the MCP SDK's client among them) test `multipleOf` by floating-point division and refuse 2.3. So a JSON Schema
validator alone no longer bounds the decimals of a result. Build such a number with `tenths()`
from `src/tools/common.ts`. Its refinement keeps the rule, and its annotation keeps the size ceiling computable. The
ceiling and bound tests read `x-decimals` and fail on a number that states none.

Tables are written as fixed-length tuples. Their emitted schema keeps `prefixItems`, `minItems` and `maxItems`, but
not the `items: false` Zod writes beside them. A draft-07 reading, such as the validator of the v1 MCP
TypeScript client, ignores `prefixItems` and takes `items: false` as "no items at all", so it refused every table. The
length stays fixed by `minItems` and `maxItems` and by Zod. The bound test counts a tuple as bounded only when its
`maxItems` equals its length.

### Patterns: the portable subset

Every emitted `pattern` keeps to a regex subset that JavaScript (with or without the `u` flag), Python's `re` and RE2
all compile and read alike. `isPortablePattern` in `src/json-schema.ts` checks it:

- `^` only first and `$` only last.
- Printable characters of the Basic Multilingual Plane as literals, except `^$\.*+?()[]{}|`.
- The escapes `\d`, `\xHH`, and a backslash before one of `^$\.*+?()[]{}|/`. Inside a class, `\-` is allowed too.
- Classes `[...]` and `[^...]` of those, with ascending ranges. No nested `[`, and none of the doubled `&&`, `~~`,
  `||`, `--`.
- Groups `(...)` and `(?:...)`, and alternation `|`.
- The quantifiers `*`, `+`, `?`, `{n}`, `{n,}` and `{n,m}`, never lazy or stacked. Counts go up to 1000, also when
  multiplied through nested groups as RE2 counts them, so `(a{10}){100}` is admitted and `(a{1000}){1000}` refused.

So there are no Unicode property escapes (`\p{...}`), no `\u` escapes, no lookaround, no named groups, no
backreferences and no `\s`, `\w`, `\b` or `.`. The subset still has known lenient differences: Python's `\d` also
matches other scripts' digits, and its `$` also matches before a final newline. Neither makes a validator refuse a
value Zod accepts.

A Zod pattern outside the subset is emitted as the annotation `x-pattern`, and Zod keeps enforcing it. Today these
are the clean-text rule (no control, format or private-use character, no lone surrogate), the licence URL, the
operator names in the `journeys` and `journey_reliability` inputs and the ledger snapshot, and the forecast model in
`train_status`: 135 patterns in all. The first two
also get a portable `pattern` that refuses every control character (Unicode category Cc), `^[^\x00-\x1f\x7f-\x9f]*$`
and `^https:\/\/[^ \x00-\x1f\x7f-\x9f]+$`. The format, private-use and surrogate characters these let through are
refused by Zod. The cleaning of names (`dataText`) is unchanged. The ceiling test checks that each portable form
admits every sample of its Zod pattern. The bound test reads `x-pattern` before `pattern`.

`test/portable.test.ts` guards every emitted schema in `schemas/`. It fails on `multipleOf`, on `items: false` beside
`prefixItems`, on a pattern outside the subset, and on a keyword or format outside its allowlist. It checks patterns
against the subset and does not compile them in Python or RE2, because no Python is set up in the CI job that runs
it.

Every recorded result is checked against its emitted JSON Schema in that Ajv validator, and the check also fails if a
schema carries `multipleOf`. The check lives in `services/assistant-mcp`
(`test/client-validation.test.ts`), which already depends on the SDK's validator, so this package takes no new
dependency. It runs in the same CI run as this package's tests, because that package's turbo inputs cover these files.

## Tests and recordings

`pnpm turbo run lint typecheck test --filter @gerlines/assistant-tools`. The recordings in `test/fixtures/` are
real answers of the local API (databases and days in section 11). `pnpm --filter @gerlines/assistant-tools record`
records them again with the variables its usage text names.
