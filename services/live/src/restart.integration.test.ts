import Valkey from "iovalkey";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INSTANCE_PREFIX, KEY_COUNTER, ValkeyKeyStore } from "./engine/keys.ts";
import { SEQUENCE_EPOCH } from "./publish/restore.ts";
import { expectRestartWithLostKeys, restartRuns, T } from "./restart.test-support.ts";

/**
 * `live run`'s restart against a real Valkey: the server of VALKEY_TEST_URL, always on database
 * RESTART_TEST_DB, which this test owns and flushes (as a lost Valkey would be). Skipped without a
 * reachable server unless GERLINES_VALKEY_TESTS=required, which turns the skip into a failure.
 */
const RESTART_TEST_DB = 15;
const valkeyUrl = process.env.VALKEY_TEST_URL?.trim();
const required = process.env.GERLINES_VALKEY_TESTS === "required";

/** The server of VALKEY_TEST_URL without its database path, which would win over `db`. */
function serverUrl(): string {
  if (!valkeyUrl || !URL.canParse(valkeyUrl)) return "redis://127.0.0.1:1";
  const url = new URL(valkeyUrl);
  url.pathname = "";
  return url.toString();
}

function connect(): Valkey {
  return new Valkey(serverUrl(), {
    db: RESTART_TEST_DB,
    lazyConnect: true,
    connectTimeout: 2_000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
}

async function reachable(): Promise<boolean> {
  if (!valkeyUrl) return false;
  const probe = connect();
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const available = await reachable();
if (!available && required) {
  throw new Error(
    valkeyUrl
      ? "the Valkey of VALKEY_TEST_URL is not reachable and Valkey tests are required"
      : "VALKEY_TEST_URL is not set and Valkey tests are required (GERLINES_VALKEY_TESTS=required)",
  );
}

describe.skipIf(!available)(
  `live run restarts with a real Valkey key store (database ${RESTART_TEST_DB})`,
  () => {
    const valkey = connect();
    let onTestDatabase = false;
    const flush = async () => {
      if (!onTestDatabase) throw new Error(`not connected to database ${RESTART_TEST_DB}`);
      await valkey.flushdb();
    };

    beforeAll(async () => {
      await valkey.connect();
      const client = String(await valkey.call("CLIENT", "INFO"));
      expect(client).toMatch(new RegExp(`\\bdb=${RESTART_TEST_DB}\\b`));
      onTestDatabase = true;
      await flush();
    });

    afterAll(async () => {
      if (onTestDatabase) await flush();
      await valkey.quit();
    });

    it("writes frames again after the key database was flushed between the runs", async () => {
      await expectRestartWithLostKeys(valkey, flush);
    });

    it("writes frames again when the counter came back older than the chain", async () => {
      await expectRestartWithLostKeys(valkey, async () => {
        await flush();
        await valkey.set(KEY_COUNTER, String(T - SEQUENCE_EPOCH - 10));
      });
    });

    it("raises and starts the counter in one script on the server", async () => {
      await flush();
      const store = new ValkeyKeyStore(valkey, { start: 1000, minimum: 5000 });
      const instance = restartRuns[0]?.instanceId as string;
      expect((await store.keysFor([instance])).get(instance)).toBe(5000);
      expect(await valkey.get(KEY_COUNTER)).toBe("5000");
      await valkey.set(KEY_COUNTER, "100");
      const second = restartRuns[1]?.instanceId as string;
      expect((await store.keysFor([second])).get(second)).toBe(5001);
      expect(await valkey.get(`${INSTANCE_PREFIX}5001`)).toBe(second);
      expect((await store.renew([second])).get(second)).toBe(5002);
      expect(await valkey.get(`${INSTANCE_PREFIX}5002`)).toBe(second);
    });
  },
);
