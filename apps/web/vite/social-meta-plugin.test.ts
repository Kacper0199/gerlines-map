import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { socialTags } from "./social-meta-plugin.ts";

const publicFile = (path: string) => new URL(`../public${path}`, import.meta.url);

describe("link preview tags", () => {
  it("are left out without a public origin", () => {
    expect(socialTags(undefined)).toEqual([]);
    expect(socialTags("")).toEqual([]);
  });

  it("carry absolute addresses and the real size of the image", () => {
    const content = Object.fromEntries(
      socialTags("https://example.org/any/path").map((tag) => [
        tag.attrs?.property,
        tag.attrs?.content,
      ]),
    );
    expect(content["og:image"]).toBe("https://example.org/social.png");
    const header = readFileSync(publicFile("/social.png"));
    expect(content["og:image:width"]).toBe(String(header.readUInt32BE(16)));
    expect(content["og:image:height"]).toBe(String(header.readUInt32BE(20)));
  });
});

describe("web icons", () => {
  it("every file named by the manifest and the page exists", () => {
    const manifest = JSON.parse(readFileSync(publicFile("/manifest.json"), "utf8")) as {
      icons: { src: string }[];
    };
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const linked = [...html.matchAll(/<link[^>]*href="(\/[^"]+)"/g)].flatMap(
      (match) => match[1] ?? [],
    );
    expect(linked.length).toBeGreaterThanOrEqual(4);
    for (const path of [...linked, ...manifest.icons.map((icon) => icon.src)]) {
      expect(existsSync(publicFile(path)), path).toBe(true);
    }
  });
});
