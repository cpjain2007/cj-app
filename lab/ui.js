// Building blocks shared by the barrier lab and the knock-in put: cards, inputs, panels and the worker.
import { button, h, parse } from "../dom.js";
import { fixed, lineChart, signed } from "./plot.js";

/* ---------- Model settings ---------- */

export const MODEL_GROUPS = [
  ["Heston variance", [
    { id: "v0", label: "Initial variance", value: 0.04, min: 0.0001, max: 1, step: 0.005 },
    { id: "theta", label: "Long-term variance", value: 0.04, min: 0.0001, max: 1, step: 0.005 },
    { id: "kappa", label: "Mean reversion", value: 2, min: 0.01, max: 20, step: 0.25 },
    { id: "xi", label: "Vol of vol", value: 0.5, min: 0, max: 3, step: 0.05 },
    { id: "rho", label: "Correlation", value: -0.7, min: -1, max: 1, step: 0.05 },
  ]],
  ["Simulation", [
    { id: "paths", label: "Paths", value: 20000, min: 2000, max: 100000, step: 5000, whole: true },
    { id: "steps", label: "Time steps", value: 126, min: 24, max: 504, step: 21, whole: true },
    { id: "seed", label: "Random seed", value: 2024, min: 0, max: 1e9, step: 1, whole: true },
    { id: "every", label: "Monitor every (steps)", value: 1, min: 1, max: 250, step: 1, whole: true },
    { id: "bandwidth", label: "Kernel bandwidth", value: 0.5, min: 0.1, max: 5, step: 0.1 },
    { id: "tol", label: "Vanilla tolerance (bp)", value: 25, min: 1, max: 500, step: 5 },
  ]],
  ["Target local volatility surface", [
    { id: "sLevel", label: "Level (%)", value: 20, min: 1, max: 200, step: 1 },
    { id: "sSlope", label: "Slope in log(S/ref)", value: -0.3, min: -3, max: 3, step: 0.05 },
    { id: "sRef", label: "Reference spot", value: 100, min: 1, max: 1e5, step: 5 },
    { id: "sFloor", label: "Floor (%)", value: 10, min: 1, max: 100, step: 1 },
    { id: "sCap", label: "Cap (%)", value: 65, min: 5, max: 300, step: 5 },
  ]],
];

/* ---------- Worker ---------- */

/* Starts a worker when first needed and keeps its simulated paths until reset. onreset runs whenever those
   paths are gone, including after a crash. */
export function createClient(onreset = () => {}) {
  let worker = null;
  let waiting = new Map();
  let kept = {}; // results of the studies started with a button
  let lastId = 0;

  function ask(job, args = {}, progress = () => {}) {
    if (!worker) {
      worker = new Worker(new URL("worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => {
        const call = waiting.get(data.id);
        if (data.progress !== undefined) return call?.progress(data.progress);
        waiting.delete(data.id);
        if (data.error) call?.reject(new Error(data.error));
        else call?.resolve(data.result);
      };
      worker.onerror = (e) => {
        for (const call of waiting.values()) call.reject(new Error(e.message || "the calculation files could not load"));
        reset();
      };
    }
    return new Promise((resolve, reject) => {
      waiting.set(++lastId, { resolve, reject, progress });
      worker.postMessage({ id: lastId, job, args });
    });
  }
  /* Runs one job for each item of argsList, spread over several workers of their own. */
  let pool = [];
  const closePool = () => {
    for (const w of pool) w.terminate();
    pool = [];
  };
  function askMany(job, argsList, progress) {
    closePool();
    const results = [], count = Math.min(argsList.length, 4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
    let sent = 0, done = 0;
    return new Promise((resolve, reject) => {
      const fail = (message) => {
        closePool();
        reject(new Error(message));
      };
      pool = Array.from({ length: count }, () => new Worker(new URL("worker.js", import.meta.url), { type: "module" }));
      for (const w of pool) {
        const next = () => {
          if (sent < argsList.length) w.postMessage({ id: sent, job, args: argsList[sent++] });
        };
        w.onerror = (e) => fail(e.message || "the calculation files could not load");
        w.onmessage = ({ data }) => {
          if (data.error) return fail(data.error);
          if (data.progress !== undefined) return;
          results[data.id] = data.result;
          progress(++done / argsList.length);
          if (done < argsList.length) return next();
          closePool();
          resolve(results);
        };
        next();
      }
    });
  }
  function reset() {
    closePool();
    worker?.terminate();
    worker = null;
    waiting = new Map();
    onreset();
    kept = {};
  }

  /* A part of the page filled by a worker job. Calling the returned function again replaces the content;
     while a job is running, only the latest request is kept. */
  function live(job, draw) {
    const box = h("div");
    let busy = false, next = null, drawn = false;
    const run = async (args = {}) => {
      if (busy) return void (next = args);
      busy = true;
      const progress = drawn ? () => {} : working(box);
      box.classList.toggle("loading", drawn);
      try {
        const result = await ask(job, args, progress);
        if (!next) box.replaceChildren(...[draw(result)].flat().filter(Boolean));
        drawn = true;
      } catch (error) {
        drawn = false;
        failed(box, error, () => run(args));
      }
      box.classList.remove("loading");
      busy = false;
      if (next) {
        const args = next;
        next = null;
        run(args);
      }
    };
    return { box, run };
  }

  /* A slow study that starts with a button. Its result is kept until the settings change. getArgs gives the
     arguments of one job, or a list of them to share between several workers. */
  function study(title, text, label, job, getArgs, draw) {
    const box = h("div"), start = button(label, () => run(), "button primary full");
    const keyOf = (args) => job + JSON.stringify(args);
    const show = (result, args) => box.replaceChildren(...[draw(result, args)].flat().filter(Boolean));
    async function run() {
      const args = getArgs(), key = keyOf(args);
      if (!args) return;
      start.disabled = true;
      try {
        kept[key] = await (Array.isArray(args) ? askMany : ask)(job, args, working(box));
        show(kept[key], args);
      } catch (error) {
        failed(box, error, run);
      }
      start.disabled = false;
    }
    const before = getArgs();
    if (before && kept[keyOf(before)]) show(kept[keyOf(before)], before);
    return h("div", { className: "card" }, title ? h("h2", {}, title) : null, text ? note(text) : null, start, h("div", { style: "margin-top:12px" }, box));
  }
  return { ask, live, study, reset };
}

/* ---------- Building blocks ---------- */

export const card = (title, ...children) => h("div", { className: "card" }, title ? h("h2", {}, title) : null, children);
export const note = (...text) => h("p", { className: "note" }, text);
export const html = (tag, markup, className = "") => { // only for fixed text written in this file
  const node = h(tag, { className });
  node.innerHTML = markup;
  return node;
};
export const warn = (text) => h("p", { className: "card notice" }, text);
export const how = (...parts) => h("details", { className: "card" }, h("summary", {}, "How it works"), parts.map((p) => (typeof p === "string" ? html("p", p) : p)));
export const formula = (markup) => html("p", markup, "formula");

export const pct = (v, digits = 1) => `${fixed(100 * v, digits)}%`;
export const pm = ([m, se], digits = 2) => `${fixed(m, digits)} ± ${fixed(1.96 * se, digits)}`;
export const spm = ([m, se], digits = 2) => `${signed(m, digits)} ± ${fixed(1.96 * se, digits)}`;
export const ci = (pairs) => pairs.map((p) => 1.96 * p[1]);
export const firsts = (pairs) => pairs.map((p) => p[0]);

export function tile(label, [m, se], sign = false) {
  return h("div", { className: "card" }, h("div", { className: "label" }, label),
    h("div", { className: "value" }, (sign ? signed : fixed)(m, 2), h("small", {}, ` ± ${fixed(1.96 * se, 2)}`)));
}
export function choice(label, options, value, onchange) {
  const select = h("select", { onchange: () => onchange(select.value) }, options.map(([v, text]) => h("option", { value: v }, text)));
  select.value = value;
  return h("label", { className: "stacked" }, label, select);
}
export function slider(label, { min, max, step, value, show }, onchange) {
  const text = h("span", {}, show(value)), input = h("input", { type: "range", min, max, step, value, "aria-label": label });
  input.addEventListener("input", () => {
    text.textContent = show(Number(input.value));
    onchange(Number(input.value));
  });
  return h("div", { className: "field" }, h("span", {}, label), h("strong", { style: "text-align:right" }, text), input);
}
export const MODES = [["weight", "Continuous, bridge probability"], ["sampled", "Continuous, sampled crossings"], ["discrete", "Discrete"]];

export function working(box) {
  const bar = h("progress", { max: 1, value: 0, hidden: true });
  box.replaceChildren(h("p", { className: "working", role: "status" }, "Calculating…"), bar);
  return (f) => {
    bar.hidden = false;
    bar.value = f;
  };
}
export function failed(box, error, retry) {
  console.error(error);
  const reason = String(error?.message || error).split("\n")[0];
  box.replaceChildren(h("p", { className: "error", role: "alert" }, "The calculation failed."),
    note(/memory|allocation|array length/i.test(reason) ? "The phone ran out of memory. Use fewer paths or time steps." : "If trying again does not help, reload the app to get its latest files."),
    note(`Details: ${reason}`), h("div", { className: "inline", style: "margin-top:12px" }, button("Try again", retry), button("Reload app", () => location.reload())));
}

export const edgesOf = (centres) => {
  const half = (centres.at(-1) - centres[0]) / (centres.length - 1) / 2;
  return { edges: [...centres.map((c) => c - half), centres.at(-1) + half], digits: half < 0.1 ? 2 : 1 };
};

export const delayed = (f, ms = 400) => {
  let timer;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(f, ms);
  };
};
// Reads number fields: {id: value}, or null if any is out of range.
export function read(fields, root, prefix = "") {
  const out = {};
  let ok = true;
  for (const f of fields) {
    const input = root.querySelector(`#${prefix}${f.id}`), v = parse(input.value), good = v >= f.min && v <= f.max && (!f.whole || Number.isInteger(v));
    input.setAttribute("aria-invalid", !good);
    ok &&= good;
    out[f.id] = v;
  }
  return ok ? out : null;
}

export const CATEGORIES = { A: "Both touch", B: "Neither touches", C: "LV only", D: "LSV only" };
const PANELS = [["spot", "Spot", 2], ["vol", "Instantaneous volatility (%)", 1, 100], ["intVar", "Integrated variance", 4], ["extreme", "Running extreme", 2], ["distance", "Log-distance to barrier (%)", 1],
  ["variance", "Heston variance v", 4], ["leverage", "Leverage L(S, t)", 2], ["touch", "Touch probability so far", 3]];

// Every series of one or two paths, one chart each.
export function panels(series, { dt, level, windows, strike }) {
  const x = series[0].d.spot.map((_, i) => i * dt);
  return PANELS.flatMap(([key, title, digits, scale = 1]) => {
    const shown = series.filter((s) => s.d[key]);
    return [h("h3", {}, title), lineChart({
      label: title, x, xTitle: "Time (years)", xDigits: 3, digits, height: 170, windows,
      strike: key === "spot" ? strike : undefined,
      hline: key === "spot" || key === "extreme" ? level : key === "distance" ? 0 : undefined,
      series: shown.map((s) => ({ name: s.name, cls: s.cls, y: s.d[key].map((v) => scale * v) })),
      touches: shown.filter((s) => s.d.hit !== null).map((s) => ({ x: x[s.d.hit], y: scale * s.d[key][s.d.hit], cls: s.cls })),
    })];
  });
}
// Previous and next buttons around a position among `count` items.
export function pager(count, position, go) {
  const box = h("div", { className: "actions" }, button("Previous", () => go(position - 1)), h("span", {}, `${position.toLocaleString("en-US")} of ${count.toLocaleString("en-US")}`), button("Next", () => go(position + 1)));
  box.firstChild.disabled = position <= 1;
  box.lastChild.disabled = position >= count;
  return box;
}

const arrow = () => html("span", '<svg viewBox="0 0 12 20" width="9" height="15" aria-hidden="true"><path d="m2 2 8 8-8 8" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');
export const link = (href, title, text) => h("a", { className: "card row", href }, h("span", {}, h("strong", {}, title), h("small", {}, text)), arrow());

