import { describe, expect, it } from "vitest";
import { politeFetch } from "./polite-fetch.ts";

const busy = () => new Response("{}", { status: 503, headers: { "retry-after": "5" } });

describe("politeFetch", () => {
  it("sends one read after the other", async () => {
    let running = 0;
    let most = 0;
    const fetch = politeFetch(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      return new Response("{}");
    });
    await Promise.all([fetch("a"), fetch("b"), fetch("c")]);
    expect(most).toBe(1);
  });

  it("asks a busy server again, and gives the refusal after the last try", async () => {
    let asked = 0;
    const free = politeFetch(async () => (++asked < 3 ? busy() : new Response("{}")), [1, 1]);
    expect((await free("a")).status).toBe(200);
    expect(asked).toBe(3);
    expect((await politeFetch(async () => busy(), [1])("a")).status).toBe(503);
  });

  it("does not ask again when the server is down or not configured", async () => {
    let asked = 0;
    const fetch = politeFetch(async () => {
      asked += 1;
      return new Response("{}", { status: 503 });
    });
    expect((await fetch("a")).status).toBe(503);
    expect(asked).toBe(1);
  });

  it("lets the next read go when the one before it hangs and is given up", async () => {
    const fetch = politeFetch((input) =>
      input === "hangs" ? new Promise(() => undefined) : Promise.resolve(new Response("{}")),
    );
    const controller = new AbortController();
    const first = fetch("hangs", { signal: controller.signal });
    const second = fetch("second");
    setTimeout(() => controller.abort(), 2);
    await expect(first).rejects.toBeDefined();
    expect((await second).status).toBe(200);
  });

  it("drops a read that was given up while it waited, and goes on with the next", async () => {
    const sent: string[] = [];
    const fetch = politeFetch(async (input) => {
      sent.push(input);
      return new Response("{}");
    });
    const controller = new AbortController();
    const first = fetch("first", { signal: controller.signal });
    controller.abort();
    await expect(first).rejects.toBeDefined();
    await fetch("second");
    expect(sent).toEqual(["second"]);
  });
});
