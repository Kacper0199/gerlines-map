import { DurationSection } from "./DurationSection.tsx";
import { MethodsProvider } from "./methods.tsx";
import { NetworkSection } from "./NetworkSection.tsx";
import { TransferSection } from "./TransferSection.tsx";
import { WeatherSection } from "./WeatherSection.tsx";

export default function OutlookView({ tables }: { tables: boolean }) {
  return (
    <div className="flex flex-col gap-5" data-slot="outlook-view">
      <MethodsProvider>
        <NetworkSection tables={tables} />
        <TransferSection tables={tables} />
        <WeatherSection tables={tables} />
        <DurationSection tables={tables} />
      </MethodsProvider>
    </div>
  );
}
