// biome-ignore-all format: the run-code command evaluates one bare function expression
async (page) => {
  const asked = new URL(page.url());
  if (asked.hostname !== "127.0.0.1" || !asked.searchParams.has("scene")) {
    throw new Error("Open the server address with a scene first, for example playwright-cli -s=probe open 'http://127.0.0.1:5926/?replay=1&scene=city&phone=1' (national, city, follow, line)");
  }
  const scene = asked.searchParams.get("scene");
  const phone = asked.searchParams.get("phone") === "1";
  const warmUpMs = 15000;
  const durationMs = 30000;
  const cityMap = "10,50.94300,6.95890";
  const target = new URL(asked.origin);
  target.searchParams.set("replay", asked.searchParams.get("replay") ?? "1");
  target.searchParams.set("probe", "1");
  target.searchParams.set("repaint", "always");
  if (scene === "line") target.searchParams.set("line", asked.searchParams.get("line") ?? "10.db-fernverkehr-ag");
  if (scene === "city") target.searchParams.set("map", cityMap);
  const session = await page.context().newCDPSession(page);
  if (phone) {
    await session.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  } else {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  const engageFollow = async () => {
    const train = asked.searchParams.get("train");
    if (!train) throw new Error("The follow scene needs &train=<trip id>");
    target.searchParams.set("train", train);
    await page.goto(target.href);
    const follow = page.getByRole("button", { name: "Follow" }).first();
    await follow.waitFor({ timeout: 60000 });
    await page.waitForTimeout(8000);
    if ((await follow.getAttribute("aria-pressed")) !== "true") await follow.click();
  };
  const checkScene = (result) => {
    if (scene === "city" && Math.abs(result.zoom - 10) > 0.1) throw new Error(`The city scene stood at zoom ${result.zoom}, not 10`);
    if (scene === "follow" && !(result.diagnostics.cars.instances > 0)) throw new Error(`Follow drew no cars (zoom ${result.zoom}, pitch ${result.pitch}): it was not engaged`);
  };
  try {
    await page.goto(target.href);
    await page.waitForFunction(() => window.gerlinesMap && window.gerlinesLive, null, { timeout: 60000 });
    if (scene === "follow") await engageFollow();
    await page.waitForTimeout(warmUpMs);
    const result = await page.evaluate(async (duration) => {
      const frameTimes = [];
      const longTasks = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push(entry.duration);
      });
      observer.observe({ type: "longtask" });
      await new Promise((resolve) => {
        const started = performance.now();
        let previous = started;
        const tick = (now) => {
          frameTimes.push(now - previous);
          previous = now;
          if (now - started < duration) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
      observer.disconnect();
      const sorted = [...frameTimes].sort((a, b) => a - b);
      const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
      const total = frameTimes.reduce((sum, value) => sum + value, 0);
      const round = (value) => Math.round(value * 10) / 10;
      const map = window.gerlinesMap;
      const info = map.getCanvas().getContext("webgl2")?.getExtension("WEBGL_debug_renderer_info");
      const diagnostics = await window.gerlinesLive.diagnostics();
      return {
        viewport: [innerWidth, innerHeight, devicePixelRatio],
        renderer: info ? map.getCanvas().getContext("webgl2").getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown",
        zoom: round(map.getZoom()),
        pitch: round(map.getPitch()),
        fps: round((1000 * frameTimes.length) / total),
        frameMs: { p50: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)), max: round(sorted[sorted.length - 1]) },
        framesOver33ms: frameTimes.filter((value) => value > 33.4).length,
        longTasks: { count: longTasks.length, maxMs: round(Math.max(0, ...longTasks)) },
        heapMb: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576),
        diagnostics,
      };
    }, durationMs);
    checkScene(result);
    return { scene, phone, cpuThrottle: phone ? 4 : 1, ...result };
  } finally {
    if (phone) {
      await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await session.send("Emulation.clearDeviceMetricsOverride");
    }
    await page.goto(asked.href);
  }
}
