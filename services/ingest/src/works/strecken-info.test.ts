import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { systemClock } from "../clock.ts";
import type { FetchRequest } from "../fetch/http-fetch.ts";
import { exchangeStreckenInfo, HANDSHAKE_MAX_BYTES, revisionOf } from "./strecken-info.ts";

const CALLER = "Example/0.1.0 (+https://example.org)";
let server: Server | null = null;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

function textFrame(text: string): Buffer {
  const body = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, body.length]), body]);
}

function declaredFrame(length: number): Buffer {
  const head = Buffer.alloc(10);
  head[0] = 0x81;
  head[1] = 127;
  head.writeBigUInt64BE(BigInt(length), 2);
  return head;
}

interface Seen {
  upgradeCaller?: string;
  posts: { url?: string; caller?: string; body: string }[];
}

async function fakeSite(
  upgrade: "answer" | "refuse" | "silent" | "huge" | "endless",
): Promise<[string, Seen]> {
  const seen: Seen = { posts: [] };
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.posts.push({
        ...(request.url ? { url: request.url } : {}),
        ...(request.headers["user-agent"] ? { caller: request.headers["user-agent"] } : {}),
        body: Buffer.concat(chunks).toString(),
      });
      response.setHeader("content-type", "application/json");
      response.end("[]");
    });
  });
  server.on("upgrade", (request, socket) => {
    socket.on("error", () => undefined);
    seen.upgradeCaller = request.headers["user-agent"] ?? "";
    if (upgrade === "refuse") {
      socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
      return;
    }
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`,
    );
    if (upgrade === "silent") return;
    if (upgrade === "huge") {
      socket.write(Buffer.concat([declaredFrame(HANDSHAKE_MAX_BYTES + 1), Buffer.alloc(1_000)]));
      return;
    }
    if (upgrade === "endless") {
      const frame = Buffer.concat([declaredFrame(400_000), Buffer.alloc(400_000, "x")]);
      for (let count = 0; count < 3; count += 1) socket.write(frame);
      return;
    }
    socket.once("data", () => {
      socket.write(textFrame("PING"));
      socket.write(textFrame('{"revision":77,"type":"HANDSHAKE"}'));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return [`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen];
}

function request(origin: string, headersTimeoutMs = 2_000): FetchRequest {
  return {
    url: `${origin}/api/stoerungen`,
    method: "GET",
    headers: { accept: "application/json", "user-agent": CALLER },
    redirect: "manual",
    maxBytes: 1_000,
    headersTimeoutMs,
    totalTimeoutMs: 3_000,
    sink: { kind: "memory" },
  };
}

describe("exchangeStreckenInfo", () => {
  it("asks the revision, then posts the map's filter, both as the project's User-Agent", async () => {
    const [origin, seen] = await fakeSite("answer");
    const result = await exchangeStreckenInfo(request(origin), systemClock);
    expect(result).toMatchObject({ kind: "response", status: 200, bytes: 2 });
    expect(seen.upgradeCaller).toBe(CALLER);
    expect(seen.posts).toHaveLength(1);
    expect(seen.posts[0]).toMatchObject({ url: "/api/stoerungen", caller: CALLER });
    expect(JSON.parse(seen.posts[0]?.body ?? "")).toMatchObject({
      revision: 77,
      filter: { stoerungenAktiv: true, zeitraum: { type: "ROLLIEREND", stunden: 2 } },
    });
  });

  it("sends no POST after a refused or silent handshake", async () => {
    const [refusing, refused] = await fakeSite("refuse");
    expect(await exchangeStreckenInfo(request(refusing), systemClock)).toMatchObject({
      kind: "failure",
      reason: "network",
    });
    expect(refused.posts).toEqual([]);
    server?.close();
    const [quiet, silent] = await fakeSite("silent");
    expect(await exchangeStreckenInfo(request(quiet, 50), systemClock)).toMatchObject({
      kind: "failure",
    });
    expect(silent.posts).toEqual([]);
  });
});

describe("the size of the handshake", () => {
  it("ends at the length a frame declares, and at the sum of many frames, before the deadline", async () => {
    for (const kind of ["huge", "endless"] as const) {
      const [origin, seen] = await fakeSite(kind);
      const result = await exchangeStreckenInfo(request(origin), systemClock);
      expect(result, kind).toMatchObject({
        kind: "failure",
        message: "strecken.info handshake: the handshake is too large",
      });
      expect(seen.posts).toEqual([]);
      server?.close();
    }
  });
});

describe("revisionOf", () => {
  it("reads a positive whole revision only", () => {
    expect(revisionOf('{"revision":5}')).toBe(5);
    for (const message of ["PING", '{"revision":"5"}', '{"revision":0}', "{", "{}"]) {
      expect(revisionOf(message), message).toBeNull();
    }
  });
});
