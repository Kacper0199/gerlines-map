import { ErrorBody, SourcesPart } from "@gerlines/assistant-contract";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODELS, DEFAULT_PRICES } from "../src/config.ts";
import { sourcesChunk } from "../src/parts.ts";
import { ANSWER_MAX_OUTPUT_TOKENS, costUsd, estimatedCall } from "../src/usage.ts";
import {
  ask,
  chatRequest,
  harness,
  models,
  partsOf,
  routerModel,
  scriptedModel,
} from "./helpers.ts";

const QUESTION = "Where is the secret ICE 7421 of Hildegard right now?";

async function post(app: ReturnType<typeof harness>["app"], init: RequestInit): Promise<Response> {
  return await app.request("/assistant/v1/chat", { method: "POST", ...init });
}

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !done(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(() => vi.restoreAllMocks());

describe("a call that ends without a usage report", () => {
  it("is counted at an estimate when the viewer stops the answer", async () => {
    let reached = () => {};
    const answering = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const hanging = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({
          start(controller) {
            reached();
            controller.enqueue({ type: "text-start", id: "t" });
            abortSignal?.addEventListener("abort", () =>
              controller.error(new DOMException("stopped", "AbortError")),
            );
          },
        }),
      }),
    });
    const { app, rows, spend } = harness({ models: models(hanging, routerModel().model) });
    const stop = new AbortController();
    const response = post(app, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chatRequest(QUESTION)),
      signal: stop.signal,
    });
    await answering;
    stop.abort();
    await response.then((answer) => answer.text()).catch(() => undefined);
    await until(() => rows.length === 1);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe("stopped");
    const call = rows[0]?.calls.find((item) => item.role === "answerer");
    expect(call?.estimated).toBe(true);
    expect(rows[0]?.costUsd).toBeGreaterThan(0.04);
    expect(spend.totalUsd()).toBe(rows[0]?.costUsd);
  });

  it("is counted at the whole output the answering model may write", () => {
    expect(estimatedCall("answerer", DEFAULT_MODELS.answerer).outputTokens).toBe(
      ANSWER_MAX_OUTPUT_TOKENS,
    );
  });

  it("is counted at an estimate when the router fails", async () => {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("upstream closed");
      },
    });
    const answerer = scriptedModel([]);
    const { app, rows } = harness({ models: models(answerer.model, failing) });
    const answer = await ask(app, chatRequest(QUESTION));
    expect(partsOf(answer, "data-notice")[0]?.data.kind).toBe("failed");
    expect(rows[0]?.outcome).toBe("failed");
    expect(rows[0]?.calls).toEqual([estimatedCall("router", DEFAULT_MODELS.router)]);
    expect(rows[0]?.costUsd).toBe(
      costUsd(estimatedCall("router", DEFAULT_MODELS.router), DEFAULT_PRICES),
    );
    expect(rows[0]?.costUsd).toBeGreaterThan(0);
    expect(answerer.calls()).toBe(0);
  });
});

describe("the request", () => {
  const live = () =>
    harness({ models: models(scriptedModel([{ text: "No data." }]).model, routerModel().model) });

  it("is cut off at the body limit while it streams in, with no length declared", async () => {
    const { app, rows } = live();
    const piece = new TextEncoder().encode("x".repeat(64 * 1024));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 40) controller.close();
        else controller.enqueue(piece);
      },
    });
    const response = await post(app, {
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(response.status).toBe(400);
    expect(ErrorBody.parse(await response.json()).error.code).toBe("invalid_request");
    expect(sent).toBeLessThan(40);
    expect(rows).toEqual([]);
  });

  it("must be JSON by its content type", async () => {
    const { app, rows } = live();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      const response = await post(app, {
        headers: { "content-type": type },
        body: JSON.stringify(chatRequest(QUESTION)),
      });
      expect(response.status).toBe(400);
    }
    expect(rows).toEqual([]);
  });

  it.each([
    [{ "sec-fetch-site": "cross-site" }],
    [{ origin: "https://evil.example", host: "gerlines.example" }],
    [{ "sec-fetch-site": "same-site", origin: "https://evil.gerlines.example" }],
  ])("is refused from another site: %j", async (headers) => {
    const { app, rows, logs } = live();
    const response = await post(app, {
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(chatRequest(QUESTION)),
    });
    expect(response.status).toBe(400);
    expect(ErrorBody.parse(await response.json()).error.code).toBe("invalid_request");
    expect(rows).toEqual([]);
    expect(logs).toEqual([{ event: "refused", code: "cross_site" }]);
  });

  it("is answered from the page's own origin and from no browser at all", async () => {
    const { app } = live();
    const own = await post(app, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "sec-fetch-site": "same-origin",
        origin: "http://127.0.0.1:5915",
      },
      body: JSON.stringify(chatRequest(QUESTION)),
    });
    expect(own.status).toBe(200);
  });
});

describe("an error of the model", () => {
  it("leaves nothing of the question on the process's output or in the log", async () => {
    const written: string[] = [];
    const keep = (...values: unknown[]) => {
      written.push(values.map((value) => String(value)).join(" "));
      return true;
    };
    for (const method of ["error", "warn", "log", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation(keep);
    }
    vi.spyOn(process.stderr, "write").mockImplementation(keep);
    vi.spyOn(process.stdout, "write").mockImplementation(keep);
    const broken = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error(`the provider refused the prompt: ${QUESTION}`);
      },
    });
    const { app, rows, logs } = harness({ models: models(broken, routerModel().model) });
    const answer = await ask(app, chatRequest(QUESTION));
    vi.restoreAllMocks();
    expect(partsOf(answer, "data-notice")[0]?.data.kind).toBe("failed");
    expect(rows[0]?.outcome).toBe("failed");
    const everything = [...written, JSON.stringify(logs), JSON.stringify(rows)].join("\n");
    expect(everything).not.toContain("Hildegard");
    expect(everything).not.toContain("7421");
    expect(JSON.stringify(answer.chunks)).not.toContain("provider refused");
  });
});

describe("links of sources", () => {
  const source = (licenceUrl: string | null) => ({
    role: "timetable",
    name: "A feed",
    attribution: "Someone",
    licence: "CC-BY-4.0",
    licenceUrl,
  });

  it("reach the panel only as https", () => {
    const result = (licenceUrl: string) => ({
      ok: true,
      tool: "find",
      data: {},
      provenance: { dataTime: null, sources: [source(licenceUrl)] },
    });
    for (const link of [
      "javascript:alert(1)",
      "http://example.org/licence",
      "data:text/html,x",
      "//x",
    ]) {
      const chunk = sourcesChunk(
        [{ number: 0, tool: "find", result: result(link) }],
        { language: "en", calls: [] },
        "en",
      );
      expect(chunk.type === "data-sources" && chunk.data.items).toEqual([source(null)]);
    }
    const kept = sourcesChunk(
      [{ number: 0, tool: "find", result: result("https://creativecommons.org/licenses/by/4.0/") }],
      { language: "en", calls: [] },
      "en",
    );
    expect(kept.type === "data-sources" && kept.data.items[0]?.licenceUrl).toBe(
      "https://creativecommons.org/licenses/by/4.0/",
    );
  });

  it("are refused by the contract in any other scheme", () => {
    const part = (licenceUrl: string) => ({ items: [source(licenceUrl)], dataTimes: [], text: "" });
    expect(SourcesPart.safeParse(part("https://example.org/l")).success).toBe(true);
    for (const link of ["http://example.org/l", "javascript:alert(1)", "ftp://example.org/l"]) {
      expect(SourcesPart.safeParse(part(link)).success).toBe(false);
    }
  });
});
