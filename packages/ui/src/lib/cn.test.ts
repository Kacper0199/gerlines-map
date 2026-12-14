import { describe, expect, it } from "vitest";
import { cn } from "./cn.ts";

describe("cn", () => {
  it("lets a caller's size replace the target size of a variant", () => {
    expect(cn("size-target px-0", "size-11")).toBe("px-0 size-11");
    expect(cn("h-target", "h-12")).toBe("h-12");
    expect(cn("min-h-target", "min-h-11")).toBe("min-h-11");
  });

  it("keeps a target size a caller adds after a numeric one", () => {
    expect(cn("size-11", "size-target")).toBe("size-target");
  });

  it("treats the type utilities as one font group that a later one replaces", () => {
    expect(cn("type-label", "type-caption")).toBe("type-caption");
    expect(cn("type-label", "text-ink")).toBe("type-label text-ink");
  });
});
