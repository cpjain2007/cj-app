// Charts for the barrier lab: lines with error bars, heatmaps and bar lists. Drag across a chart to read values.
import { NS, add, niceTicks } from "../chart.js";
import { h } from "../dom.js";

export const fixed = (v, digits = 2) => (Number.isFinite(v) ? v.toFixed(digits).replace("-", "−") : "–");
export const signed = (v, digits = 2) => {
  const text = fixed(v, digits);
  return /[1-9]/.test(text) ? (v > 0 ? "+" : "") + text : text.replace("−", "");
};

const decimals = (step) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
const tickLabel = (ticks) => {
  const d = ticks.length > 1 ? decimals(ticks[1] - ticks[0]) : 2;
  return (v) => (Math.abs(v) >= 1e4 ? `${fixed(v / 1000, 0)}k` : fixed(Math.abs(v) < 1e-12 ? 0 : v, d));
};

// A chart that redraws itself when it first gets a width and whenever that width changes.
function canvas(height, label, draw) {
  const box = h("div", { className: "plot" });
  box.style.height = `${height}px`;
  let width = 0;
  new ResizeObserver(() => {
    if (!box.clientWidth || box.clientWidth === width) return;
    width = box.clientWidth;
    const svg = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: `0 0 ${width} ${height}`, height, role: "img", "aria-label": label })) svg.setAttribute(k, v);
    box.replaceChildren(svg);
    draw(svg, width, height);
  }).observe(box);
  return box;
}
function onDrag(svg, read, clear) {
  const at = (e) => {
    const r = svg.getBoundingClientRect();
    read(e.clientX - r.left, e.clientY - r.top);
  };
  svg.addEventListener("pointerdown", at);
  svg.addEventListener("pointermove", at);
  for (const type of ["pointerleave", "pointercancel"]) svg.addEventListener(type, clear);
}
function xAxis(svg, title, W, H, left, right) {
  add(svg, "text", { x: (left + W - right) / 2, y: H - 5, "text-anchor": "middle" }, title);
}

/* spec: { label, x, xTitle, series: [{name, cls, y, err?, dash?}], digits?, xDigits?, height?, logX?, zero?, points?,
           yRange?, band?: [lo, hi], hline?, strike?, vline?: {x, text}, windows?: [{from, to, cls}], touches?: [{x, y, cls}] } */
export function lineChart(spec) {
  const { x, series, digits = 2, xDigits = 2, height = 210 } = spec, HINT = "Drag across the chart to read values.";
  const readout = h("p", { className: "readout" }, HINT);
  const legend = series.length < 2 ? null : h("div", { className: "legend" }, series.map((s) => {
    const key = document.createElementNS(NS, "svg");
    key.setAttribute("width", 22);
    key.setAttribute("height", 8);
    add(key, "line", { x1: 1, x2: 21, y1: 4, y2: 4, class: `line ${s.cls}`, "stroke-dasharray": s.dash ?? "none" });
    return h("span", {}, key, s.name);
  }));
  const values = series.flatMap((s) => s.y.flatMap((y, i) => (Number.isFinite(y) ? [y - (s.err?.[i] || 0), y + (s.err?.[i] || 0)] : [])));
  let [y0, y1] = spec.yRange ?? [Math.min(...values, spec.zero ? 0 : Infinity, spec.hline ?? Infinity), Math.max(...values, spec.zero ? 0 : -Infinity, spec.hline ?? -Infinity)];
  if (!spec.yRange) {
    const pad = 0.06 * (y1 - y0) || Math.abs(y1) * 0.1 || 1;
    y1 += pad;
    if (!(spec.zero && y0 === 0)) y0 -= pad;
  }

  const plot = canvas(height, spec.label, (svg, W, H) => {
    const ticks = niceTicks(y0, y1, 4), format = tickLabel(ticks), names = ticks.map(format);
    const left = 10 + 7 * Math.max(...names.map((s) => s.length)), right = 10, top = 8, bottom = 38;
    const u = spec.logX ? Math.log : (v) => v, [a, b] = [u(x[0]), u(x.at(-1))];
    const X = (v) => left + ((u(v) - a) / (b - a || 1)) * (W - left - right);
    const Y = (v) => H - bottom - ((Math.min(y1, Math.max(y0, v)) - y0) / (y1 - y0)) * (H - top - bottom);
    for (const w of spec.windows ?? []) add(svg, "rect", { x: X(w.from), width: Math.max(1.5, X(w.to) - X(w.from)), y: top, height: H - top - bottom, class: w.cls });
    if (spec.band) add(svg, "rect", { x: left, width: W - left - right, y: Y(spec.band[1]), height: Y(spec.band[0]) - Y(spec.band[1]), class: "tolerance" });
    ticks.forEach((t, i) => {
      add(svg, "line", { x1: left, x2: W - right, y1: Y(t), y2: Y(t), class: Math.abs(t) < 1e-12 ? "axis" : "grid" });
      add(svg, "text", { x: left - 5, y: Y(t) + 4, "text-anchor": "end" }, names[i]);
    });
    const marks = spec.logX ? [500, 1000, 3000, 10_000, 30_000, 100_000].filter((t) => t >= x[0] && t <= x.at(-1)) : niceTicks(x[0], x.at(-1), 5);
    const xLabel = spec.logX ? (t) => (t >= 1000 ? `${t / 1000}k` : String(t)) : tickLabel(marks);
    for (const t of marks) add(svg, "text", { x: Math.min(W - right - 4, X(t)), y: H - bottom + 16, "text-anchor": "middle" }, xLabel(t));
    xAxis(svg, spec.xTitle, W, H, left, right);
    if (spec.hline !== undefined) add(svg, "line", { x1: left, x2: W - right, y1: Y(spec.hline), y2: Y(spec.hline), class: "marker" });
    if (spec.strike !== undefined && spec.strike > y0 && spec.strike < y1) add(svg, "line", { x1: left, x2: W - right, y1: Y(spec.strike), y2: Y(spec.strike), class: "marker" });
    if (spec.vline && spec.vline.x >= x[0] && spec.vline.x <= x.at(-1)) add(svg, "line", { x1: X(spec.vline.x), x2: X(spec.vline.x), y1: top, y2: H - bottom, class: "marker" });
    for (const { y, cls, err, dash } of series) {
      let d = "", pen = false;
      y.forEach((v, i) => {
        if (!Number.isFinite(v)) return void (pen = false);
        d += `${pen ? "L" : "M"}${X(x[i]).toFixed(1)},${Y(v).toFixed(1)}`;
        pen = true;
      });
      if (err) y.forEach((v, i) => Number.isFinite(v) && add(svg, "line", { x1: X(x[i]), x2: X(x[i]), y1: Y(v - err[i]), y2: Y(v + err[i]), class: `whisker ${cls}` }));
      add(svg, "path", { d, class: `line ${cls}`, "stroke-dasharray": dash ?? "none" });
      if (spec.points) y.forEach((v, i) => Number.isFinite(v) && add(svg, "circle", { cx: X(x[i]), cy: Y(v), r: 4, class: `point ${cls}` }));
    }
    for (const t of spec.touches ?? []) add(svg, "path", { d: `M${X(t.x) - 5},${Y(t.y) - 5}l10,10m0,-10l-10,10`, class: `touch ${t.cls}` });
    const cursor = add(svg, "line", { y1: top, y2: H - bottom, class: "cursor", visibility: "hidden" });
    const places = x.map(X);
    onDrag(svg, (px) => {
      let i = 0;
      places.forEach((p, j) => Math.abs(p - px) < Math.abs(places[i] - px) && (i = j));
      cursor.setAttribute("x1", places[i]);
      cursor.setAttribute("x2", places[i]);
      cursor.setAttribute("visibility", "visible");
      const parts = series.map((s) => `${series.length > 1 ? `${s.name} ` : ""}${fixed(s.y[i], digits)}${s.err ? ` ± ${fixed(s.err[i], digits)}` : ""}`);
      readout.textContent = `${spec.logX ? x[i].toLocaleString("en-US") : fixed(x[i], xDigits)}: ${parts.join(", ")}`;
    }, () => {
      cursor.setAttribute("visibility", "hidden");
      readout.textContent = HINT;
    });
  });
  return h("div", { className: "figure" }, legend, readout, plot);
}

/* Axes are {title, edges} for evenly spaced numbers or {title, labels} for categories. z[i][j] is the value at
   column i, row j (from the bottom); NaN is left blank. text[i][j] is written in the cell. `top` fixes the value
   at full colour. interval[i][j] is a half-width: values further from zero than that are written in bold. */
export function heatmap({ label, x, y, z, unit, diverging = true, digits = 2, text = null, height = 260, top: fixedTop = 0, interval = null }) {
  const HINT = "Touch a cell to read its value.", readout = h("p", { className: "readout" }, HINT);
  const size = z.flat().filter(Number.isFinite).map(Math.abs).sort((a, b) => a - b), top = fixedTop || size[Math.floor(0.99 * (size.length - 1))] || 1e-9;
  const full = interval ? 60 : 100; // paler, so that text stays readable on it
  const color = (v) => `color-mix(in oklab, var(--${diverging && v < 0 ? "cold" : diverging ? "hot" : "s1"}) ${Math.min(full, (full * Math.abs(v)) / top).toFixed(0)}%, var(--mid))`;
  const nx = z.length, ny = z[0].length;
  const plot = canvas(height, label, (svg, W, H) => {
    const names = y.labels ?? null, left = names ? 10 + 6.6 * Math.max(...names.map((s) => s.length)) : 36, right = 8, bottom = 38, upper = 6;
    const cw = (W - left - right) / nx, ch = (H - bottom - upper) / ny, rowY = (j) => H - bottom - (j + 1) * ch;
    z.forEach((col, i) => col.forEach((v, j) => {
      if (!Number.isFinite(v)) return;
      add(svg, "rect", { x: left + i * cw, y: rowY(j), width: cw + 0.3, height: ch + 0.3, style: `fill:${color(v)}` });
      if (text) add(svg, "text", { x: left + (i + 0.5) * cw, y: rowY(j) + ch / 2 + 4, "text-anchor": "middle", class: `strong cell${interval && Math.abs(v) > interval[i][j] ? " sure" : ""}`, style: interval ? `font-size:${Math.min(11, cw / 2.7).toFixed(1)}px` : "" }, text[i][j]);
    }));
    const place = (axis, n, size, count) => {
      if (axis.labels) {
        const skip = Math.ceil(n / count);
        return axis.labels.flatMap((t, k) => (k % skip ? [] : [[t, (k + 0.5) * size]]));
      }
      const [a, b] = [axis.edges[0], axis.edges.at(-1)], ticks = niceTicks(a, b, count - 1), format = tickLabel(ticks);
      return ticks.map((t) => [format(t), ((t - a) / (b - a)) * n * size]);
    };
    for (const [t, p] of place(x, nx, cw, x.count ?? 6)) add(svg, "text", { x: Math.min(W - 12, left + p), y: H - bottom + 16, "text-anchor": "middle" }, t);
    for (const [t, p] of place(y, ny, ch, names ? 20 : 7)) add(svg, "text", { x: left - 5, y: H - bottom - p + 4, "text-anchor": "end" }, t);
    xAxis(svg, x.title, W, H, left, right);
    const frame = add(svg, "rect", { width: cw, height: ch, class: "picked", visibility: "hidden" });
    const name = (axis, k) => axis.labels?.[k] ?? `${fixed(axis.edges[k], axis.digits ?? 1)} to ${fixed(axis.edges[k + 1], axis.digits ?? 1)}`;
    onDrag(svg, (px, py) => {
      const i = Math.min(nx - 1, Math.max(0, Math.floor((px - left) / cw))), j = Math.min(ny - 1, Math.max(0, Math.floor((H - bottom - py) / ch)));
      frame.setAttribute("x", left + i * cw);
      frame.setAttribute("y", rowY(j));
      frame.setAttribute("visibility", "visible");
      const v = z[i][j];
      readout.textContent = `${y.title} ${name(y, j)}, ${x.title.toLowerCase()} ${name(x, i)}: ${Number.isFinite(v) ? `${diverging ? signed(v, digits) : fixed(v, digits)}${interval ? ` ± ${fixed(interval[i][j], digits)}` : ""} ${unit}` : "too few paths"}`;
    }, () => {
      frame.setAttribute("visibility", "hidden");
      readout.textContent = HINT;
    });
  });
  const scale = h("div", { className: "scale" }, h("span", {}, diverging ? signed(-top, digits) : "0"),
    h("i", { className: interval ? "diverging pale" : diverging ? "diverging" : "sequential" }), h("span", {}, `${diverging ? signed(top, digits) : fixed(top, digits)} ${unit}`));
  return h("div", { className: "figure" }, readout, h("p", { className: "axis-name" }, y.title), plot, scale);
}

// A heatmap without axes, small enough to show many side by side.
export function thumbnail(z, top) {
  const svg = document.createElementNS(NS, "svg"), ny = z[0].length;
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${z.length} ${ny}`, preserveAspectRatio: "none", "aria-hidden": "true" })) svg.setAttribute(k, v);
  z.forEach((col, i) => col.forEach((v, j) => add(svg, "rect", { x: i, y: ny - 1 - j, width: 1.03, height: 1.03, style: `fill:color-mix(in oklab, var(--${v < 0 ? "cold" : "hot"}) ${Math.min(100, (100 * Math.abs(v)) / top).toFixed(0)}%, var(--mid))` })));
  return svg;
}

// Contributions as bars either side of zero. rows: [{label, value, err?}]
export function barList(rows, digits = 2) {
  const top = Math.max(...rows.map((r) => Math.abs(r.value) + (r.err ?? 0))) || 1, at = (v) => `${50 + (50 * v) / top}%`;
  return h("div", { className: "bars" }, rows.map(({ label, value, err }) => {
    const bar = h("i", { className: value < 0 ? "s1" : "s2" });
    bar.style.left = value < 0 ? at(value) : "50%";
    bar.style.width = `${(50 * Math.abs(value)) / top}%`;
    const whisker = err ? h("b") : null;
    if (whisker) {
      whisker.style.left = at(value - err);
      whisker.style.width = `${(100 * err) / top}%`;
    }
    return h("div", {}, h("span", {}, label), h("span", { className: "track" }, bar, whisker), h("span", {}, signed(value, digits)));
  }));
}

// Points coloured by category. dots: [x, y, category]
export function scatter({ label, dots, classes, xTitle, yTitle }) {
  const all = dots.flatMap(([a, b]) => [a, b]), lo = Math.min(...all), hi = Math.max(...all);
  return h("div", { className: "figure" }, h("p", { className: "axis-name" }, yTitle), canvas(300, label, (svg, W, H) => {
    const left = 36, right = 10, top = 6, bottom = 38, X = (v) => left + ((v - lo) / (hi - lo)) * (W - left - right), Y = (v) => H - bottom - ((v - lo) / (hi - lo)) * (H - top - bottom);
    const ticks = niceTicks(lo, hi, 5), format = tickLabel(ticks);
    for (const t of ticks) {
      add(svg, "line", { x1: left, x2: W - right, y1: Y(t), y2: Y(t), class: "grid" });
      add(svg, "text", { x: left - 5, y: Y(t) + 4, "text-anchor": "end" }, format(t));
      add(svg, "text", { x: X(t), y: H - bottom + 16, "text-anchor": "middle" }, format(t));
    }
    xAxis(svg, xTitle, W, H, left, right);
    for (const [a, b, c] of dots) add(svg, "circle", { cx: X(a).toFixed(1), cy: Y(b).toFixed(1), r: 2.2, class: `dot-${classes[c]}` });
  }));
}

// columns: [[title, (row) => text], ...]. Wide tables scroll sideways under a fixed first column.
export const table = (columns, rows) =>
  h("div", { className: "wide", tabIndex: 0 }, h("table", {},
    h("thead", {}, h("tr", {}, columns.map(([title]) => h("th", {}, title)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, columns.map(([, f]) => h("td", {}, f(r))))))));
