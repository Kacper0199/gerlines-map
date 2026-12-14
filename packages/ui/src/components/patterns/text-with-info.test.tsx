// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TextWithInfo, textWithInfoLabel } from "./text-with-info.tsx";

describe("TextWithInfo", () => {
  it("binds the last word and the info button in one span that does not wrap", () => {
    const { container } = render(
      <h3>
        <TextWithInfo text="Late arrivals through the day">
          <button type="button">i</button>
        </TextWithInfo>
      </h3>,
    );
    const bound = container.querySelector(".whitespace-nowrap");
    expect(bound?.textContent?.startsWith("day")).toBe(true);
    expect(bound?.querySelector("button")).not.toBeNull();
    expect(container.textContent?.startsWith("Late arrivals through the day")).toBe(true);
  });

  it("keeps a one-word text whole with its button", () => {
    const { container } = render(
      <TextWithInfo text="Punctuality">
        <button type="button">i</button>
      </TextWithInfo>,
    );
    expect(
      container.querySelector(".whitespace-nowrap")?.textContent?.startsWith("Punctuality"),
    ).toBe(true);
  });

  it("names its heading by the words alone", () => {
    const { getByRole } = render(
      <h3 aria-labelledby={textWithInfoLabel("t")}>
        <TextWithInfo id="t" text="By state">
          <button type="button">About By state</button>
        </TextWithInfo>
      </h3>,
    );
    const heading = getByRole("heading");
    const ids = heading.getAttribute("aria-labelledby")?.split(" ") ?? [];
    expect(ids.map((id) => document.getElementById(id)?.textContent ?? "").join("")).toBe(
      "By state",
    );
  });
});
