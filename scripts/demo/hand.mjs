import { pointOnGlide } from "./path.mjs";

/**
 * Runs in the page. A screencast holds no system pointer, so the page draws one: an arrow, or a soft dot for a finger.
 * The place sits on an outer element and the press on an inner one, since a scale beside a translate would move it.
 */
function installHand(placeOnGlide, { touch, start }) {
  if (window.__hand) return;
  const state = { x: start.x, y: start.y, shown: false };
  const trace = [];
  const style = document.createElement("style");
  style.textContent = `
#demo-hand{position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none}
#demo-hand .place{position:absolute;left:0;top:0;width:0;height:0;opacity:0;transition:opacity .3s ease;will-change:transform}
#demo-hand .arrow{position:absolute;left:-3px;top:-3px;width:26px;height:32px;transform-origin:3px 3px;filter:drop-shadow(0 2px 3px rgb(0 0 0 / .35))}
#demo-hand .finger{position:absolute;left:-19px;top:-19px;box-sizing:border-box;width:38px;height:38px;border-radius:50%;background:rgb(120 124 130 / .42);border:2px solid rgb(255 255 255 / .85);box-shadow:0 1px 6px rgb(0 0 0 / .35)}
#demo-hand .press{animation:demo-press .26s ease}
#demo-hand .halo{position:absolute;box-sizing:border-box;border-radius:50%;translate:-50% -50%;border:2px solid rgb(33 37 41 / .85);background:radial-gradient(circle,rgb(255 255 255 / 0) 35%,rgb(33 37 41 / .2) 36%,rgb(33 37 41 / .2) 100%);box-shadow:0 0 0 4px rgb(255 255 255 / .55);animation:demo-halo .75s cubic-bezier(.2,.7,.3,1) both}
@keyframes demo-press{45%{transform:scale(.8)}}
@keyframes demo-halo{0%{width:20px;height:20px;opacity:0}30%{opacity:1}100%{width:76px;height:76px;opacity:0}}`;
  const layer = document.createElement("div");
  layer.id = "demo-hand";
  layer.setAttribute("aria-hidden", "true");
  layer.innerHTML = touch
    ? '<div class="place"><div class="finger"></div></div>'
    : '<div class="place"><svg class="arrow" viewBox="0 0 26 32"><path d="M3 2 L3 25 L9 19.5 L13 29 L17 27.3 L13 18 L21 18 Z" fill="#111" stroke="#fff" stroke-width="1.7" stroke-linejoin="round"/></svg></div>';
  const place = layer.firstElementChild;
  const shape = place.firstElementChild;

  const draw = () => {
    place.style.transform = `translate(${state.x}px, ${state.y}px)`;
    place.style.opacity = state.shown ? "1" : "0";
  };
  const attach = () => {
    document.documentElement.append(style, layer);
    draw();
  };
  if (document.documentElement) attach();
  else document.addEventListener("DOMContentLoaded", attach);

  const everyFrame = (ms, act) =>
    new Promise((resolve) => {
      let started = null;
      let before = 0;
      const step = (now) => {
        started ??= now;
        const share = Math.min(1, (now - started) / ms);
        act(share, share - before, now);
        before = share;
        if (share < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  const goTo = ({ x, y }, now) => {
    Object.assign(state, { x, y });
    trace.push([Math.round(now * 10) / 10, Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    draw();
  };
  const under = () => document.elementFromPoint(state.x, state.y);
  /**
   * A made mouse event holds whole pixels, and half a degree a pixel makes a slow turn go in steps. The place is laid over
   * the event with its fractions, as fine as the hand moves.
   */
  const send = (target, event) => {
    for (const [name, value] of [
      ["clientX", state.x],
      ["clientY", state.y],
    ])
      Object.defineProperty(event, name, { value });
    target.dispatchEvent(event);
  };
  const common = { bubbles: true, cancelable: true, view: window };
  const mouse = (type, target, held) => send(target, new MouseEvent(type, { ...common, ...held }));

  window.__hand = {
    state,
    take: () => trace.splice(0),
    show(shown, at) {
      state.shown = shown;
      Object.assign(state, at);
      draw();
    },
    glide: (plan) => everyFrame(plan.ms, (share, _, now) => goTo(placeOnGlide(plan, share), now)),
    press() {
      shape.classList.remove("press");
      void shape.getBoundingClientRect();
      shape.classList.add("press");
      const halo = document.createElement("div");
      halo.className = "halo";
      halo.style.left = `${state.x}px`;
      halo.style.top = `${state.y}px`;
      layer.insertBefore(halo, place);
      setTimeout(() => halo.remove(), 900);
    },
    /**
     * Turns the wheel under the pointer in one even run of small steps, as a trackpad does. With `keep`, a place on the
     * map, the hand stays on it: from far out one pixel is more than a kilometre, so a person corrects the aim too.
     */
    wheel({ distance, ms, keep }) {
      const target = under();
      const ease = (t) => (1 - Math.cos(Math.PI * t)) / 2;
      let done = 0;
      return everyFrame(ms, (share, _, now) => {
        if (keep) {
          const aim = window.gerlinesMap.project(keep);
          const gap = { x: aim.x - state.x, y: aim.y - state.y };
          const slow = Math.min(1, 1.6 / (Math.hypot(gap.x, gap.y) || 1));
          goTo({ x: state.x + gap.x * slow, y: state.y + gap.y * slow }, now);
        }
        const due = distance * ease(share);
        const deltaY = due - done;
        done = due;
        send(target, new WheelEvent("wheel", { ...common, deltaY }));
      });
    },
    /** Holds the mouse button down on the map and moves along an arc: pans it, or with the Command key turns and tilts. */
    async drag(plan, metaKey) {
      const held = { button: 0, buttons: 1, metaKey };
      const target = under();
      shape.style.transition = "transform .15s ease";
      shape.style.transform = "scale(.88)";
      mouse("mousedown", target, held);
      await everyFrame(plan.ms, (share, _, now) => {
        goTo(placeOnGlide(plan, share), now);
        mouse("mousemove", target, held);
      });
      await new Promise((resolve) => setTimeout(resolve, 60));
      mouse("mouseup", target, { button: 0, buttons: 0, metaKey });
      shape.style.transform = "";
    },
    /** Scrolls the list under the pointer, and comes to rest softly also where the list ends before the distance does. */
    scroll({ distance, ms }) {
      const scrolls = (box) =>
        box.scrollHeight > box.clientHeight + 4 &&
        /auto|scroll/.test(getComputedStyle(box).overflowY);
      let box = under();
      while (box && !scrolls(box)) box = box.parentElement;
      if (!box) throw new Error("nothing to scroll under the pointer");
      const from = box.scrollTop;
      const room = box.scrollHeight - box.clientHeight - from;
      const way = Math.max(-from, Math.min(room, distance));
      const snap = box.style.scrollBehavior;
      box.style.scrollBehavior = "auto";
      return everyFrame(ms, (share) => {
        const eased = share < 0.5 ? 2 * share * share : 1 - (-2 * share + 2) ** 2 / 2;
        box.scrollTop = from + way * eased;
      }).then(() => {
        box.style.scrollBehavior = snap;
      });
    },
  };
}

/** The script a page runs before its own code. */
export function handScript(options) {
  return `(${installHand.toString()})(${pointOnGlide.toString()}, ${JSON.stringify(options)})`;
}
