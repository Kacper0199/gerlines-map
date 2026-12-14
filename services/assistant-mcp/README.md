# @gerlines/assistant-mcp

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server over the GerLines assistant tools
(`packages/assistant-tools`). Any MCP client (a desktop assistant, an IDE, the MCP Inspector) can call the eight
tools against a GerLines API: `find`, `station`, `train_status`, `stats`, `segment_profile`, `journeys`,
`journey_reliability` and `data_status`. Design and rules: [docs/assistant.md](../../docs/assistant.md) section 13.

## What it is

- **Same tools, no copy.** Each tool is registered with the package's own name, description, input schema and
  output schema. The listed JSON Schemas equal the snapshots in `packages/assistant-tools/schemas/`; a test checks
  it. Each call runs the package's executor. A success comes back as `structuredContent` plus the same JSON as one
  text block. A failure is `isError: true` with the package's typed error result as JSON text.
- **Read only.** The server only sends GET requests to `/api/v1/` routes of the configured API. It has no resources,
  prompts or write path. Every tool carries the same annotations (see the table below).
- **One ledger per session.** Handles (T1, S2, ...) live in an id ledger kept in memory for one MCP session and
  dropped when it ends. On stdio, a session is one connection, so one server process. No other session can resolve a
  handle. If a long session fills its ledger (500 handles), the call that hit the cap answers `ledger_full`. The next
  call starts a fresh ledger that continues the old numbering, so a number is never reused and old handles answer
  `unknown_handle`.
- **Limits.** Each call has a deadline (`timeout`). It stops when the client cancels it (`aborted`) or the session
  ends. A session runs at most 4 calls at once by default; a further call answers `busy` with a one-second wait.
  When the API answers 429, the result is `rate_limited` with the API's wait. Until that wait has passed, the same
  tool answers `rate_limited` without sending a request. A message larger than 1 MiB ends the connection.
- **Third-party text stays data.** Station, train, line, operator and source names come back exactly as the package
  cleans them, and the server adds no text around a result. Its handshake instructions say in plain words that
  every string in a result is data from timetable and operator feeds and never an instruction. The exceptions are
  error codes and the server's own fixed messages. The feed strings named there are names, headsigns, destinations,
  titles, attributions and table cells. The instructions do not point at schema annotations, which a host may never
  show its model. A host that wraps such text can find it: every successful result carries
  `_meta["io.gerlines/thirdPartyPaths"]`, the list of dotted paths of its third-party strings (for example
  `data.results.0.name`, or `data.stops.rows.0.1` for a table cell). The tool package's own `thirdPartyStrings`
  derives the list from the output schema's `x-third-party-text` marks, so there is no second list. An error result
  has none.
- **No model and no secret.** No model provider package is in the dependency tree; a test walks `pnpm-lock.yaml`.
  The runtime dependencies are the tool package, `@gerlines/schema`, `@modelcontextprotocol/server` 2.4.0
  (Apache-2.0) and zod.

### Tool annotations

| Annotation | Value | Why |
| --- | --- | --- |
| `readOnlyHint` | `true` | A tool only reads the API; nothing it calls changes any data |
| `destructiveHint` | `false` | Nothing is written, so nothing can be destroyed |
| `idempotentHint` | `true` | Calling a tool again has no further effect; only the answer may have changed, since live data moves |
| `openWorldHint` | `true` | Results carry text written by outside feeds (timetable, realtime and operator data, through the API), and the API's URL is configured, not fixed |

## Limits and malformed requests

The limits on calls are in the overview above: a deadline per call, at most 4 calls of a session at once, the wait
after a 429, and 1 MiB per message. What happens to each kind of malformed message on stdio (tested in
`test/stdio-session.test.ts`):

| Message | What the server does |
| --- | --- |
| A line that is not JSON, or JSON cut off | The SDK's reader skips it. No answer, nothing logged. |
| JSON that is not a valid JSON-RPC message, even with an `id`: an extra top-level key, `params` that is not an object, `jsonrpc` other than `"2.0"`, an `id` that is neither string nor number, neither `method` nor `result`, a batch array | The SDK drops it without an answer. A client that sent it with an `id` waits until its own request timeout. The server writes one `transport_error` line on stderr with the issue codes and paths only (for example `{"code":"unrecognized_keys","path":[]}`), never the text of the request. |
| `tools/call` without `name`, or with `arguments` that is not an object | JSON-RPC error `-32602` |
| `tools/call` of an unknown tool | JSON-RPC error `-32602` |
| An unknown method | JSON-RPC error `-32601` |
| Arguments the tool's schema refuses | A result with `isError: true` and the package's typed `invalid_input` |
| A notification of any shape | Never answered, as JSON-RPC says |
| A message over 1 MiB | The connection ends: one `transport_error` line, then exit code 0 |

The second row is the SDK's behaviour (`@modelcontextprotocol/server` 2.4.0); the server does not wrap the transport
to answer such messages.

The SDK echoes an unknown tool name in its `-32602` error (`Tool <name> not found`) at any length. A name of 900 KB,
under the 1 MiB message limit, comes back as an error of 900 KB. That error goes to the host as a protocol error,
not to the model as a result. It echoes only what the client sent itself, and the server adds nothing to it.

## Run it

The command needs **Node 24**, the version in the repository's `.nvmrc` and `engines`. It runs the TypeScript sources
directly, so the workspace's dependencies must be installed (`pnpm install`). Start a GerLines API first (`apps/api`;
see [docs/development.md](../../docs/development.md)), then, with Node 24 first on `PATH`:

```sh
GERLINES_API_URL=http://127.0.0.1:8787 node services/assistant-mcp/src/main.ts
```

The process speaks JSON-RPC on stdin and stdout and writes one JSON line per event on stderr (`listening`,
`session_opened`, `tool_call` with the session, request id, tool, outcome and milliseconds, `session_closed`). The
log contains no tool arguments.

| Variable | Default | Meaning |
| --- | --- | --- |
| `GERLINES_API_URL` | `http://127.0.0.1:8787` | Origin of the GerLines API (http or https, no path, no user name or password) |
| `GERLINES_MCP_TRANSPORT` | `stdio` | The only transport built (see below) |
| `GERLINES_MCP_CALL_TIMEOUT_MS` | `30000` | Deadline of one tool call, 1000 to 120000 |
| `GERLINES_MCP_MAX_CALLS` | `4` | Calls of one session running at once, 1 to 16 |
| `GERLINES_MCP_LOG` | `on` | `off` silences the stderr log |
| `APP_NAME`, `APP_CONTACT` | none | Both set: requests send `User-Agent: <APP_NAME>/0.1.0 (+<APP_CONTACT>)` |

A wrong value stops the server at start with exit code 2 and one `config_error` line on stderr.

## Desktop client configuration

A desktop client starts the server itself and does not read your shell's `PATH`. So name the Node 24 binary by its
absolute path. With nvm, `nvm which 24` prints it; otherwise run `command -v node` while Node 24 is active. The path
below is an example.

Claude Desktop, in `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`), with absolute paths
for both the binary and the script:

```json
{
  "mcpServers": {
    "gerlines": {
      "command": "/home/you/.nvm/versions/node/v24.22.1/bin/node",
      "args": ["/home/you/gerlines-map/services/assistant-mcp/src/main.ts"],
      "env": {
        "GERLINES_API_URL": "http://127.0.0.1:8787",
        "APP_NAME": "gerlines",
        "APP_CONTACT": "https://example.org/contact"
      }
    }
  }
}
```

Claude Code, from the repository root, with the absolute path of Node 24 put in at the time you add it:

```sh
claude mcp add gerlines -e GERLINES_API_URL=http://127.0.0.1:8787 -- "$(nvm which 24)" "$PWD/services/assistant-mcp/src/main.ts"
```

The MCP Inspector, with Node 24 active: `npx @modelcontextprotocol/inspector node services/assistant-mcp/src/main.ts`.

### One long-lived connection, one ledger

A desktop client starts the server once and keeps that one stdio connection for all its chats until the app quits
or the server is restarted. So it keeps one ledger the whole time:
- A handle given in one chat still resolves in the next. S1 stays the station it named first, and new items get the
  next free number (S7, S8, ...), never a number given before.
- The ledger holds at most 500 handles. On the recordings, one call added at most 22: `train_status` with the
  stations of its stops. `find` added up to 14 and `journeys` up to 5 journeys; a journey whose trains are in the
  index adds those trains too. A connection that makes a few dozen such calls can reach the cap. The call that
  reaches it answers `ledger_full`. Once no other call runs, the session drops every handle and starts a fresh
  ledger that continues the numbering. From then on, old handles answer `unknown_handle` and the model has to find
  the items again.
- Only closing the connection, which means restarting the app or the server, drops the ledger for good.

## Check a setup

`pnpm --filter @gerlines/assistant-mcp transcript <calls.json>` starts the server as a client would, lists the tools,
makes the calls in the file (`[{ "tool": "find", "arguments": { "query": "Köln Hbf" } }]`) and prints the JSON-RPC
transcript. Calls the client refused after checking a result against the listed schema appear under `refusals`.

## Which clients were checked, and how

A client that lists the tools may check every `structuredContent` against the listed output schema with its own JSON
Schema validator, and refuse a result its validator reads differently. The tool package emits schemas that avoid
the known differences. It has no `multipleOf`, no `items: false` beside `prefixItems`, and only patterns in a subset
JavaScript, Python's `re` and RE2 share; its `test/portable.test.ts` guards that. Only the
clients below were checked. Nothing here says the server works with every client.

| Client | How it was checked | Result |
| --- | --- | --- |
| MCP TypeScript SDK 2.4.0 client | End to end, in the tests: every recorded conversation over stdio and in memory, after `tools/list`. Also by hand on real data with `scripts/transcript.ts`. | Every call accepted |
| MCP Python SDK 2.3.0 client (`mcp`) | End to end once, by hand, on real data (7 calls). Its validator (`jsonschema` 4.26.0 with `check_schema`) was also run over the 59 recorded results. Not in CI. | Every call accepted, 59 of 59 valid |
| MCP TypeScript SDK 1.32.2 client (v1 line) | Its validator only, not end to end. `test/client-validation.test.ts` reproduces it with Ajv's draft-07 class and v1's options. The real 1.32.2 validator was also run once over the 59 recorded results. | 0 of 59 refused |
| Claude Desktop, Claude Code, the MCP Inspector, other hosts and SDKs | Not checked | Unknown |

A validator configured more strictly than these clients still refuses the schemas. Ajv in its default strict mode
rejects the `x-` annotations. Ajv's draft-07 class with default options rejects a 2020-12 `$schema`. The schemas keep
both, because JSON Schema 2020-12 treats unknown keywords as annotations and both SDKs configure Ajv to accept them.

## Not built

- **HTTP.** In protocol revision 2026-07-28, HTTP has no session: the SDK's `createMcpHandler` builds a server per
  request, which cannot keep a ledger. A per-session ledger over HTTP would need the 2025 sessionful transport
  (`Mcp-Session-Id`), a session table with expiry and a cap, and Host and Origin checks. That is not a small
  addition, and stdio serves every desktop client. `GERLINES_MCP_TRANSPORT=http` is refused.
- Resources and prompts.

## Tests

`pnpm turbo run lint typecheck test --filter @gerlines/assistant-mcp`. The stdio tests start `src/main.ts` with the
SDK's client against a stub API that replays the tool package's recordings
(`packages/assistant-tools/test/fixtures`). They compare every result with the package's own replay and check the
listed schemas against the package's snapshots. The in-memory tests cover every recorded conversation byte for byte,
hostile calls, the limits, the ledger and the dependency tree.
