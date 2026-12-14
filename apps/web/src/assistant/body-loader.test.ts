import { describe, expect, it, vi } from "vitest";
import { bodyLoader } from "./AssistantPanel.tsx";

const body = { default: () => null };

describe("loading the chat code", () => {
  it("tries once more when the chunk could not be fetched", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module: /x.js"))
      .mockResolvedValueOnce(body);
    await expect(bodyLoader(load)()).resolves.toBe(body);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not retry another failure and gives up after the second try", async () => {
    const broken = vi.fn().mockRejectedValue(new Error("boom"));
    await expect(bodyLoader(broken)()).rejects.toThrow("boom");
    expect(broken).toHaveBeenCalledTimes(1);
    const gone = vi.fn().mockRejectedValue(new TypeError("Importing a module script failed."));
    await expect(bodyLoader(gone)()).rejects.toThrow("Importing");
    expect(gone).toHaveBeenCalledTimes(2);
  });
});
