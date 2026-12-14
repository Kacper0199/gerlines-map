import { ACTIONS_MAX } from "@gerlines/assistant-contract";
import {
  ALL_TOOLS,
  berlinTime,
  emittedJsonSchema,
  type JsonSchema,
  resultText,
  type ToolDefinition,
  type ToolResult,
  toolError,
} from "@gerlines/assistant-tools";
import { jsonSchema, type ToolSet, tool } from "ai";
import { stepLabel } from "./labels.ts";
import { SHOW_DESCRIPTION, ShowInput, screenAction } from "./screen.ts";
import { pastDeadline, type TurnState } from "./turn-state.ts";

function withoutAnnotations(schema: JsonSchema): JsonSchema {
  if (Array.isArray(schema)) return schema.map(withoutAnnotations) as unknown as JsonSchema;
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => !key.startsWith("x-") && key !== "$schema")
      .map(([key, value]) => [key, withoutAnnotations(value as JsonSchema)]),
  ) as JsonSchema;
}

const CALL_LIMIT_MESSAGE =
  "This question has used every tool call it may. Answer with what the results so far give, and say what is missing.";

function refusedCall(definition: ToolDefinition, state: TurnState): ToolResult<unknown> {
  return {
    ok: false,
    tool: definition.name,
    error: toolError("busy", { message: CALL_LIMIT_MESSAGE }),
    routes: [],
    fetchedAt: berlinTime(state.api.now()),
  };
}

/** A tool result as the model reads it: its call number, which references name, then the result. */
export function shownResult(number: number, result: ToolResult<unknown>): string {
  return `call ${number}\n${resultText(result)}`;
}

function takeCall(definition: ToolDefinition, state: TurnState): number | null {
  if (definition.name !== "journeys") return state.takeCall();
  if (state.journeyCalls >= state.limits.journeyCalls) return null;
  const number = state.takeCall();
  if (number !== null) state.journeyCalls += 1;
  return number;
}

/** The tool's result; a tool that throws gives an error result, with nothing of the exception. */
async function executed(
  definition: ToolDefinition,
  input: unknown,
  state: TurnState,
): Promise<ToolResult<unknown>> {
  try {
    return await definition.execute(input, {
      api: state.api,
      ledger: state.ledger,
      signal: state.signal,
      at: state.at ?? undefined,
    });
  } catch (error) {
    const code = pastDeadline(state.signal)
      ? "timeout"
      : state.signal.aborted
        ? "aborted"
        : "internal_error";
    if (code === "internal_error") {
      state.onInternalError?.(definition.name, error instanceof Error ? error.name : "unknown");
    }
    return {
      ok: false,
      tool: definition.name,
      error: toolError(code),
      routes: [],
      fetchedAt: berlinTime(state.api.now()),
    };
  }
}

function dataTool(definition: ToolDefinition, state: TurnState) {
  return tool({
    description: definition.description,
    inputSchema: jsonSchema(withoutAnnotations(emittedJsonSchema(definition.input, "input"))),
    execute: async (input: unknown) => {
      const number = takeCall(definition, state);
      if (number === null) return resultText(refusedCall(definition, state));
      const label = stepLabel(definition.name, input, state);
      const started = performance.now();
      const step = (stepState: "running" | "done" | "failed") =>
        state.emit({
          type: "data-step",
          id: `call-${number}`,
          data: {
            kind: "tool",
            state: stepState,
            label,
            tool: definition.name,
            call: number,
            ms: stepState === "running" ? null : Math.round(performance.now() - started),
          },
        });
      step("running");
      const result = await executed(definition, input, state);
      state.record({ number, tool: definition.name, result });
      if (!result.ok) state.toolErrors += 1;
      step(result.ok ? "done" : "failed");
      return shownResult(number, result);
    },
  });
}

function showTool(state: TurnState) {
  return tool({
    description: SHOW_DESCRIPTION,
    inputSchema: jsonSchema(withoutAnnotations(emittedJsonSchema(ShowInput, "input"))),
    execute: async (raw: unknown) => {
      const parsed = ShowInput.safeParse(raw);
      if (!parsed.success) return JSON.stringify({ ok: false, error: "invalid_input" });
      if (state.actions.length >= ACTIONS_MAX) {
        return JSON.stringify({ ok: false, error: "action_limit" });
      }
      const shown = screenAction(parsed.data, state);
      if (!shown.ok) return JSON.stringify(shown);
      const id = `action-${state.actions.length}`;
      state.actions.push(shown.part);
      state.emit({ type: "data-action", id, data: shown.part });
      return JSON.stringify({ ok: true, applied: shown.part.apply });
    },
  });
}

export const SHOW_TOOL = "show";

/** The tools of one question, in a fixed order so the prompt prefix stays the same for the cache. */
export function modelTools(
  state: TurnState,
  definitions: readonly ToolDefinition[] = ALL_TOOLS,
): ToolSet {
  const tools: ToolSet = {};
  for (const definition of definitions) tools[definition.name] = dataTool(definition, state);
  tools[SHOW_TOOL] = showTool(state);
  return tools;
}
