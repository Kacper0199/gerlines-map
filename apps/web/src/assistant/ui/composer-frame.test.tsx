// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ComposerFrame } from "./ComposerFrame.tsx";

afterEach(async () => {
  cleanup();
  await changeLocale("en", { persist: false });
});

function caution(): string {
  render(
    <ComposerFrame busy={false} canSend={false} message={null} onSend={() => {}} onStop={() => {}}>
      <input aria-label="question" />
    </ComposerFrame>,
  );
  return screen.getByText((_, element) => element?.getAttribute("data-slot") === "chat-caution")
    .textContent;
}

describe("the caution under the question field", () => {
  it("says answers come in English where the assistant has no answers in the language", async () => {
    await changeLocale("it", { persist: false });
    expect(caution()).toContain("Le risposte e le domande suggerite sono in inglese.");
  });

  it.each(["en", "de", "pl"] as const)("stays as it was in %s", async (locale) => {
    await changeLocale(locale, { persist: false });
    const text = caution();
    expect(text).not.toMatch(/English\.|Englisch\.|angielsku\./);
  });
});
