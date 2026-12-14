import { z } from "zod";
import { SourceLicence } from "./train-detail.ts";

/**
 * The model registry (docs/forecasting.md section 11): every model, table or set of statements the forecast
 * programme has produced, with its window, its inputs and their licences, each gate with its result, its state and
 * the one sentence that may be said about it. A route learns whether anything of a producer may be shown from this
 * file only; an artefact on disk never decides it. A new version of a producer is one more entry.
 *
 * States: `may_be_shown`, only the statements listed in `shows`, in the entry's sentence; `collecting`, nothing is
 * shown and the producer's output reads as collecting on a card or the track record until its gates and a shadow
 * pass; `not_shown`, judged and set aside, nothing is shown. Gate results: the scorer's three outcomes `passed`,
 * `failed` and `not_enough_data`, and `not_run` for a gate that has not been run yet (a live shadow, a score that was
 * not printed). For a set of statements a gate is passed when every statement in `shows` clears it.
 */

export const MODEL_STATES = ["may_be_shown", "collecting", "not_shown"] as const;
export const MODEL_KINDS = [
  "association",
  "error_table",
  "outlook",
  "base_rate",
  "transfer",
  "duration",
] as const;
export const GATE_RESULTS = ["passed", "failed", "not_enough_data", "not_run"] as const;

const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const Label = z.string().trim().min(1).max(500);
const Text = z.string().trim().min(1).max(5_000);
const Day = z.iso.date();
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const WebLink = z.url({ protocol: /^https$/ });
/** A path inside the artefact folder: lower-case segments that never start with a dot, so never `..`. */
const RelativePath = z.string().regex(/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/);
export const StatementId = z.string().regex(/^[A-Z]{2}\.[a-z_]+\.[a-z0-9_]+\.\d{1,2}$/);

export const RegistryInput = z.strictObject({
  id: Slug,
  name: Label,
  licence: SourceLicence,
  /**
   * The line that stands beside anything built from this input, word for word as docs/data-sources.md gives it for
   * this use; null while the document gives none.
   */
  attribution: Label.nullable(),
  link: WebLink.nullable(),
});

export const ModelGate = z.strictObject({
  id: z.string().regex(/^[a-z0-9_]{1,64}$/),
  result: z.enum(GATE_RESULTS),
  rule: Text,
});

export const ModelEntry = z
  .strictObject({
    id: Slug,
    version: z.int().min(1).max(999),
    kind: z.enum(MODEL_KINDS),
    title: Label,
    state: z.enum(MODEL_STATES),
    /** The one sentence that may be said; for a set of statements its fixed form, with the bracketed slots. */
    sentence: Text,
    /** The closing label of an association in English, German and Polish; null for other kinds. */
    labels: z.strictObject({ en: Label, de: Label, pl: Label }).nullable(),
    method: z.strictObject({ document: RelativePath, section: Label }),
    window: z.strictObject({ firstDay: Day, lastDay: Day }),
    inputs: z.array(RegistryInput).min(1),
    gates: z.array(ModelGate).min(1),
    /** The statements that may be shown; empty unless the state is `may_be_shown`. */
    shows: z.array(StatementId),
    /** The file a route would serve the producer from; null when no such file was made (walk-forward folds only). */
    artefact: z
      .strictObject({
        /** Relative to the folder of served artefacts (`FORECAST_ARTEFACTS_DIR`). */
        path: RelativePath,
        format: Slug,
        formatVersion: z.int().min(1),
        /** The sha256 of the file itself: a route serves only these bytes, since the file is built deterministically. */
        sha256: Sha256,
        /** Files the artefact rests on, by their sha256; a served artefact must name the same. */
        evidence: z.array(z.strictObject({ file: RelativePath, sha256: Sha256 })).min(1),
      })
      .nullable(),
  })
  .superRefine((entry, context) => {
    if (entry.state === "may_be_shown" && entry.artefact === null) {
      context.addIssue({
        code: "custom",
        path: ["artefact"],
        message: "an entry that may be shown names the artefact it is served from",
      });
    }
    const blocked = entry.gates.filter((gate) => gate.result !== "passed");
    if (entry.state === "may_be_shown" && blocked.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["state"],
        message: `may_be_shown while ${blocked.map((gate) => gate.id).join(", ")} did not pass`,
      });
    }
    if ((entry.state === "may_be_shown") !== entry.shows.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["shows"],
        message: "only an entry that may be shown lists statements, and it lists at least one",
      });
    }
    if (new Set(entry.shows).size !== entry.shows.length) {
      context.addIssue({ code: "custom", path: ["shows"], message: "a statement listed twice" });
    }
    if (new Set(entry.gates.map((gate) => gate.id)).size !== entry.gates.length) {
      context.addIssue({ code: "custom", path: ["gates"], message: "a gate listed twice" });
    }
    if ((entry.kind === "association") !== (entry.labels !== null)) {
      context.addIssue({
        code: "custom",
        path: ["labels"],
        message: "an association carries its labels, no other kind does",
      });
    }
    if (entry.window.lastDay < entry.window.firstDay) {
      context.addIssue({
        code: "custom",
        path: ["window"],
        message: "the window ends before it begins",
      });
    }
  });

export const ModelRegistry = z
  .strictObject({
    format: z.literal("gerlines-model-registry"),
    formatVersion: z.literal(1),
    entries: z.array(ModelEntry).min(1),
  })
  .superRefine((registry, context) => {
    const keys = registry.entries.map((entry) => `${entry.id} ${entry.version}`);
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: "custom", path: ["entries"], message: "an id and version twice" });
    }
  });

export type ModelState = (typeof MODEL_STATES)[number];
export type ModelKind = (typeof MODEL_KINDS)[number];
export type GateResult = (typeof GATE_RESULTS)[number];
export type RegistryInput = z.infer<typeof RegistryInput>;
export type ModelGate = z.infer<typeof ModelGate>;
export type ModelEntry = z.infer<typeof ModelEntry>;
export type ModelRegistry = z.infer<typeof ModelRegistry>;

/** Parses a registry document; throws on anything the schema refuses. */
export function readModelRegistry(document: unknown): ModelRegistry {
  return ModelRegistry.parse(document);
}

/** The entry of one producer version in `registry`, or null. */
export function entryOf(registry: ModelRegistry, id: string, version: number): ModelEntry | null {
  return registry.entries.find((entry) => entry.id === id && entry.version === version) ?? null;
}

/** Every entry of one kind, by id and newest version first. */
export function entriesOfKind(kind: ModelKind, registry: ModelRegistry): ModelEntry[] {
  return registry.entries
    .filter((entry) => entry.kind === kind)
    .sort((a, b) => a.id.localeCompare(b.id) || b.version - a.version);
}
