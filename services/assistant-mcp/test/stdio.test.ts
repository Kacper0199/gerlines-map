import { readFileSync } from "node:fs";
import { TOOLS } from "@gerlines/assistant-tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONVERSATIONS } from "../../../packages/assistant-tools/test/cases.ts";
import { fixtureOf, replay } from "../../../packages/assistant-tools/test/conversation.ts";
import { INSTRUCTIONS, READ_ONLY } from "../src/server.ts";
import {
  BERLIN_ISO,
  call,
  fetchTimeOf,
  STACK_TRACE,
  stdioSession,
  withoutFetchTimes,
} from "./sessions.ts";
import { type StubApi, startStubApi } from "./stub-api.ts";

const SNAPSHOTS = new URL("../../../packages/assistant-tools/schemas/", import.meta.url);

function snapshot(file: string): unknown {
  return JSON.parse(readFileSync(new URL(file, SNAPSHOTS), "utf8"));
}

/** Conversations an MCP client can hold itself: none starts from a train the viewer has open. */
const OWN_CONVERSATIONS = CONVERSATIONS.filter((c) => fixtureOf(c.id).seed.length === 0);

let stub: StubApi;

beforeAll(async () => {
  stub = await startStubApi();
});

afterAll(async () => {
  await stub.close();
});

function expectCleanStderr(lines: readonly string[]): void {
  for (const line of lines.filter((candidate) => candidate.trim() !== "")) {
    expect(() => JSON.parse(line), line).not.toThrow();
    expect(line).not.toMatch(STACK_TRACE);
  }
}

describe("the server on stdio", () => {
  it("lists the package's eight tools with the package's names, descriptions and schemas", async () => {
    const session = await stdioSession({ GERLINES_API_URL: stub.url });
    try {
      const { tools } = await session.client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name));
      const described = snapshot("tools.json") as { name: string; description: string }[];
      expect(tools.map(({ name, description }) => ({ name, description }))).toStrictEqual(
        described,
      );
      for (const tool of tools) {
        expect(tool.inputSchema, tool.name).toStrictEqual(snapshot(`${tool.name}.input.json`));
        expect(tool.outputSchema, tool.name).toStrictEqual(snapshot(`${tool.name}.output.json`));
        expect(tool.annotations, tool.name).toStrictEqual(READ_ONLY);
        expect(tool.annotations?.readOnlyHint && tool.annotations.openWorldHint, tool.name).toBe(
          true,
        );
      }
      expect(session.client.getInstructions()).toBe(INSTRUCTIONS);
      expect(session.client.getServerVersion()?.name).toBe("gerlines");
      expect(session.client.getServerCapabilities()?.tools).toStrictEqual({ listChanged: false });
      expect(session.client.getServerCapabilities()?.resources).toBeUndefined();
      expect(session.client.getServerCapabilities()?.prompts).toBeUndefined();
    } finally {
      await session.close();
    }
    expectCleanStderr(session.stderr);
  });
});

describe.each(OWN_CONVERSATIONS)("$id over stdio", (conversation) => {
  it("answers every step as the tool package does on the same recorded answers", async () => {
    const expected = await replay(conversation);
    stub.load(fixtureOf(conversation.id).exchanges);
    const session = await stdioSession({ GERLINES_API_URL: stub.url });
    try {
      for (const [index, step] of conversation.steps.entries()) {
        const result = await call(session.client, step.tool, step.input);
        const want = expected.results[index];
        if (!want) throw new Error(`no expected result for step ${index}`);
        expect(withoutFetchTimes(result)).toStrictEqual(withoutFetchTimes(want));
        expect(fetchTimeOf(result)).toMatch(BERLIN_ISO);
      }
      expect(stub.misses).toEqual([]);
      expect(stub.asked).toEqual(expected.asked);
    } finally {
      await session.close();
    }
    expectCleanStderr(session.stderr);
  });
});
