import { createApp } from "../app.ts";
import { OPENAPI_PATH } from "../search/openapi.ts";

/** The exact bytes `/openapi.json` serves from an app without services. */
export async function servedOpenApiDocument(): Promise<string> {
  const app = createApp({ logger: { error: () => undefined } });
  return (await app.request(OPENAPI_PATH)).text();
}
