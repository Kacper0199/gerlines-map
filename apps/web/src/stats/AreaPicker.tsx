import { useA11yCopy } from "@gerlines/i18n/a11y";
import { useLocale } from "@gerlines/i18n/react";
import { useStatsCopy } from "@gerlines/i18n/stats";
import { searchLocaleFor } from "@gerlines/schema/constants";
import {
  STATS_LAND_CODES,
  StatsLandCode,
  StatsLineName,
  StatsTrainNumber,
} from "@gerlines/schema/stats";
import { Button, Input } from "@gerlines/ui";
import { type FormEvent, useEffect, useId, useState } from "react";
import { apiFetch } from "../api-fetch.ts";
import { type FetchLike, fetchSearch, searchQueryOf } from "../search/search-client.ts";
import { AREA_KINDS, type AreaKind, type StatsArea } from "./area.ts";
import { ChoiceMenu } from "./ChoiceMenu.tsx";
import { Field } from "./Field.tsx";
import { useStatsStore } from "./store.ts";
import { useLaender } from "./use-laender.ts";

const SEARCH_DEBOUNCE_MS = 250;
const VISIBLE_STATIONS = 6;

function isKind(value: unknown): value is AreaKind {
  return AREA_KINDS.some((kind) => kind === value);
}

function LandSelect({ code }: { code: StatsLandCode | null }) {
  const copy = useStatsCopy();
  const locale = useLocale();
  const setArea = useStatsStore((state) => state.setArea);
  const laender = useLaender();
  const names = new Map(laender.map((land) => [land.code, land.names[locale]]));
  const options = STATS_LAND_CODES.map((value) => ({
    value,
    label: names.get(value) ?? value,
  })).sort((a, b) => a.label.localeCompare(b.label, locale));
  const chosen = options.find((option) => option.value === code)?.label;
  return (
    <div className="flex flex-col gap-1">
      <span aria-hidden="true" className="type-label">
        {copy.stats.landLabel}
      </span>
      <ChoiceMenu
        slot="land-menu"
        name={copy.stats.ui.namedChoice(copy.stats.landLabel, chosen ?? copy.stats.landPlaceholder)}
        value={code}
        placeholder={copy.stats.landPlaceholder}
        choices={options}
        onChoose={(value) => {
          const parsed = StatsLandCode.safeParse(value);
          if (parsed.success) setArea({ kind: "land", code: parsed.data });
        }}
        className="w-full"
      />
    </div>
  );
}

interface StationHit {
  readonly id: string;
  readonly name: string;
}

function useStationHits(text: string, fetch: FetchLike) {
  const locale = useLocale();
  const [state, setState] = useState<
    | { readonly kind: "idle" }
    | { readonly kind: "loading" }
    | { readonly kind: "error" }
    | { readonly kind: "ok"; readonly hits: readonly StationHit[] }
  >({ kind: "idle" });
  useEffect(() => {
    const query = searchQueryOf(text);
    if (query === null) {
      setState({ kind: "idle" });
      return;
    }
    setState({ kind: "loading" });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchSearch(query, searchLocaleFor(locale), { fetch, signal: controller.signal }).then(
        (answer) =>
          setState(
            answer.kind === "ok"
              ? {
                  kind: "ok",
                  hits: answer.results.flatMap((result) =>
                    result.kind === "station" ? [{ id: result.id, name: result.name }] : [],
                  ),
                }
              : { kind: "error" },
          ),
        () => undefined,
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, locale, fetch]);
  return state;
}

const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

function StationSearch() {
  const copy = useStatsCopy();
  const { results } = useA11yCopy();
  const setArea = useStatsStore((state) => state.setArea);
  const [text, setText] = useState("");
  const listId = useId();
  const answer = useStationHits(text, browserFetch);
  const choose = (hit: StationHit) => {
    setArea({ kind: "station", id: hit.id, name: hit.name });
    setText("");
  };
  return (
    <div className="flex flex-col gap-2">
      <Field label={copy.stats.station.label}>
        {(id) => (
          <Input
            id={id}
            type="search"
            value={text}
            placeholder={copy.stats.station.placeholder}
            aria-controls={listId}
            autoComplete="off"
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      <div role="status" aria-live="polite">
        {answer.kind === "loading" ? (
          <p className="type-caption text-ink-muted">{copy.search.loading}</p>
        ) : null}
        {answer.kind === "error" ? (
          <p className="type-caption text-ink">{copy.search.error}</p>
        ) : null}
        {answer.kind === "ok" && answer.hits.length === 0 ? (
          <p className="type-caption text-ink-muted">{copy.stats.station.none}</p>
        ) : null}
        {answer.kind === "ok" && answer.hits.length > 0 ? (
          <span className="sr-only">{results(Math.min(answer.hits.length, VISIBLE_STATIONS))}</span>
        ) : null}
      </div>
      <div id={listId}>
        {answer.kind === "ok" && answer.hits.length > 0 ? (
          <ul className="flex flex-col">
            {answer.hits.slice(0, VISIBLE_STATIONS).map((hit) => (
              <li key={hit.id}>
                <button
                  type="button"
                  className="focus-ring type-body min-h-target w-full rounded-md px-2 text-left hover:bg-raised max-[640px]:min-h-11"
                  onClick={() => choose(hit)}
                >
                  {hit.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function TextTarget({ kind, value }: { kind: "line" | "train"; value: string }) {
  const copy = useStatsCopy();
  const setArea = useStatsStore((state) => state.setArea);
  const [text, setText] = useState(value);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setText(value), [value]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (kind === "train") {
      const parsed = StatsTrainNumber.safeParse(text);
      setInvalid(!parsed.success);
      if (parsed.success) setArea({ kind: "train", number: parsed.data });
      return;
    }
    const parsed = StatsLineName.safeParse(text);
    setInvalid(!parsed.success);
    if (parsed.success) setArea({ kind: "line", name: parsed.data });
  };
  const label = kind === "train" ? copy.stats.trainLabel : copy.stats.lineLabel;
  return (
    <form className="flex flex-col gap-1" onSubmit={submit}>
      <Field label={label}>
        {(id) => (
          <span className="flex gap-2">
            <Input
              id={id}
              value={text}
              aria-invalid={invalid}
              autoComplete="off"
              onChange={(event) => setText(event.target.value)}
            />
            <Button type="submit" variant="secondary">
              {copy.stats.show}
            </Button>
          </span>
        )}
      </Field>
      {invalid ? (
        <p role="alert" className="type-caption text-ink">
          {kind === "train" ? copy.stats.trainInvalid : copy.stats.lineInvalid}
        </p>
      ) : (
        <p className="type-caption text-ink-muted">
          {kind === "train" ? copy.stats.trainHint : copy.stats.lineHint}
        </p>
      )}
    </form>
  );
}

function AreaFields({ kind, area }: { kind: AreaKind; area: StatsArea | null }) {
  switch (kind) {
    case "land":
      return <LandSelect code={area?.kind === "land" ? area.code : null} />;
    case "station":
      return <StationSearch />;
    case "train":
      return <TextTarget kind="train" value={area?.kind === "train" ? area.number : ""} />;
    case "line":
      return <TextTarget kind="line" value={area?.kind === "line" ? area.name : ""} />;
    case "network":
      return null;
  }
}

/** The area as a menu: Germany, a state, a station, a line or a train. */
export function AreaMenu({ className }: { className?: string }) {
  const copy = useStatsCopy();
  const kind = useStatsStore((state) => state.kind);
  const setKind = useStatsStore((state) => state.setKind);
  return (
    <ChoiceMenu
      slot="area-menu"
      name={copy.stats.ui.areaChoice(copy.stats.area[kind])}
      value={kind}
      choices={AREA_KINDS.map((entry) => ({ value: entry, label: copy.stats.area[entry] }))}
      onChoose={(value) => {
        if (isKind(value)) setKind(value);
      }}
      {...(className === undefined ? {} : { className })}
    />
  );
}

/** The field the chosen kind of area needs: the state, a station search, or the line or train name. */
export function AreaField() {
  const kind = useStatsStore((state) => state.kind);
  const area = useStatsStore((state) => state.area);
  if (kind === "network") return null;
  return (
    <div className="flex flex-col gap-2 text-base" data-slot="area-field">
      <AreaFields key={kind} kind={kind} area={area} />
    </div>
  );
}
