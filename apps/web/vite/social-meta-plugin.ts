import type { HtmlTagDescriptor, Plugin } from "vite";

const IMAGE = { path: "/social.png", width: 1200, height: 630 } as const;

/** Link previews need absolute addresses, so without the public origin there is no image tag. */
export function socialTags(origin: string | undefined): HtmlTagDescriptor[] {
  if (origin === undefined || origin === "") return [];
  const site = new URL(origin).origin;
  const meta = (property: string, content: string): HtmlTagDescriptor => ({
    tag: "meta",
    attrs: { property, content },
    injectTo: "head",
  });
  return [
    meta("og:url", `${site}/`),
    meta("og:image", `${site}${IMAGE.path}`),
    meta("og:image:width", String(IMAGE.width)),
    meta("og:image:height", String(IMAGE.height)),
    meta("og:image:alt", "GerLines: a map of Germany with every running train as a dot"),
  ];
}

export function socialMeta(origin: string | undefined): Plugin {
  return { name: "gerlines-social-meta", transformIndexHtml: () => socialTags(origin) };
}
