import { describe, expect, it, vi } from "vitest";
import { ASSISTANT_DEFAULT_TARGET, assistantProbe, assistantTarget } from "./assistant-proxy.ts";

describe("the assistant proxy of the dev server", () => {
  it("goes to the local world's service unless the variable names another", () => {
    expect(assistantTarget(undefined)).toBe(ASSISTANT_DEFAULT_TARGET);
    expect(assistantTarget("  ")).toBe(ASSISTANT_DEFAULT_TARGET);
    expect(assistantTarget("http://127.0.0.1:9000")).toBe("http://127.0.0.1:9000");
  });

  it("warns once when the service does not answer, and not when it does", async () => {
    const warn = vi.fn();
    const down = assistantProbe("http://x", () => Promise.reject(new Error("refused")), warn);
    (down.configureServer as (server: unknown) => void)({});
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(warn.mock.calls[0]?.[0]).toContain("http://x");
    const quiet = vi.fn();
    const up = assistantProbe("http://x", async () => new Response("{}"), quiet);
    (up.configureServer as (server: unknown) => void)({});
    await new Promise((resolve) => setImmediate(resolve));
    expect(quiet).not.toHaveBeenCalled();
  });
});
