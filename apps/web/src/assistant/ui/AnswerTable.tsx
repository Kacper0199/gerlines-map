import type { AssistantDataParts } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { Button, cn } from "@gerlines/ui";
import { useState } from "react";

const ROWS_FIRST = 6;

export function AnswerTable({ table }: { table: AssistantDataParts["table"] }) {
  const copy = useAssistantCopy();
  const [all, setAll] = useState(false);
  const folds = table.rows.length > ROWS_FIRST + 1;
  const rows = folds && !all ? table.rows.slice(0, ROWS_FIRST) : table.rows;
  return (
    <figure className="m-0 flex flex-col gap-1">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table scrolls sideways and needs the keyboard */}
      <div className="focus-ring overflow-x-auto rounded-md" tabIndex={0}>
        <table className="w-full border-collapse text-[14px]">
          {table.title === null ? null : (
            <caption className="type-label pb-1 text-left">{table.title}</caption>
          )}
          <thead>
            <tr className="border-hairline border-b">
              {table.columns.map((column) => (
                <th
                  key={column.label}
                  scope="col"
                  className={cn(
                    "type-caption py-2 pr-3 align-bottom font-normal text-ink-muted last:pr-0",
                    column.align === "end" ? "text-right" : "text-left",
                  )}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.join("|")} className="border-hairline border-b last:border-0">
                {row.map((cell, column) => (
                  <td
                    key={table.columns[column]?.label ?? cell}
                    className={cn(
                      "py-2 pr-3 align-top last:pr-0",
                      table.columns[column]?.align === "end" && "num text-right text-[13px]",
                    )}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {folds ? (
        <Button variant="quiet" className="-ml-3 self-start" onClick={() => setAll(!all)}>
          {all ? copy.rowsFewer : copy.rowsAll(String(table.rows.length))}
        </Button>
      ) : null}
      {table.total !== null && table.total > table.rows.length ? (
        <figcaption className="type-caption text-ink-muted">
          {copy.rowsOf(String(table.rows.length), String(table.total))}
        </figcaption>
      ) : null}
    </figure>
  );
}
