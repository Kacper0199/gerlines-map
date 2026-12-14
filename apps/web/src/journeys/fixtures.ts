import { JourneyReliabilityResponse, JourneysResponse } from "@gerlines/schema/journeys";
import berlinMuenchen from "./fixtures/journeys-berlin-muenchen.json";
import bremenHamburg from "./fixtures/journeys-bremen-hamburg.json";
import bremenHamburgLater from "./fixtures/journeys-bremen-hamburg-later.json";
import regional from "./fixtures/journeys-regional.json";
import viaErfurt from "./fixtures/journeys-via-erfurt.json";
import reliabilityBremenHamburg from "./fixtures/reliability-bremen-hamburg.json";

/** Answers of the journeys API recorded over the MOTIS router (DELFI 2026-10-19) and gerlines_test27. */
export const FIXTURES = {
  bremenHamburg: JourneysResponse.parse(bremenHamburg),
  bremenHamburgLater: JourneysResponse.parse(bremenHamburgLater),
  berlinMuenchen: JourneysResponse.parse(berlinMuenchen),
  /** Berlin to München over recorded MOTIS plans (DELFI 2026-11-02, Tuesday 2026-11-17), without route lines. */
  viaErfurt: JourneysResponse.parse(viaErfurt),
  regional: JourneysResponse.parse(regional),
  reliabilityBremenHamburg: JourneyReliabilityResponse.parse(reliabilityBremenHamburg),
};
