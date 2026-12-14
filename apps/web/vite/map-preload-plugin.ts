import { createHash } from "node:crypto";
import type { HtmlTagDescriptor, Plugin } from "vite";

const MAP_VIEW = /[\\/]components[\\/]MapView\.tsx$/;

interface BundleChunk {
  readonly type: "chunk";
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly facadeModuleId: string | null;
  readonly imports: readonly string[];
}

type BundleItem = BundleChunk | { readonly type: "asset"; readonly fileName: string };

function staticGraph(bundle: Readonly<Record<string, BundleItem>>, from: string): string[] {
  const seen: string[] = [];
  const visit = (fileName: string) => {
    const item = bundle[fileName];
    if (item?.type !== "chunk" || seen.includes(fileName)) return;
    seen.push(fileName);
    for (const imported of item.imports) visit(imported);
  };
  visit(from);
  return seen;
}

/** The map view and the chunks it imports that the entry does not, as addresses. */
export function mapPreloadFiles(
  bundle: Readonly<Record<string, BundleItem>>,
  base: string,
): string[] {
  const chunks = Object.values(bundle).filter((item): item is BundleChunk => item.type === "chunk");
  const mapView = chunks.find(
    (chunk) => chunk.facadeModuleId !== null && MAP_VIEW.test(chunk.facadeModuleId),
  );
  if (!mapView) return [];
  const loaded = new Set(
    chunks.filter((chunk) => chunk.isEntry).flatMap((entry) => staticGraph(bundle, entry.fileName)),
  );
  return staticGraph(bundle, mapView.fileName)
    .filter((fileName) => !loaded.has(fileName))
    .map((fileName) => `${base}${fileName}`);
}

/** The pages without a map (the legal pages and the credits), as `legal/path.ts` and `credits/path.ts` name them. */
const PAGES_WITHOUT_MAP = ["/sources", "/privacy", "/impressum", "/credits"];

/**
 * A script that adds low priority module preloads for the map stack, so it downloads while the shell does instead of
 * after the shell has run, except on the pages without a map. A file of its own, since the policy allows no inline script.
 */
export function preloadScript(files: readonly string[]): string {
  return `{const p=location.pathname.length>1?location.pathname.replace(/\\/+$/,""):location.pathname;if(!${JSON.stringify(PAGES_WITHOUT_MAP)}.includes(p))for(const f of ${JSON.stringify(files)}){const l=document.createElement("link");l.rel="modulepreload";l.href=f;l.fetchPriority="low";l.crossOrigin="";document.head.append(l)}}\n`;
}

export function mapPreload(): Plugin {
  let base = "/";
  let script: string | undefined;
  return {
    name: "gerlines-map-preload",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    generateBundle: {
      order: "pre",
      handler(_options, bundle) {
        const files = mapPreloadFiles(bundle as unknown as Record<string, BundleItem>, base);
        if (files.length === 0) return;
        const source = preloadScript(files);
        const hash = createHash("sha256").update(source).digest("base64url").slice(0, 8);
        script = `assets/map-preload-${hash}.js`;
        this.emitFile({ type: "asset", fileName: script, source });
      },
    },
    transformIndexHtml: {
      order: "post",
      handler: (): HtmlTagDescriptor[] =>
        script
          ? [
              {
                tag: "script",
                attrs: {
                  type: "module",
                  async: true,
                  fetchpriority: "high",
                  src: `${base}${script}`,
                },
                injectTo: "head-prepend",
              },
            ]
          : [],
    },
  };
}
