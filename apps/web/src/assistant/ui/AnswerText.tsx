import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { Popover, PopoverContent, PopoverTitle } from "@gerlines/ui";
import type { PhrasingContent, RootContent, TableCell } from "mdast";
import { createContext, Fragment, type ReactNode, use, useState } from "react";
import type { ChatObject, Fact, Step } from "../chat/answer.ts";
import { closeOpenMarks, parseMarkdown } from "../markdown/parse.ts";
import { markPieces } from "../markdown/pieces.ts";
import { ObjectChip } from "./ObjectChip.tsx";

interface FactHost {
  readonly facts: readonly Fact[];
  readonly objects: readonly ChatObject[];
  /** Names the chips of this answer apart from those of the others. */
  readonly chips: string;
  readonly open: Fact | null;
  readonly show: (fact: Fact, anchor: HTMLElement) => void;
}

const FactContext = createContext<FactHost>({
  facts: [],
  objects: [],
  chips: "",
  open: null,
  show: () => undefined,
});

function FactChip({ fact }: { fact: Fact }) {
  const { open, show } = use(FactContext);
  return (
    <button
      type="button"
      data-slot="fact"
      aria-haspopup="dialog"
      aria-expanded={open === fact}
      onClick={(event) => show(fact, event.currentTarget)}
      className="focus-ring cursor-pointer rounded-[4px] text-left tabular-nums underline decoration-1 decoration-hairline-strong decoration-dotted underline-offset-[3px] transition-colors hover:bg-raised aria-expanded:bg-raised"
    >
      {fact.text}
    </button>
  );
}

function TextNode({ node }: { node: Extract<PhrasingContent, { type: "text" }> }) {
  const { facts, objects, chips } = use(FactContext);
  const start = node.position?.start.offset ?? 0;
  const end = node.position?.end.offset ?? 0;
  return markPieces(node.value, start, end, facts, objects).map((piece) => {
    if (piece.object) {
      return (
        <ObjectChip
          key={piece.start}
          object={piece.object}
          chip={`${chips}:${piece.start}`}
          text={piece.text}
        />
      );
    }
    return piece.fact ? (
      <FactChip key={piece.start} fact={piece.fact} />
    ) : (
      <Fragment key={piece.start}>{piece.text}</Fragment>
    );
  });
}

/** Links and images of a model's text are shown as their words only: sources come from the service, not the text. */
function Inline({ node }: { node: PhrasingContent }): ReactNode {
  switch (node.type) {
    case "text":
      return <TextNode node={node} />;
    case "strong":
      return <strong className="font-bold">{inline(node.children)}</strong>;
    case "emphasis":
      return <em>{inline(node.children)}</em>;
    case "inlineCode":
      return <code className="num rounded-[4px] bg-raised px-1 text-[0.92em]">{node.value}</code>;
    case "break":
      return <br />;
    case "image":
      return node.alt ?? null;
    case "html":
      return node.value;
    default:
      return "children" in node ? inline(node.children) : null;
  }
}

function inline(nodes: readonly PhrasingContent[]): ReactNode {
  return nodes.map((node, index) => (
    <Inline key={node.position?.start.offset ?? index} node={node} />
  ));
}

function Cell({ cell, head }: { cell: TableCell; head: boolean }) {
  return head ? (
    <th scope="col" className="py-2 pr-3 text-left font-semibold text-[13px] text-ink-muted">
      {inline(cell.children)}
    </th>
  ) : (
    <td className="py-2 pr-3 align-top tabular-nums">{inline(cell.children)}</td>
  );
}

function Block({ node }: { node: RootContent }): ReactNode {
  switch (node.type) {
    case "paragraph":
      return <p className="m-0 text-pretty">{inline(node.children)}</p>;
    case "heading":
      return <h4 className="m-0 pt-1 font-bold text-[15px]">{inline(node.children)}</h4>;
    case "list": {
      const items = node.children.map((item, index) => (
        <li key={item.position?.start.offset ?? index} className="pl-1 [&>*+*]:mt-1.5">
          {blocks(item.children)}
        </li>
      ));
      const look = "m-0 flex flex-col gap-1.5 pl-5 marker:text-ink-muted";
      return node.ordered ? (
        <ol start={node.start ?? 1} className={`${look} list-decimal`}>
          {items}
        </ol>
      ) : (
        <ul className={`${look} list-disc`}>{items}</ul>
      );
    }
    case "blockquote":
      return (
        <blockquote className="m-0 flex flex-col gap-2 border-hairline border-l-2 pl-3 text-ink-muted">
          {blocks(node.children)}
        </blockquote>
      );
    case "code":
      return (
        <pre className="num m-0 overflow-x-auto rounded-lg bg-raised p-3 text-[13px]">
          {node.value}
        </pre>
      );
    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[14px]">
            <tbody>
              {node.children.map((row, index) => (
                <tr
                  key={row.position?.start.offset ?? index}
                  className="border-hairline border-b last:border-0"
                >
                  {row.children.map((cell, column) => (
                    <Cell
                      key={cell.position?.start.offset ?? column}
                      cell={cell}
                      head={index === 0}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "thematicBreak":
      return <hr className="m-0 border-hairline border-t" />;
    case "html":
      return <p className="m-0">{node.value}</p>;
    default:
      return null;
  }
}

function blocks(nodes: readonly RootContent[]): ReactNode {
  return nodes.map((node, index) => (
    <Block key={node.position?.start.offset ?? index} node={node} />
  ));
}

function FactSource({ fact, steps }: { fact: Fact; steps: readonly Step[] }) {
  const copy = useAssistantCopy();
  const step = steps.find((item) => item.call === fact.call);
  return (
    <>
      <PopoverTitle className="type-label m-0 text-ink-muted">{copy.value}</PopoverTitle>
      <p className="m-0 font-bold text-[17px] tabular-nums">{fact.text}</p>
      {fact.status === "missing" ? <p className="type-caption m-0">{copy.valueMissing}</p> : null}
      <dl className="type-caption m-0 flex flex-col gap-2">
        {step ? (
          <div>
            <dt className="text-ink-muted">{copy.valueStep}</dt>
            <dd className="m-0 text-[13px]">{step.label}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-ink-muted">{copy.valueField}</dt>
          <dd className="num m-0 break-all text-[12px]">{fact.path}</dd>
        </div>
      </dl>
    </>
  );
}

/** The text of an answer as Markdown, with every value code copied from a tool result marked and its origin one press away. */
export function AnswerText({
  text,
  facts,
  objects = [],
  chips = "",
  steps,
  writing = false,
}: {
  text: string;
  facts: readonly Fact[];
  objects?: readonly ChatObject[];
  chips?: string;
  steps: readonly Step[];
  /** True while words still arrive: a caret stands after the last one. */
  writing?: boolean;
}) {
  const [shown, setShown] = useState<{ fact: Fact; anchor: HTMLElement } | null>(null);
  const [open, setOpen] = useState(false);
  const host: FactHost = {
    facts,
    objects,
    chips,
    open: open ? (shown?.fact ?? null) : null,
    show: (fact, anchor) => {
      setShown({ fact, anchor });
      setOpen(true);
    },
  };
  return (
    <FactContext value={host}>
      <div
        data-slot="answer-text"
        data-writing={writing || undefined}
        className="flex flex-col gap-3 break-words text-[15px] leading-[1.55] data-writing:[&>:last-child]:after:ml-0.5 data-writing:[&>:last-child]:after:inline-block data-writing:[&>:last-child]:after:h-[1em] data-writing:[&>:last-child]:after:w-0.5 data-writing:[&>:last-child]:after:translate-y-[2px] data-writing:[&>:last-child]:after:bg-ink-muted data-writing:[&>:last-child]:after:content-[''] motion-safe:data-writing:[&>:last-child]:after:animate-pulse"
      >
        {blocks(parseMarkdown(closeOpenMarks(text)).children)}
      </div>
      {shown ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverContent
            anchor={shown.anchor}
            align="start"
            finalFocus={{ current: shown.anchor }}
          >
            <FactSource fact={shown.fact} steps={steps} />
          </PopoverContent>
        </Popover>
      ) : null}
    </FactContext>
  );
}
