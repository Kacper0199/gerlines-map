import { describe, expect, it } from "vitest";
import {
  ConfigError,
  DEFAULT_API_URL,
  DEFAULT_CALL_TIMEOUT_MS,
  DEFAULT_MAX_CALLS_IN_FLIGHT,
  readConfig,
} from "../src/config.ts";
import { withPassword } from "./sessions.ts";

describe("readConfig", () => {
  it("needs nothing: the local API on stdio, no User-Agent, the log on", () => {
    expect(readConfig({})).toStrictEqual({
      apiUrl: DEFAULT_API_URL,
      transport: "stdio",
      userAgent: undefined,
      callTimeoutMs: DEFAULT_CALL_TIMEOUT_MS,
      maxCallsInFlight: DEFAULT_MAX_CALLS_IN_FLIGHT,
      log: true,
    });
  });

  it("reads every variable", () => {
    expect(
      readConfig({
        GERLINES_API_URL: " https://api.example.org/ ",
        GERLINES_MCP_TRANSPORT: "STDIO",
        APP_NAME: "gerlines",
        APP_CONTACT: "https://example.org/contact",
        GERLINES_MCP_CALL_TIMEOUT_MS: "45000",
        GERLINES_MCP_MAX_CALLS: "2",
        GERLINES_MCP_LOG: "off",
      }),
    ).toStrictEqual({
      apiUrl: "https://api.example.org",
      transport: "stdio",
      userAgent: "gerlines/0.1.0 (+https://example.org/contact)",
      callTimeoutMs: 45_000,
      maxCallsInFlight: 2,
      log: false,
    });
  });

  it.each([
    [{ GERLINES_API_URL: "not a url" }, /not a URL/],
    [{ GERLINES_API_URL: "file:///etc/passwd" }, /http or https/],
    [{ GERLINES_API_URL: withPassword("b") }, /user name or password/],
    [{ GERLINES_API_URL: "http://127.0.0.1:8787/api/v1" }, /origin only/],
    [{ GERLINES_API_URL: "http://127.0.0.1:8787/?x=1" }, /origin only/],
    [{ GERLINES_MCP_TRANSPORT: "http" }, /GERLINES_MCP_TRANSPORT/],
    [{ GERLINES_MCP_TRANSPORT: "sse" }, /GERLINES_MCP_TRANSPORT/],
    [{ APP_CONTACT: "https://example.org" }, /together/],
    [{ APP_NAME: "ger lines", APP_CONTACT: "https://example.org" }, /User-Agent/],
    [{ GERLINES_MCP_CALL_TIMEOUT_MS: "999" }, /between/],
    [{ GERLINES_MCP_CALL_TIMEOUT_MS: "1e4" }, /whole number/],
    [{ GERLINES_MCP_MAX_CALLS: "17" }, /between/],
    [{ GERLINES_MCP_LOG: "verbose" }, /on or off/],
  ])("refuses %j", (env, message) => {
    expect(() => readConfig(env)).toThrow(ConfigError);
    expect(() => readConfig(env)).toThrow(message);
  });

  it("never repeats a password in its message", () => {
    expect(() => readConfig({ GERLINES_API_URL: withPassword("hunter2") })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("hunter2") }),
    );
  });
});
