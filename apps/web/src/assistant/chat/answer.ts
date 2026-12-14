import {
  type AssistantDataParts,
  type AssistantUIMessage,
  type DataPartName,
  parseDataPart,
  visibleText,
} from "@gerlines/assistant-contract";

export type Step = AssistantDataParts["step"] & { readonly id: string };
export type Fact = AssistantDataParts["facts"]["items"][number];
export type ChatObject = AssistantDataParts["objects"]["items"][number];
export type Sources = AssistantDataParts["sources"];
export type AnswerNotice = AssistantDataParts["notice"];
export type Statement = AssistantDataParts["statement"];
export type Followup = AssistantDataParts["followups"]["items"][number];
export type OfferedAction = AssistantDataParts["action"] & { readonly key: string };

export type AnswerBlock =
  | { readonly kind: "table"; readonly id: string; readonly data: AssistantDataParts["table"] }
  | { readonly kind: "chart"; readonly id: string; readonly data: AssistantDataParts["chart"] };

export interface AnswerView {
  /** The answer text after the last withdrawal; the offsets of `facts` count into it. */
  readonly text: string;
  readonly steps: readonly Step[];
  readonly facts: readonly Fact[];
  /** The trains, stations, lines and statistics the answer names, placed in `text` like the facts. */
  readonly objects: readonly ChatObject[];
  readonly blocks: readonly AnswerBlock[];
  readonly actions: readonly OfferedAction[];
  readonly notices: readonly AnswerNotice[];
  /** The sentences the model registry permits about the forecasts the answer used, each once, in its own words. */
  readonly statements: readonly Statement[];
  readonly sources: Sources | null;
  readonly followups: readonly Followup[];
  /** The service closed the answer; false while it streams and for a stopped or broken one. */
  readonly complete: boolean;
}

export function actionKey(messageId: string, partId: string): string {
  return `${messageId}:${partId}`;
}

function partId(part: object, index: number): string {
  const id = "id" in part ? part.id : undefined;
  return typeof id === "string" ? id : `part-${index}`;
}

/** What an assistant message shows, with every data part checked against the contract; a part it refuses is left out. */
export function answerView(message: AssistantUIMessage): AnswerView {
  const steps: Step[] = [];
  const blocks: AnswerBlock[] = [];
  const actions: OfferedAction[] = [];
  const notices: AnswerNotice[] = [];
  const statements: Statement[] = [];
  message.parts.forEach((part, index) => {
    const id = partId(part, index);
    const read = <Name extends DataPartName>(name: Name) => parseDataPart(part, name);
    const step = read("step");
    if (step) steps.push({ ...step, id });
    const table = read("table");
    if (table) blocks.push({ kind: "table", id, data: table });
    const chart = read("chart");
    if (chart) blocks.push({ kind: "chart", id, data: chart });
    const action = read("action");
    if (action) actions.push({ ...action, key: actionKey(message.id, id) });
    const notice = read("notice");
    if (notice) notices.push(notice);
    const statement = read("statement");
    if (statement) statements.push(statement);
  });
  const newest = <Name extends DataPartName>(name: Name) =>
    message.parts.reduce<AssistantDataParts[Name] | undefined>(
      (held, part) => parseDataPart(part, name) ?? held,
      undefined,
    );
  const facts = newest("facts")?.items ?? [];
  const objects = newest("objects")?.items ?? [];
  const sources = newest("sources") ?? null;
  const followups = newest("followups")?.items ?? [];
  return {
    text: visibleText(message.parts),
    steps,
    facts,
    objects,
    blocks,
    actions,
    notices,
    statements: [...new Map(statements.map((held) => [held.text, held])).values()],
    sources,
    followups,
    complete: message.metadata?.timing !== undefined,
  };
}

/** The line of work shown while an answer is made: the newest running step, else the newest one. */
export function currentStep(steps: readonly Step[]): Step | null {
  return steps.findLast((step) => step.state === "running") ?? steps.at(-1) ?? null;
}

export function questionText(message: AssistantUIMessage): string {
  return visibleText(message.parts).trim();
}

/** The whole answer as plain text for the clipboard, with the source line the service wrote. */
export function copyText(view: AnswerView): string {
  const tables = view.blocks.flatMap((block) =>
    block.kind === "table"
      ? [
          [block.data.columns.map((column) => column.label), ...block.data.rows]
            .map((row) => row.join("\t"))
            .join("\n"),
        ]
      : [],
  );
  return [
    view.text.trim(),
    ...view.notices.map((notice) => notice.text),
    ...view.statements.map((statement) => statement.text),
    ...tables,
    view.sources?.text ?? "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
