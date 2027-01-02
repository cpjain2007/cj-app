// Minimal SVG line chart. Dragging across it reports the x value under the finger.
export const NS = "http://www.w3.org/2000/svg";

export function add(parent, tag, attrs, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  parent.append(node);
  return node;
}

export function niceTicks(min, max, count) {
  const raw = (max - min) / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * base).find((s) => s >= raw);
  const ticks = [];
  for (let i = Math.ceil(min / step); i * step <= max; i++) ticks.push(i * step);
  return ticks;
}

/* spec: { label, xs, yMax, xRange, xTitle, yTicks?, yFormat?, lines: [{ys, cls}], shade?: {from, lines},
           dots?: [{x, y, cls}], marker?: {x, text}, onRead(x | null) } */
export function drawChart(box, spec) {
  const W = box.clientWidth, H = 220;
  const left = spec.yTicks ? 38 : 4, right = 10, top = 20, bottom = 42;
  const [x0, x1] = spec.xRange;
  const X = (x) => left + ((x - x0) / (x1 - x0)) * (W - left - right);
  const Y = (y) => H - bottom - (y / spec.yMax) * (H - top - bottom);
  const path = (xs, ys) => xs.map((x, i) => `${i ? "L" : "M"}${X(x).toFixed(1)},${Y(ys[i]).toFixed(1)}`).join("");

  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("height", H);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", spec.label);

  for (const t of spec.yTicks ?? []) {
    add(svg, "line", { x1: left, x2: W - right, y1: Y(t), y2: Y(t), class: "grid" });
    add(svg, "text", { x: left - 6, y: Y(t) + 4, "text-anchor": "end" }, spec.yFormat(t));
  }
  add(svg, "line", { x1: left, x2: W - right, y1: Y(0), y2: Y(0), class: "axis" });
  for (const t of niceTicks(x0, x1, 5)) {
    add(svg, "text", { x: X(t), y: H - bottom + 17, "text-anchor": "middle" },
      t.toLocaleString("en-US", { maximumSignificantDigits: 6, notation: x1 >= 1e5 ? "compact" : "standard" }));
  }
  add(svg, "text", { x: (left + W - right) / 2, y: H - 6, "text-anchor": "middle" }, spec.xTitle);

  if (spec.shade) {
    const start = spec.xs.findIndex((x) => x >= spec.shade.from);
    const xs = spec.xs.slice(start);
    for (const { ys, cls } of spec.lines) {
      const d = `${path(xs, ys.slice(start))}L${X(xs.at(-1))},${Y(0)}L${X(xs[0])},${Y(0)}Z`;
      add(svg, "path", { d, class: `shade ${cls}` });
    }
  }
  for (const { ys, cls } of spec.lines) add(svg, "path", { d: path(spec.xs, ys), class: `line ${cls}` });
  if (spec.marker) {
    const x = X(spec.marker.x), flip = x > W * 0.6;
    add(svg, "line", { x1: x, x2: x, y1: 6, y2: Y(0), class: "marker" });
    add(svg, "text", { x: x + (flip ? -5 : 5), y: 14, "text-anchor": flip ? "end" : "start", class: "strong" }, spec.marker.text);
  }
  for (const { x, y, cls } of spec.dots ?? []) add(svg, "circle", { cx: X(x), cy: Y(y), r: 6, class: `point ${cls}` });

  const cursor = add(svg, "line", { y1: top, y2: Y(0), class: "cursor", visibility: "hidden" });
  const read = (event) => {
    const r = svg.getBoundingClientRect();
    const px = Math.min(W - right, Math.max(left, ((event.clientX - r.left) / r.width) * W));
    cursor.setAttribute("x1", px);
    cursor.setAttribute("x2", px);
    cursor.setAttribute("visibility", "visible");
    spec.onRead(x0 + ((px - left) / (W - left - right)) * (x1 - x0));
  };
  const clear = () => {
    cursor.setAttribute("visibility", "hidden");
    spec.onRead(null);
  };
  svg.addEventListener("pointerdown", read);
  svg.addEventListener("pointermove", read);
  for (const type of ["pointerleave", "pointercancel"]) svg.addEventListener(type, clear);
  box.replaceChildren(svg);
  spec.onRead(null);
}
