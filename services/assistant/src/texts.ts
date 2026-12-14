import type { Locale } from "@gerlines/assistant-contract";

type NoticeKind =
  | "out_of_scope"
  | "personal_data"
  | "not_understood"
  | "recorded_only"
  | "raw_facts"
  | "stopped"
  | "failed";

interface Texts {
  readonly notice: Readonly<Record<NoticeKind, string>>;
  readonly recordedNote: string;
  readonly route: string;
  readonly write: string;
  readonly retry: string;
  readonly sources: string;
  readonly asOf: (time: string) => string;
  readonly field: string;
  readonly value: string;
  readonly tool: {
    readonly find: (query: string) => string;
    readonly station: (name: string) => string;
    readonly trainStatus: (name: string) => string;
    readonly statsNetwork: string;
    readonly statsOf: (name: string) => string;
    readonly segments: (name: string) => string;
    readonly journeys: (from: string, to: string) => string;
    readonly reliability: string;
    readonly dataStatus: string;
    readonly board: (name: string) => string;
    readonly running: string;
    readonly lines: (query: string | null) => string;
    readonly warnings: (name: string) => string;
    readonly outlook: string;
    readonly durations: string;
    readonly other: string;
  };
  readonly action: {
    readonly showOnMap: (name: string) => string;
    readonly open: (name: string) => string;
    readonly layer: (layer: string, visible: boolean) => string;
    readonly time: (time: string | null) => string;
    readonly colour: (mode: string) => string;
    readonly journey: (from: string, to: string) => string;
  };
}

/**
 * Every sentence the service says itself, in the three languages of the site. They follow the copy
 * rules of the interface: concrete, without quotation marks, slashes, semicolons or double dashes.
 */
export const TEXTS: Readonly<Record<Locale, Texts>> = {
  en: {
    notice: {
      out_of_scope:
        "I answer questions about trains in Germany from GerLines data: where a train is, delays, stations, connections and statistics. This question is outside that.",
      personal_data:
        "I cannot help with questions about a person. I answer questions about trains, stations and connections in Germany.",
      not_understood:
        "I did not understand the question. Ask about a train, a station, a connection or punctuality in Germany.",
      recorded_only:
        "This demo runs without a language model. It answers the listed questions from recorded answers. Free questions work once a model key is set.",
      raw_facts:
        "I could not word a reliable answer. These are the values the data gives for your question.",
      stopped: "The answer was stopped.",
      failed: "The answer could not be finished. Please ask again.",
    },
    recordedNote:
      "Demo without a language model. Choose one of the questions below to see a recorded answer.",
    route: "Checking the question",
    write: "Writing the answer",
    retry: "Writing the answer again",
    sources: "Sources",
    asOf: (time) => `Data as of ${time}.`,
    field: "Field",
    value: "Value",
    tool: {
      find: (query) => `Looking up ${query}`,
      station: (name) => `Reading the station ${name}`,
      trainStatus: (name) => `Reading the status of ${name}`,
      statsNetwork: "Reading the statistics of the network",
      statsOf: (name) => `Reading the statistics of ${name}`,
      segments: (name) => `Reading where ${name} loses time`,
      journeys: (from, to) => `Searching connections from ${from} to ${to}`,
      reliability: "Checking how punctual these trains are",
      dataStatus: "Checking the data sources",
      board: (name) => `Reading the board of ${name}`,
      running: "Looking at the trains running now",
      lines: (query) => (query === null ? "Reading the lines" : `Looking up the line ${query}`),
      warnings: (name) => `Reading the warnings for ${name}`,
      outlook: "Reading the outlook for the next day",
      durations: "Reading how long past disruptions lasted",
      other: "Reading the data",
    },
    action: {
      showOnMap: (name) => `Show ${name} on the map`,
      open: (name) => `Open ${name}`,
      layer: (layer, visible) => `${visible ? "Show" : "Hide"} the layer ${layer}`,
      time: (time) => (time === null ? "Back to the newest time" : `Set the map to ${time}`),
      colour: (mode) => `Colour trains by ${mode}`,
      journey: (from, to) => `Open connections from ${from} to ${to}`,
    },
  },
  de: {
    notice: {
      out_of_scope:
        "Ich beantworte Fragen zu Zügen in Deutschland aus den Daten von GerLines: wo ein Zug ist, Verspätungen, Bahnhöfe, Verbindungen und Statistiken. Diese Frage gehört nicht dazu.",
      personal_data:
        "Bei Fragen zu einer Person kann ich nicht helfen. Ich beantworte Fragen zu Zügen, Bahnhöfen und Verbindungen in Deutschland.",
      not_understood:
        "Ich habe die Frage nicht verstanden. Fragen Sie nach einem Zug, einem Bahnhof, einer Verbindung oder der Pünktlichkeit in Deutschland.",
      recorded_only:
        "Diese Demo läuft ohne Sprachmodell. Sie beantwortet die aufgelisteten Fragen mit aufgezeichneten Antworten. Freie Fragen gehen, sobald ein Modellschlüssel gesetzt ist.",
      raw_facts:
        "Ich konnte keine verlässliche Antwort formulieren. Das sind die Werte, die die Daten zu Ihrer Frage liefern.",
      stopped: "Die Antwort wurde angehalten.",
      failed: "Die Antwort konnte nicht beendet werden. Bitte fragen Sie noch einmal.",
    },
    recordedNote:
      "Demo ohne Sprachmodell. Wählen Sie eine der Fragen unten, um eine aufgezeichnete Antwort zu sehen.",
    route: "Frage wird geprüft",
    write: "Antwort wird geschrieben",
    retry: "Antwort wird neu geschrieben",
    sources: "Quellen",
    asOf: (time) => `Stand ${time} Uhr.`,
    field: "Feld",
    value: "Wert",
    tool: {
      find: (query) => `Suche nach ${query}`,
      station: (name) => `Lese den Bahnhof ${name}`,
      trainStatus: (name) => `Lese den Status von ${name}`,
      statsNetwork: "Lese die Statistik des Netzes",
      statsOf: (name) => `Lese die Statistik von ${name}`,
      segments: (name) => `Lese, wo ${name} Zeit verliert`,
      journeys: (from, to) => `Suche Verbindungen von ${from} nach ${to}`,
      reliability: "Prüfe, wie pünktlich diese Züge sind",
      dataStatus: "Prüfe die Datenquellen",
      board: (name) => `Lese die Abfahrtstafel von ${name}`,
      running: "Sehe mir die fahrenden Züge an",
      lines: (query) => (query === null ? "Lese die Linien" : `Suche die Linie ${query}`),
      warnings: (name) => `Lese die Warnungen für ${name}`,
      outlook: "Lese den Ausblick auf den nächsten Tag",
      durations: "Lese, wie lange frühere Störungen dauerten",
      other: "Lese die Daten",
    },
    action: {
      showOnMap: (name) => `${name} auf der Karte zeigen`,
      open: (name) => `${name} öffnen`,
      layer: (layer, visible) => `Ebene ${layer} ${visible ? "einblenden" : "ausblenden"}`,
      time: (time) => (time === null ? "Zurück zur neuesten Zeit" : `Karte auf ${time} stellen`),
      colour: (mode) => `Züge nach ${mode} einfärben`,
      journey: (from, to) => `Verbindungen von ${from} nach ${to} öffnen`,
    },
  },
  pl: {
    notice: {
      out_of_scope:
        "Odpowiadam na pytania o pociągi w Niemczech na podstawie danych GerLines: gdzie jest pociąg, opóźnienia, stacje, połączenia i statystyki. To pytanie wykracza poza ten zakres.",
      personal_data:
        "Nie pomogę w pytaniach o konkretną osobę. Odpowiadam na pytania o pociągi, stacje i połączenia w Niemczech.",
      not_understood:
        "Nie zrozumiałem pytania. Zapytaj o pociąg, stację, połączenie albo punktualność w Niemczech.",
      recorded_only:
        "To demo działa bez modelu językowego. Odpowiada na pytania z listy nagranymi odpowiedziami. Dowolne pytania działają po ustawieniu klucza modelu.",
      raw_facts:
        "Nie udało mi się sformułować wiarygodnej odpowiedzi. Oto wartości, które dane podają dla tego pytania.",
      stopped: "Odpowiedź została zatrzymana.",
      failed: "Nie udało się dokończyć odpowiedzi. Zapytaj jeszcze raz.",
    },
    recordedNote:
      "Demo bez modelu językowego. Wybierz jedno z pytań poniżej, aby zobaczyć nagraną odpowiedź.",
    route: "Sprawdzam pytanie",
    write: "Piszę odpowiedź",
    retry: "Piszę odpowiedź od nowa",
    sources: "Źródła",
    asOf: (time) => `Stan na ${time}.`,
    field: "Pole",
    value: "Wartość",
    tool: {
      find: (query) => `Szukam ${query}`,
      station: (name) => `Czytam dane stacji ${name}`,
      trainStatus: (name) => `Sprawdzam stan pociągu ${name}`,
      statsNetwork: "Czytam statystyki sieci",
      statsOf: (name) => `Czytam statystyki dla ${name}`,
      segments: (name) => `Sprawdzam, gdzie ${name} traci czas`,
      journeys: (from, to) => `Szukam połączeń z ${from} do ${to}`,
      reliability: "Sprawdzam punktualność tych pociągów",
      dataStatus: "Sprawdzam źródła danych",
      board: (name) => `Czytam tablicę stacji ${name}`,
      running: "Sprawdzam jadące pociągi",
      lines: (query) => (query === null ? "Czytam linie" : `Szukam linii ${query}`),
      warnings: (name) => `Czytam ostrzeżenia dla ${name}`,
      outlook: "Czytam prognozę na następny dzień",
      durations: "Sprawdzam, jak długo trwały wcześniejsze zakłócenia",
      other: "Czytam dane",
    },
    action: {
      showOnMap: (name) => `Pokaż ${name} na mapie`,
      open: (name) => `Otwórz ${name}`,
      layer: (layer, visible) => `${visible ? "Pokaż" : "Ukryj"} warstwę ${layer}`,
      time: (time) => (time === null ? "Wróć do najnowszego czasu" : `Ustaw mapę na ${time}`),
      colour: (mode) => `Koloruj pociągi według ${mode}`,
      journey: (from, to) => `Otwórz połączenia z ${from} do ${to}`,
    },
  },
};

const LAYER_NAMES: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  en: {
    rail: "rail network",
    stations: "stations",
    warnings: "weather warnings",
    weather: "weather",
    works: "works",
  },
  de: {
    rail: "Schienennetz",
    stations: "Bahnhöfe",
    warnings: "Wetterwarnungen",
    weather: "Wetter",
    works: "Baustellen",
  },
  pl: {
    rail: "sieć kolejowa",
    stations: "stacje",
    warnings: "ostrzeżenia pogodowe",
    weather: "pogoda",
    works: "prace torowe",
  },
};

const COLOUR_NAMES: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  en: { category: "category", delay: "delay", operator: "operator" },
  de: { category: "Kategorie", delay: "Verspätung", operator: "Betreiber" },
  pl: { category: "kategorii", delay: "opóźnienia", operator: "przewoźnika" },
};

export function layerName(locale: Locale, layer: string): string {
  return LAYER_NAMES[locale][layer] ?? layer;
}

export function colourName(locale: Locale, mode: string): string {
  return COLOUR_NAMES[locale][mode] ?? mode;
}
