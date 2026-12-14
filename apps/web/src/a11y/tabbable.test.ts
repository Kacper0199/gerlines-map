// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { isLastStop, tabbables } from "./tabbable.ts";

afterEach(() => {
  document.body.innerHTML = "";
});

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

const names = (elements: readonly HTMLElement[]) =>
  elements.map((element) => element.dataset.name ?? element.textContent);

describe("tabbables", () => {
  it("lists the stops of Tab in page order and leaves out what is disabled, inert, hidden or out of the order", () => {
    const root = mount(`
      <button data-name="first">A</button>
      <button disabled>B</button>
      <div inert><button>C</button></div>
      <div hidden><a href="#c">D</a></div>
      <span tabindex="-1">E</span>
      <a href="#f" data-name="link">F</a>
      <a data-name="no-href">G</a>
      <div tabindex="0" data-name="region">H</div>
      <input data-name="field" />
    `);
    expect(names(tabbables(root))).toEqual(["first", "link", "region", "field"]);
  });

  it("stops once in a radio group, on the checked radio or on the first when none is checked", () => {
    const root = mount(`
      <input type="radio" name="view" data-name="a" />
      <input type="radio" name="view" data-name="b" checked />
      <input type="radio" name="mode" data-name="c" />
      <input type="radio" name="mode" data-name="d" />
    `);
    expect(names(tabbables(root))).toEqual(["b", "c"]);
  });
});

describe("isLastStop", () => {
  it("is true only where Tab leaves the root, also from an element after its last stop", () => {
    const root = mount(`
      <button data-name="one">1</button>
      <div tabindex="-1" data-name="box"><button data-name="inner">2</button></div>
      <button data-name="last">3</button>
      <h2 tabindex="-1" data-name="heading">4</h2>
    `);
    const at = (name: string) => root.querySelector(`[data-name=${name}]`) as Element;
    expect(isLastStop(root, at("one"))).toBe(false);
    expect(isLastStop(root, at("box"))).toBe(false);
    expect(isLastStop(root, at("last"))).toBe(true);
    expect(isLastStop(root, at("heading"))).toBe(true);
  });
});
