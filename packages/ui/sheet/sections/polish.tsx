import { useState } from "react";
import { RetryIcon, SearchIcon, StatisticsIcon } from "../../src/icons/index.ts";
import {
  Button,
  IconButton,
  InfoTip,
  Segmented,
  SkeletonRows,
  StateMessage,
} from "../../src/index.ts";
import { Grid, Section, Specimen } from "../layout.tsx";

type Mode = "category" | "delay" | "operator";
type Period = "today" | "week" | "month";

/** The polish primitives in every state, in English only: their copy comes from the screens that use them. */
export function Polish() {
  const [mode, setMode] = useState<Mode>("category");
  const [period, setPeriod] = useState<Period>("today");
  return (
    <Section id="polish" title="Polish primitives">
      <Grid>
        <Specimen
          label="Segmented, sliding thumb and control ring"
          className="flex-col items-stretch"
        >
          <Segmented
            value={mode}
            onValueChange={setMode}
            label="Train colours"
            options={[
              { value: "category", label: "Category" },
              { value: "delay", label: "Delay" },
              { value: "operator", label: "Operator" },
            ]}
          />
          <Segmented
            value={period}
            onValueChange={setPeriod}
            label="Period"
            options={[
              { value: "today", label: "Today" },
              { value: "week", label: "7 days" },
              { value: "month", label: "30 days" },
            ]}
          />
        </Specimen>
        <Specimen label="Info toggletip beside a heading" className="flex-col items-start">
          <h4 className="m-0 flex items-center gap-1 font-extrabold text-[20px] leading-[1.25]">
            Delay distribution
            <InfoTip label="About the delay distribution" title="Delay distribution">
              Each bar counts arrivals in one band of delay. Above 15 minutes the scale is stretched
              so the long tail stays readable.
            </InfoTip>
          </h4>
          <p className="m-0 flex items-center gap-1 font-semibold text-[13px]">
            2,957 trains running
            <InfoTip label="About this count">
              Every train with a known track is drawn. Trains count from 10 minutes before
              departure.
            </InfoTip>
          </p>
        </Specimen>
        <Specimen label="Raised controls with the ring">
          <Button className="control-ring">
            <RetryIcon aria-hidden="true" />
            Try again
          </Button>
          <IconButton label="Statistics" variant="secondary" className="control-ring" tooltip>
            <StatisticsIcon />
          </IconButton>
          <IconButton label="Search" variant="secondary" className="control-ring" tooltip>
            <SearchIcon />
          </IconButton>
          <Button variant="secondary" disabled className="control-ring">
            Disabled
          </Button>
        </Specimen>
        <Specimen label="Empty state" className="items-stretch">
          <StateMessage
            kind="empty"
            title="No trains match"
            description="Clear a filter to see every train."
            action={<Button className="control-ring">Clear filters</Button>}
            className="w-full"
          />
        </Specimen>
        <Specimen label="Error state" className="items-stretch">
          <StateMessage
            kind="error"
            title="Statistics did not load"
            description="The server did not answer."
            action={
              <Button className="control-ring">
                <RetryIcon aria-hidden="true" />
                Try again
              </Button>
            }
            className="w-full"
          />
        </Specimen>
        <Specimen label="Loading rows" className="items-stretch">
          <SkeletonRows rows={4} rowHeight={46} label="Loading departures" className="w-full" />
        </Specimen>
      </Grid>
    </Section>
  );
}
