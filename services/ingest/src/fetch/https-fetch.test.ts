import { mkdtemp, readFile, rm } from "node:fs/promises";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemClock } from "../clock.ts";
import { type ClientCertificate, loadClientCertificate } from "./client-certificate.ts";
import type { FetchRequest, FetchResult } from "./http-fetch.ts";
import { fetchWithCertificate } from "./https-fetch.ts";
import { createTlsFixtures, type TlsFixtures } from "./tls.test-support.ts";

const body = Buffer.from("trip updates ".repeat(400));
let tls: TlsFixtures;
let server: Server;
let base: string;
let dir: string;
const certificates: ClientCertificate[] = [];
const servers: { close(callback: () => void): unknown }[] = [];
const timers = new Set<ReturnType<typeof setInterval>>();

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const routes: Record<string, Handler> = {
  "/plain": (_request, response) => {
    response.writeHead(200, { "content-length": body.length }).end(body);
  },
  "/deflate": (_request, response) => {
    response.writeHead(200, { "content-encoding": "deflate" }).end(deflateSync(body));
  },
  "/br": (_request, response) => {
    response.writeHead(200, { "content-encoding": " BR " }).end(brotliCompressSync(body));
  },
  "/zstd": (_request, response) => {
    response.writeHead(200, { "content-encoding": "zstd" }).end(body);
  },
  "/corrupt-gzip": (_request, response) => {
    const packed = gzipSync(body);
    packed[20] = (packed[20] ?? 0) ^ 0xff;
    packed[21] = (packed[21] ?? 0) ^ 0xff;
    response.writeHead(200, { "content-encoding": "gzip" }).end(packed);
  },
  "/never": () => {},
  "/trickle": (_request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream" });
    const timer = setInterval(() => response.write("x"), 20);
    timers.add(timer);
    response.on("close", () => clearInterval(timer));
  },
  "/trickle-gzip": (_request, response) => {
    response.writeHead(200, { "content-encoding": "gzip" });
    const packed = gzipSync(body);
    let at = 0;
    const timer = setInterval(() => {
      if (at < packed.length) response.write(packed.subarray(at, at + 4));
      at += 4;
    }, 20);
    timers.add(timer);
    response.on("close", () => clearInterval(timer));
  },
  "/declared-oversize": (_request, response) => {
    response.writeHead(200, { "content-length": 5000 }).end("y".repeat(5000));
  },
  "/chunked-oversize": (_request, response) => {
    response.writeHead(200);
    response.write("z".repeat(3000));
    response.end("z".repeat(3000));
  },
  "/exact-limit": (_request, response) => {
    response.writeHead(200).end("e".repeat(4096));
  },
  "/503": (_request, response) => {
    response.writeHead(503, { "retry-after": "60" }).end("<html>down</html>");
  },
  "/redirect": (_request, response) => {
    response.writeHead(302, { location: "/plain" }).end();
  },
};

function answer(request: IncomingMessage, response: ServerResponse): void {
  const handler = routes[request.url ?? ""];
  if (handler) handler(request, response);
  else response.writeHead(404).end();
}

async function listening<T extends { listen: TcpServer["listen"]; address(): unknown }>(
  target: T,
): Promise<number> {
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  return (target.address() as AddressInfo).port;
}

beforeAll(async () => {
  tls = await createTlsFixtures();
  server = createServer(
    {
      key: tls.serverKey,
      cert: tls.serverCert,
      ca: [tls.caCert],
      requestCert: true,
      rejectUnauthorized: true,
    },
    answer,
  );
  base = `https://127.0.0.1:${await listening(server)}`;
  dir = await mkdtemp(join(tmpdir(), "gerlines-https-fetch-"));
}, 60_000);

afterAll(async () => {
  for (const timer of timers) clearInterval(timer);
  for (const certificate of certificates) certificate.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const other of servers) await new Promise<void>((resolve) => other.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
  await tls.cleanup();
});

function certificate(options: { path?: string; trustTestCa?: boolean } = {}): ClientCertificate {
  const loaded = loadClientCertificate(
    options.path ?? tls.p12Path,
    tls.password,
    options.trustTestCa === false ? {} : { ca: tls.caCert },
  );
  certificates.push(loaded);
  return loaded;
}

function request(url: string, overrides: Partial<FetchRequest> = {}): FetchRequest {
  return {
    url: url.startsWith("https://") ? url : `${base}${url}`,
    method: "GET",
    headers: { "user-agent": "gerlines/0.1.0 (+test@example.org)" },
    redirect: "manual",
    maxBytes: 4096 * 4,
    headersTimeoutMs: 2_000,
    totalTimeoutMs: 4_000,
    sink: { kind: "memory" },
    clientCertificate: certificate(),
    ...overrides,
  };
}

function failure(result: FetchResult) {
  if (result.kind !== "failure") throw new Error(`expected a failure, got status ${result.status}`);
  return result;
}

function response(result: FetchResult) {
  if (result.kind !== "response")
    throw new Error(`expected a response, got ${result.reason}: ${result.message}`);
  return result;
}

describe("fetchWithCertificate transfer decoding", () => {
  it("returns an identity body with its hash and length", async () => {
    const result = response(await fetchWithCertificate(request("/plain"), systemClock));
    expect(result.status).toBe(200);
    expect(result.body?.equals(body)).toBe(true);
    expect(result.bytes).toBe(body.length);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("decodes deflate and br, whatever the case and spacing of the header", async () => {
    for (const path of ["/deflate", "/br"]) {
      const result = response(await fetchWithCertificate(request(path), systemClock));
      expect(result.body?.equals(body)).toBe(true);
    }
  });

  it("refuses an encoding it cannot decode as a network failure that keeps the status", async () => {
    const result = failure(await fetchWithCertificate(request("/zstd"), systemClock));
    expect(result.reason).toBe("network");
    expect(result.message).toMatch(/unsupported content-encoding zstd/);
    expect(result.status).toBe(200);
  });

  it("reports a corrupt gzip body as a failure, not as a body", async () => {
    const result = failure(await fetchWithCertificate(request("/corrupt-gzip"), systemClock));
    expect(result.reason).toBe("truncated");
  });

  it("streams the body into a file", async () => {
    const path = join(dir, "feed.bin");
    const result = response(
      await fetchWithCertificate(
        request("/deflate", { sink: { kind: "file", path } }),
        systemClock,
      ),
    );
    expect(result.body).toBeUndefined();
    expect(result.bytes).toBe(body.length);
    expect((await readFile(path)).equals(body)).toBe(true);
  });
});

describe("fetchWithCertificate limits", () => {
  it("refuses a declared length over the limit before reading", async () => {
    const result = failure(
      await fetchWithCertificate(request("/declared-oversize", { maxBytes: 4096 }), systemClock),
    );
    expect(result.reason).toBe("too-large");
    expect(result.message).toMatch(/declared length 5000 exceeds 4096/);
  });

  it("stops a body without a declared length once it passes the limit", async () => {
    const result = failure(
      await fetchWithCertificate(request("/chunked-oversize", { maxBytes: 4096 }), systemClock),
    );
    expect(result.reason).toBe("too-large");
  });

  it("takes a body exactly at the limit", async () => {
    const result = response(
      await fetchWithCertificate(request("/exact-limit", { maxBytes: 4096 }), systemClock),
    );
    expect(result.bytes).toBe(4096);
  });
});

describe("fetchWithCertificate deadlines and faults", () => {
  it("gives up at the headers deadline when no response comes", async () => {
    const started = Date.now();
    const result = failure(
      await fetchWithCertificate(
        request("/never", { headersTimeoutMs: 150, totalTimeoutMs: 5_000 }),
        systemClock,
      ),
    );
    expect(result.reason).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives up at the total deadline when the body trickles", async () => {
    const started = Date.now();
    const result = failure(
      await fetchWithCertificate(
        request("/trickle", { headersTimeoutMs: 1_000, totalTimeoutMs: 300 }),
        systemClock,
      ),
    );
    expect(result.reason).toBe("timeout");
    expect(result.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives up at the total deadline when a compressed body trickles", async () => {
    const result = failure(
      await fetchWithCertificate(
        request("/trickle-gzip", { headersTimeoutMs: 1_000, totalTimeoutMs: 300 }),
        systemClock,
      ),
    );
    expect(result.reason).toBe("timeout");
  });

  it("reports a refused connection as a network failure", async () => {
    const closed = createTcpServer();
    const port = await listening(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const result = failure(
      await fetchWithCertificate(request(`https://127.0.0.1:${port}/plain`), systemClock),
    );
    expect(result.reason).toBe("network");
    expect(result.message).toMatch(/ECONNREFUSED/);
    expect(result.status).toBeUndefined();
  });

  it("reports a server certificate it does not trust as a network failure", async () => {
    const result = failure(
      await fetchWithCertificate(
        request("/plain", {
          clientCertificate: certificate({ path: tls.otherP12Path, trustTestCa: false }),
        }),
        systemClock,
      ),
    );
    expect(result.reason).toBe("network");
    expect(result.message).toMatch(/certificate/i);
  });

  it("reports a server that does not speak TLS as a network failure", async () => {
    const plain = createHttpServer((_request, reply) => reply.end("plain http"));
    servers.push(plain);
    const port = await listening(plain);
    const result = failure(
      await fetchWithCertificate(request(`https://127.0.0.1:${port}/plain`), systemClock),
    );
    expect(result.reason).toBe("network");
  });

  it("reports a connection dropped before the handshake as a network failure", async () => {
    const dropping = createTcpServer((socket) => socket.destroy());
    servers.push(dropping);
    const port = await listening(dropping);
    const result = failure(
      await fetchWithCertificate(request(`https://127.0.0.1:${port}/plain`), systemClock),
    );
    expect(result.reason).toBe("network");
  });

  it("fails without a throw when no certificate is given", async () => {
    const { clientCertificate: _, ...bare } = request("/plain");
    const result = failure(await fetchWithCertificate(bare, systemClock));
    expect(result.reason).toBe("network");
    expect(result.message).toMatch(/needs a client certificate/);
  });

  it("stops as aborted when the caller's signal is already aborted", async () => {
    const result = failure(
      await fetchWithCertificate(request("/plain"), systemClock, AbortSignal.abort()),
    );
    expect(result.reason).toBe("aborted");
  });

  it("stops as aborted when the caller aborts during the body", async () => {
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 100);
    const result = failure(
      await fetchWithCertificate(
        request("/trickle", { totalTimeoutMs: 5_000 }),
        systemClock,
        caller.signal,
      ),
    );
    expect(result.reason).toBe("aborted");
  });
});

describe("fetchWithCertificate responses without a body", () => {
  it("returns a non-2xx status with its headers and no body", async () => {
    const result = response(await fetchWithCertificate(request("/503"), systemClock));
    expect(result.status).toBe(503);
    expect(result.headers["retry-after"]).toBe("60");
    expect(result.body).toBeUndefined();
  });

  it("returns a redirect without following it", async () => {
    const result = response(await fetchWithCertificate(request("/redirect"), systemClock));
    expect(result.status).toBe(302);
    expect(result.headers.location).toBe("/plain");
    expect(result.body).toBeUndefined();
  });

  it("reads no body for a HEAD request", async () => {
    const result = response(
      await fetchWithCertificate(request("/plain", { method: "HEAD" }), systemClock),
    );
    expect(result.status).toBe(200);
    expect(result.body).toBeUndefined();
  });

  it("keeps the connection usable after a failure, for the next poll on the same certificate", async () => {
    const shared = certificate();
    const first = await fetchWithCertificate(
      request("/chunked-oversize", { maxBytes: 4096, clientCertificate: shared }),
      systemClock,
    );
    expect(failure(first).reason).toBe("too-large");
    const second = await fetchWithCertificate(
      request("/plain", { clientCertificate: shared }),
      systemClock,
    );
    expect(response(second).body?.equals(body)).toBe(true);
  });
});
