export const LINE_KINDS = ["hsr", "ld", "rfast", "reg", "sbahn", "other"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

const PREFIXES: readonly (readonly [RegExp, LineKind])[] = [
  [/^(ICE|TGV|ICD)\b/i, "hsr"],
  [/^(IC|EC|ECE|EN|NJ|RJX?|FLX)(?=\s?\d|\b)/i, "ld"],
  [/^(RE|IRE|MEX)(?=\s?\d|\b)/i, "rfast"],
  [/^RB(?=\s?\d|\b)/i, "reg"],
  [/^S(?=\s?\d)/i, "sbahn"],
];

function kindOf(line: string): LineKind {
  const name = line.trim();
  return PREFIXES.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
}

export interface LineGroup {
  readonly kind: LineKind;
  readonly lines: readonly string[];
}

/** The lines of a station by kind, from high speed to S-Bahn and the rest, each group in the order it came in. */
export function lineGroupsOf(lines: readonly string[]): LineGroup[] {
  const byKind = new Map<LineKind, string[]>();
  for (const line of lines) {
    const kind = kindOf(line);
    const group = byKind.get(kind);
    if (group) group.push(line);
    else byKind.set(kind, [line]);
  }
  return LINE_KINDS.flatMap((kind) => {
    const group = byKind.get(kind);
    return group ? [{ kind, lines: group }] : [];
  });
}
