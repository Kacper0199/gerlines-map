// biome-ignore-all format: the run-code command evaluates one bare function expression
async (page) => {
  const url = page.url();
  if (!url.startsWith("http://127.0.0.1:") || !url.includes("probe=1")) {
    throw new Error("Open the page with ?probe=1 first, for example playwright-cli -s=probe open 'http://127.0.0.1:5926/?replay=1&probe=1'; the first run starts the count, each later run takes a sample");
  }
  if (!(await page.evaluate(() => "__glCounts" in window))) {
    await page.addInitScript(() => {
      if (window.__glCounts) return;
      const counts = { startedAt: performance.now(), live: {}, created: {}, bufferBytes: 0 };
      window.__glCounts = counts;
      const proto = WebGL2RenderingContext.prototype;
      const sizes = new WeakMap();
      const boundTo = new WeakMap();
      for (const kind of ["Buffer", "Texture", "VertexArray", "Framebuffer", "Renderbuffer", "Program", "Shader"]) {
        counts.live[kind] = 0;
        counts.created[kind] = 0;
        const create = proto[`create${kind}`];
        const remove = proto[`delete${kind}`];
        const alive = new WeakSet();
        proto[`create${kind}`] = function (...args) {
          const made = create.apply(this, args);
          if (made) {
            alive.add(made);
            counts.live[kind]++;
            counts.created[kind]++;
          }
          return made;
        };
        proto[`delete${kind}`] = function (object) {
          if (object && alive.delete(object)) {
            counts.live[kind]--;
            if (kind === "Buffer") {
              counts.bufferBytes -= sizes.get(object) ?? 0;
              sizes.delete(object);
            }
          }
          return remove.call(this, object);
        };
      }
      const bindings = (gl) => {
        if (!boundTo.has(gl)) boundTo.set(gl, new Map());
        return boundTo.get(gl);
      };
      const bindBuffer = proto.bindBuffer;
      proto.bindBuffer = function (target, buffer) {
        bindings(this).set(target, buffer);
        return bindBuffer.call(this, target, buffer);
      };
      const bufferData = proto.bufferData;
      proto.bufferData = function (target, data, ...rest) {
        const buffer = target === this.ELEMENT_ARRAY_BUFFER
          ? this.getParameter(this.ELEMENT_ARRAY_BUFFER_BINDING)
          : bindings(this).get(target);
        if (buffer) {
          const size = typeof data === "number" ? data : (data?.byteLength ?? 0);
          counts.bufferBytes += size - (sizes.get(buffer) ?? 0);
          sizes.set(buffer, size);
        }
        return bufferData.call(this, target, data, ...rest);
      };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(url);
    await page.waitForFunction(() => window.gerlinesLive, null, { timeout: 60000 });
    await page.waitForTimeout(30000);
  }
  const session = await page.context().newCDPSession(page);
  await session.send("HeapProfiler.collectGarbage");
  await session.send("Performance.enable");
  const metrics = Object.fromEntries((await session.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  await session.detach();
  const sample = await page.evaluate(async () => {
    const diagnostics = await window.gerlinesLive.diagnostics();
    return {
      minutes: Math.round((performance.now() - window.__glCounts.startedAt) / 6000) / 10,
      live: window.__glCounts.live,
      created: window.__glCounts.created,
      bufferMb: Math.round((window.__glCounts.bufferBytes / 1048576) * 10) / 10,
      trains: diagnostics.trains,
      shapes: diagnostics.shapes,
      updates: diagnostics.updates,
      planTime: diagnostics.planTime,
      crossfades: diagnostics.crossfades,
      resourceEntries: performance.getEntriesByType("resource").length,
    };
  });
  return {
    ...sample,
    heapAfterGcMb: Math.round((metrics.JSHeapUsedSize / 1048576) * 10) / 10,
    domNodes: metrics.Nodes,
    listeners: metrics.JSEventListeners,
  };
}
