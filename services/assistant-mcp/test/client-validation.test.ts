import { readFileSync } from "node:fs";
import { IdLedger, TOOLS, type ToolResult } from "@gerlines/assistant-tools";
import {
  Ajv,
  AjvJsonSchemaValidator,
  addFormats,
} from "@modelcontextprotocol/client/validators/ajv";
import { describe, expect, it } from "vitest";
import { CONVERSATIONS } from "../../../packages/assistant-tools/test/cases.ts";
import {
  BASE_URL,
  fixtureOf,
  replayFetch,
} from "../../../packages/assistant-tools/test/conversation.ts";
import { memorySession, resultOf } from "./sessions.ts";

type JsonSchema = Record<string, unknown>;

/** The JSON Schemas the tool package emits, as committed next to its code. */
const EMITTED = new URL("../../../packages/assistant-tools/schemas/", import.meta.url);

function emitted(file: string): JsonSchema {
  return JSON.parse(readFileSync(new URL(file, EMITTED), "utf8")) as JsonSchema;
}

async function sessionFor(id: string, listFirst: boolean) {
  const fixture = fixtureOf(id);
  const fetch = replayFetch(fixture.exchanges, Date.parse(fixture.recorded.apiClock));
  const ledger = new IdLedger();
  for (const entry of fixture.seed) {
    ledger.register({ kind: entry.kind, id: entry.id, label: entry.label } as never);
  }
  const opened = await memorySession({ baseUrl: BASE_URL, fetch, now: fetch.clock, ledger });
  if (listFirst) await opened.client.listTools();
  return opened;
}

interface Step {
  readonly conversation: string;
  readonly tool: string;
  readonly result: ToolResult<unknown>;
}

async function recordedSteps(): Promise<Step[]> {
  const steps: Step[] = [];
  for (const conversation of CONVERSATIONS) {
    const opened = await sessionFor(conversation.id, false);
    try {
      for (const step of conversation.steps) {
        const output = await opened.client.callTool({ name: step.tool, arguments: step.input });
        steps.push({ conversation: conversation.id, tool: step.tool, result: resultOf(output) });
      }
    } finally {
      await opened.close();
    }
  }
  return steps;
}

describe("recorded results against the tool package's emitted JSON Schemas, in a standard validator", () => {
  it("pass Ajv as the MCP SDK's client runs it (floating-point multipleOf), errors included", async () => {
    const validator = new AjvJsonSchemaValidator();
    const steps = await recordedSteps();
    expect(steps.length).toBeGreaterThan(50);
    for (const step of steps) {
      const schema = emitted(step.result.ok ? `${step.tool}.output.json` : "error.output.json");
      const checked = validator.getValidator(schema)(step.result);
      expect(checked.valid, `${step.conversation} ${step.tool}: ${checked.errorMessage}`).toBe(
        true,
      );
    }
  });

  it("pass the v1 TypeScript client's reading: Ajv's draft-07 class with its options and formats", async () => {
    const ajv = new Ajv({
      strict: false,
      validateFormats: true,
      validateSchema: false,
      allErrors: true,
    });
    addFormats(ajv);
    const steps = await recordedSteps();
    for (const step of steps) {
      const validate = ajv.compile(
        emitted(step.result.ok ? `${step.tool}.output.json` : "error.output.json"),
      );
      expect(
        validate(step.result),
        `${step.conversation} ${step.tool}: ${ajv.errorsText(validate.errors)}`,
      ).toBe(true);
    }
  });

  it("are listed exactly as the tool package emits them, so the package's guard covers what clients get", async () => {
    const opened = await sessionFor("data-status", true);
    try {
      const { tools } = await opened.client.listTools();
      for (const tool of TOOLS) {
        const listed = tools.find((candidate) => candidate.name === tool.name);
        expect(listed?.outputSchema).toStrictEqual(emitted(`${tool.name}.output.json`));
        expect(listed?.inputSchema).toStrictEqual(emitted(`${tool.name}.input.json`));
      }
    } finally {
      await opened.close();
    }
  });

  it("are taken by the SDK's own client after tools/list, every call of every recording", async () => {
    for (const conversation of CONVERSATIONS) {
      const opened = await sessionFor(conversation.id, true);
      try {
        for (const step of conversation.steps) {
          const output = await opened.client.callTool({ name: step.tool, arguments: step.input });
          expect(output.isError === true, `${conversation.id} ${step.tool}`).toBe(
            step.error !== undefined,
          );
        }
      } finally {
        await opened.close();
      }
    }
  });
});
