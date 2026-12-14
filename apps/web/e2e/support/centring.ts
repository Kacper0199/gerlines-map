import type { Locator, Page } from "@playwright/test";

export interface Centring {
  readonly text: string;
  /** Centre of the probe's ink minus centre of the control's box, in CSS pixels; negative is high. */
  readonly offset: number;
  /** Bottom edge of the probe's ink, from the control's top, in CSS pixels. */
  readonly baseline: number;
}

async function firstText(control: Locator, probe: string | null): Promise<string> {
  return control.evaluate((element, probe) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      if (text.data.trim()) {
        node = text;
        break;
      }
    }
    if (!node) return "";
    const holder = node as Text & { original?: string };
    if (probe === null) {
      if (holder.original !== undefined) node.data = holder.original;
      delete holder.original;
    } else {
      holder.original ??= node.data;
      node.data = probe;
    }
    return (holder.original ?? node.data).trim();
  }, probe);
}

async function inkRows(page: Page, without: Buffer, withText: Buffer) {
  return page.evaluate(
    async ([a, b]) => {
      const pixels = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context?.drawImage(image, 0, 0);
        return context?.getImageData(0, 0, canvas.width, canvas.height);
      };
      const first = await pixels(a);
      const second = await pixels(b);
      if (!first || !second) return null;
      const rowDifference = (y: number) => {
        let sum = 0;
        const from = y * first.width * 4;
        for (let at = from; at < from + first.width * 4; at++) {
          if (at % 4 !== 3) sum += Math.abs((first.data[at] ?? 0) - (second.data[at] ?? 0));
        }
        return sum;
      };
      const ink = Array.from({ length: first.height }, (_, y) => rowDifference(y));
      const peak = Math.max(...ink);
      const inked = ink.filter((sum) => sum > peak * 0.02).sort((x, y) => x - y);
      const median = inked[Math.floor(inked.length / 2)] ?? 0;
      const rows = ink.flatMap((sum, y) => (median > 0 && sum >= median * 0.5 ? [y] : []));
      return { top: rows[0] ?? 0, bottom: (rows[rows.length - 1] ?? 0) + 1, height: first.height };
    },
    [without.toString("base64"), withText.toString("base64")] as const,
  );
}

/**
 * Where a probe text (caps or digits) sits in a control: its text is swapped for the probe, the control is shot with
 * the text drawn and with it transparent (icons, fills and rings stay), and the rows that differ are the probe's ink.
 */
export async function measureCentring(
  page: Page,
  located: Locator,
  probe = "HHH",
): Promise<Centring> {
  const scale = await page.evaluate(() => window.devicePixelRatio);
  const handle = await located.elementHandle();
  if (!handle) throw new Error("control not found");
  const control = page.locator("[data-centring-probe]");
  await page.evaluate(() =>
    document.querySelector("[data-centring-probe]")?.removeAttribute("data-centring-probe"),
  );
  await handle.evaluate((element) => element.setAttribute("data-centring-probe", ""));
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  if (!box) throw new Error("control has no box");
  const text = await firstText(control, probe);
  const shoot = async (transparent: boolean) => {
    await control.evaluate((element, transparent) => {
      (element as HTMLElement).style.setProperty(
        "-webkit-text-fill-color",
        transparent ? "transparent" : "",
      );
    }, transparent);
    return page.screenshot({ clip: box, animations: "disabled", caret: "hide" });
  };
  const without = await shoot(true);
  const withText = await shoot(false);
  await firstText(control, null);
  const rows = await inkRows(page, without, withText);
  if (!rows || rows.bottom <= rows.top) throw new Error(`no ink found in "${text}"`);
  return {
    text,
    offset: (rows.top + rows.bottom - rows.height) / 2 / scale,
    baseline: rows.bottom / scale,
  };
}
