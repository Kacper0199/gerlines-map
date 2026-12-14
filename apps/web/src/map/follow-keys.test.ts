// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { pageFollowKey } from "./follow-keys.ts";

function press(key: string, target: EventTarget | null, more: Partial<KeyboardEventInit> = {}) {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, ...more });
  Object.defineProperty(event, "target", { value: target });
  return event;
}

function element(html: string): Element {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host.firstElementChild as Element;
}

describe("pageFollowKey", () => {
  it("takes F, O, C and N from the page, a button or a radio, in either case", () => {
    expect(pageFollowKey(press("f", document.body))).toBe("f");
    expect(pageFollowKey(press("O", document.body))).toBe("o");
    expect(pageFollowKey(press("c", element("<button>Follow</button>")))).toBe("c");
    expect(pageFollowKey(press("n", element('<input type="radio">')))).toBe("n");
    expect(pageFollowKey(press("f", null))).toBe("f");
  });

  it("leaves every other key alone: the arrows belong to the lists and the map", () => {
    for (const key of ["ArrowLeft", "ArrowUp", "+", "-", "k", "Escape", " ", "Enter"]) {
      expect(pageFollowKey(press(key, document.body)), key).toBeNull();
    }
  });

  it("takes nothing while the reader types, in an open popup, or with a modifier held", () => {
    expect(pageFollowKey(press("f", element('<input type="search">')))).toBeNull();
    expect(pageFollowKey(press("o", element("<textarea></textarea>")))).toBeNull();
    expect(pageFollowKey(press("c", element("<select></select>")))).toBeNull();
    expect(pageFollowKey(press("n", element('<div contenteditable="true"></div>')))).toBeNull();
    const inMenu = element('<div role="menu"><button>Item</button></div>').firstElementChild;
    expect(pageFollowKey(press("f", inMenu))).toBeNull();
    expect(pageFollowKey(press("f", element('<div role="dialog"></div>')))).toBeNull();
    expect(pageFollowKey(press("f", document.body, { metaKey: true }))).toBeNull();
    expect(pageFollowKey(press("c", document.body, { ctrlKey: true }))).toBeNull();
    expect(pageFollowKey(press("n", document.body, { altKey: true }))).toBeNull();
  });

  it("takes nothing that another handler has already used, nor a key that is held down", () => {
    const used = press("f", document.body);
    used.preventDefault();
    expect(pageFollowKey(used)).toBeNull();
    expect(pageFollowKey(press("f", document.body, { repeat: true }))).toBeNull();
  });
});
