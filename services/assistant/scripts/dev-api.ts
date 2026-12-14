const env = process.env;
const database = env.DEV_API_DATABASE;
if (!database || !/^[a-z0-9_]+$/.test(database)) {
  process.stderr.write(
    `Usage:
  DEV_API_DATABASE=<database> DEV_API_PORT=<port> [API_CLOCK_AT=<ISO instant>] \\
    node --env-file=<.env> --import ./packages/assistant-tools/scripts/api-clock.ts \\
    services/assistant/scripts/dev-api.ts

Starts the API of this checkout on a local database, read only, without Valkey and without the
router, for the assistant's smoke set and recordings. POSTGRES_USER, POSTGRES_PASSWORD and
POSTGRES_PORT come from the environment file. API_CLOCK_AT moves the clock of the process to a
recorded day.
`,
  );
  process.exit(2);
}
const user = env.POSTGRES_USER ?? "gerlines";
const password = encodeURIComponent(env.POSTGRES_PASSWORD ?? "");
const port = env.POSTGRES_PORT || "5433";
const readOnly = "options=-c%20default_transaction_read_only%3Don";
for (const name of ["SEARCH", "STATS", "STATUS", "SIGNALS", "VEHICLE", "BOARDS"]) {
  delete env[`${name}_DATABASE_URL`];
}
env.SEARCH_DATABASE_URL = `postgres://${user}:${password}@127.0.0.1:${port}/${database}?${readOnly}`;
env.API_HOST = "127.0.0.1";
env.API_PORT = env.DEV_API_PORT ?? "8922";
if (env.DEV_API_KEEP_LIVE !== "1") {
  delete env.VALKEY_URL;
  delete env.ROUTER_BASE_URL;
}
await import("../../../apps/api/src/server.ts");
