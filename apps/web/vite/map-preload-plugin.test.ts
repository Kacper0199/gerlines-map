import { describe, expect, it } from "vitest";
import { CREDITS_PATH } from "../src/credits/path.ts";
import { IMPRINT_PATH, PRIVACY_PATH, SOURCES_PATH } from "../src/legal/path.ts";
import { mapPreloadFiles, preloadScript } from "./map-preload-plugin.ts";

type Chunk = {
  type: "chunk";
  fileName: string;
  isEntry: boolean;
  facadeModuleId: string | null;
  imports: string[];
};

function chunk(fileName: string, imports: string[] = [], options: Partial<Chunk> = {}): Chunk {
  return { type: "chunk", fileName, isEntry: false, facadeModuleId: null, imports, ...options };
}

const bundle = {
  "assets/index.js": chunk("assets/index.js", ["assets/react.js"], { isEntry: true }),
  "assets/react.js": chunk("assets/react.js"),
  "assets/MapView.js": chunk(
    "assets/MapView.js",
    ["assets/react.js", "assets/maplibre.js", "assets/deckgl.js"],
    { facadeModuleId: "/app/src/components/MapView.tsx" },
  ),
  "assets/maplibre.js": chunk("assets/maplibre.js"),
  "assets/deckgl.js": chunk("assets/deckgl.js", ["assets/math.js"]),
  "assets/math.js": chunk("assets/math.js"),
  "assets/StatsPanel.js": chunk("assets/StatsPanel.js", ["assets/react.js"], {
    facadeModuleId: "/app/src/stats/StatsPanel.tsx",
  }),
  "assets/index.css": { type: "asset" as const, fileName: "assets/index.css" },
};

describe("mapPreloadFiles", () => {
  it("names the map view and every chunk it needs that the entry does not load", () => {
    expect(mapPreloadFiles(bundle, "/")).toEqual([
      "/assets/MapView.js",
      "/assets/maplibre.js",
      "/assets/deckgl.js",
      "/assets/math.js",
    ]);
  });

  it("names nothing when the bundle has no map view", () => {
    const { "assets/MapView.js": _, ...rest } = bundle;
    expect(mapPreloadFiles(rest, "/")).toEqual([]);
  });
});

function run(script: string, pathname: string) {
  const links: Record<string, unknown>[] = [];
  const document = {
    createElement: () => ({}),
    head: { append: (link: Record<string, unknown>) => links.push(link) },
  };
  new Function("document", "location", script)(document, { pathname });
  return links;
}

describe("preloadScript", () => {
  const script = preloadScript(["/assets/MapView.js", "/assets/maplibre.js"]);

  it("adds low priority module preloads for the map on the map's pages", () => {
    for (const path of ["/", "/train/123", "/sources/more"]) {
      expect(run(script, path)).toEqual([
        { rel: "modulepreload", href: "/assets/MapView.js", fetchPriority: "low", crossOrigin: "" },
        {
          rel: "modulepreload",
          href: "/assets/maplibre.js",
          fetchPriority: "low",
          crossOrigin: "",
        },
      ]);
    }
  });

  it("adds none on the pages without a map, with or without a trailing slash", () => {
    for (const path of [SOURCES_PATH, `${PRIVACY_PATH}/`, IMPRINT_PATH, CREDITS_PATH]) {
      expect(run(script, path)).toEqual([]);
    }
  });
});
