# Assistant service

The service behind the chat panel: it answers questions about trains in Germany from the tools of
`@gerlines/assistant-tools`, with every number rendered by code (`@gerlines/assistant-grounding`), as the UI message
stream of `@gerlines/assistant-contract`. The design, the contract and the measurements are in
[docs/assistant.md](../../docs/assistant.md), sections 15 and 16.

## Run

```sh
# recorded mode: no model key, answers the listed questions from recorded streams
node services/assistant/src/main.ts

# live mode: the model key comes from the environment file
ASSISTANT_USAGE_FILE=data/assistant/usage.jsonl node --env-file=.env services/assistant/src/main.ts
```

It listens on `127.0.0.1:8921` and needs the API at `GERLINES_API_URL` (default `http://127.0.0.1:8787`) in live
mode. The web dev server proxies `/assistant` to it when `ASSISTANT_PROXY_TARGET=http://127.0.0.1:8921` is set.
Every variable is in section 16.2 of the document above.

```sh
curl 'http://127.0.0.1:8921/assistant/v1/capabilities?locale=en'
curl -N -X POST http://127.0.0.1:8921/assistant/v1/chat -H 'content-type: application/json' -d '{
  "messages": [{ "id": "u1", "role": "user", "parts": [{ "type": "text", "text": "How punctual are trains at Köln Hbf today?" }] }],
  "locale": "en", "session": "a-random-id-of-the-tab", "questionId": "station-today" }'
```

## Scripts

| Script | What it does |
| --- | --- |
| `scripts/dev-api.ts` | starts the API of this checkout read only on a local database, with the clock of a recorded day |
| `scripts/smoke.ts` | asks a running service nine questions in three languages over HTTP and prints answers and times |
| `scripts/record.ts` | asks a running live service the listed questions and keeps the streams in `recorded/` |

`smoke.ts` and `record.ts` against a live service spend real model tokens. Set `ASSISTANT_USAGE_FILE` and
`ASSISTANT_HARD_CAP_USD` first; the usage file is the record of what was spent.

## Tests

`pnpm --filter @gerlines/assistant test` runs without a key and without a network: scripted models in place of the
provider, the frozen tool results of `@gerlines/assistant-evals` in place of the API.
