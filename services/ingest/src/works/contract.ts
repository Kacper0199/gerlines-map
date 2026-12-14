function parsed(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Why a strecken.info answer is not a list of records, or null. Both lists the recorder asks for are bare arrays. */
export function streckenAnswerProblem(body: Buffer): string | null {
  const value = parsed(body);
  if (value === undefined) return "payload is not JSON";
  if (!Array.isArray(value)) return "payload is not a list";
  return value.every((item) => item !== null && typeof item === "object" && "zeitraum" in item)
    ? null
    : "a record has no period";
}

/** Why a VRR AddInfo answer does not carry the notices in force, or null. */
export function vrrAnswerProblem(body: Buffer): string | null {
  const value = parsed(body) as { infos?: { current?: unknown } } | null | undefined;
  if (value === undefined) return "payload is not JSON";
  return Array.isArray(value?.infos?.current) ? null : "payload has no infos.current list";
}
