// Barrier lab screens. The calculations run in worker.js; this file only asks for results and displays them.
import { button, h, numberField, parse } from "../dom.js";
import { barList, fixed, heatmap, lineChart, scatter, signed, table } from "./plot.js";

/* ---------- Settings ---------- */

const GROUPS = [
  ["Contract and market", [
    { id: "level", label: "Barrier", value: 80, min: 1, max: 1e5, step: 5 },
    { id: "payout", label: "Payout", value: 100, min: 1, max: 1e6, step: 10 },
    { id: "spot", label: "Spot", value: 100, min: 1, max: 1e5, step: 1 },
    { id: "T", label: "Maturity (years)", value: 1, min: 0.1, max: 5, step: 0.25 },
    { id: "r", label: "Interest rate (%)", value: 0, min: -10, max: 30, step: 0.5 },
    { id: "q", label: "Dividend yield (%)", value: 0, min: -10, max: 30, step: 0.5 },
    { id: "bsVol", label: "Black-Scholes vol (%)", value: 20, min: 1, max: 200, step: 1 },
  ]],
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
const FIELDS = GROUPS.flatMap(([, fields]) => fields);
const DEFAULTS = { kind: "down", scheme: "euler", ...Object.fromEntries(FIELDS.map((f) => [f.id, f.value])) };
const STORE = "cj-barrier-lab";

let params = { ...DEFAULTS };
try {
  params = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE)) };
} catch { /* unreadable settings: use the defaults */ }

const contract = () => `${params.kind === "down" ? "Down" : "Up"} ${params.level} one-touch, ${params.T}y`;

/* ---------- Worker ---------- */

let worker = null;
let waiting = new Map();
let base = null; // promise of the main simulation for the current settings
let kept = {}; // results of the studies started with a button
let lastId = 0;

function ask(job, args = {}, progress = () => {}) {
  if (!worker) {
    worker = new Worker(new URL("worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const call = waiting.get(data.id);
      if (data.progress !== undefined) return call?.progress(data.progress);
      waiting.delete(data.id);
      if (data.error) {
        console.error(data.error);
        call?.reject(new Error(data.error));
      } else call?.resolve(data.result);
    };
    worker.onerror = (e) => {
      for (const call of waiting.values()) call.reject(new Error(e.message));
      reset();
    };
  }
  return new Promise((resolve, reject) => {
    waiting.set(++lastId, { resolve, reject, progress });
    worker.postMessage({ id: lastId, job, args });
  });
}
function reset() {
  worker?.terminate();
  worker = null;
  waiting = new Map();
  base = null;
  kept = {};
}
const baseProgress = new Set();
function runBase() {
  base ??= ask("base", params, (f) => baseProgress.forEach((show) => show(f)));
  return base;
}

/* ---------- Building blocks ---------- */

const card = (title, ...children) => h("div", { className: "card" }, title ? h("h2", {}, title) : null, children);
const note = (...text) => h("p", { className: "note" }, text);
const html = (tag, markup, className = "") => { // only for fixed text written in this file
  const node = h(tag, { className });
  node.innerHTML = markup;
  return node;
};
const warn = (text) => h("p", { className: "card notice" }, text);
const how = (...parts) => h("details", { className: "card" }, h("summary", {}, "How it works"), parts.map((p) => (typeof p === "string" ? html("p", p) : p)));
const formula = (markup) => html("p", markup, "formula");

const pct = (v, digits = 1) => `${fixed(100 * v, digits)}%`;
const pm = ([m, se], digits = 2) => `${fixed(m, digits)} ± ${fixed(1.96 * se, digits)}`;
const spm = ([m, se], digits = 2) => `${signed(m, digits)} ± ${fixed(1.96 * se, digits)}`;
const ci = (pairs) => pairs.map((p) => 1.96 * p[1]);
const firsts = (pairs) => pairs.map((p) => p[0]);

function tile(label, [m, se], sign = false) {
  return h("div", { className: "card" }, h("div", { className: "label" }, label),
    h("div", { className: "value" }, (sign ? signed : fixed)(m, 2), h("small", {}, ` ± ${fixed(1.96 * se, 2)}`)));
}
function choice(label, options, value, onchange) {
  const select = h("select", { onchange: () => onchange(select.value) }, options.map(([v, text]) => h("option", { value: v }, text)));
  select.value = value;
  return h("label", { className: "stacked" }, label, select);
}
function slider(label, { min, max, step, value, show }, onchange) {
  const text = h("span", {}, show(value)), input = h("input", { type: "range", min, max, step, value, "aria-label": label });
  input.addEventListener("input", () => {
    text.textContent = show(Number(input.value));
    onchange(Number(input.value));
  });
  return h("div", { className: "field" }, h("span", {}, label), h("strong", { style: "text-align:right" }, text), input);
}
const MODES = [["weight", "Continuous, bridge probability"], ["sampled", "Continuous, sampled crossings"], ["discrete", "Discrete"]];

function working(box) {
  const bar = h("progress", { max: 1, value: 0, hidden: true });
  box.replaceChildren(h("p", { className: "working", role: "status" }, "Calculating…"), bar);
  return (f) => {
    bar.hidden = false;
    bar.value = f;
  };
}
const failed = (box, retry) => box.replaceChildren(h("p", { className: "error", role: "alert" }, "The calculation failed. Fewer paths or time steps may help."), button("Try again", retry));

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
    } catch {
      drawn = false;
      failed(box, () => run(args));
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

// A slow study that starts with a button. Its result is kept until the settings change.
function study(title, text, label, job, getArgs, draw) {
  const box = h("div"), start = button(label, () => run(), "button primary full");
  const keyOf = (args) => job + JSON.stringify(args);
  const show = (result) => box.replaceChildren(...[draw(result)].flat().filter(Boolean));
  async function run() {
    const args = getArgs(), key = keyOf(args);
    if (!args) return;
    start.disabled = true;
    try {
      kept[key] = await ask(job, args, working(box));
      show(kept[key]);
    } catch {
      box.replaceChildren(h("p", { className: "error", role: "alert" }, "The calculation failed. Fewer paths or time steps may help."));
    }
    start.disabled = false;
  }
  const before = getArgs();
  if (before && kept[keyOf(before)]) show(kept[keyOf(before)]);
  return h("div", { className: "card" }, title ? h("h2", {}, title) : null, text ? note(text) : null, start, h("div", { style: "margin-top:12px" }, box));
}
const delayed = (f, ms = 400) => {
  let timer;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(f, ms);
  };
};
// Reads number fields: {id: value}, or null if any is out of range.
function read(fields, root) {
  const out = {};
  let ok = true;
  for (const f of fields) {
    const input = root.querySelector(`#${f.id}`), v = parse(input.value), good = v >= f.min && v <= f.max && (!f.whole || Number.isInteger(v));
    input.setAttribute("aria-invalid", !good);
    ok &&= good;
    out[f.id] = v;
  }
  return ok ? out : null;
}

/* ---------- Pages ---------- */

function overview() {
  const part = live("overview", (r) => {
    const clear = Math.abs(r.diff[0]) >= 1.96 * r.diff[1];
    return [
      h("div", { className: "tiles" }, tile("LV price", r.lv), tile("LSV price", r.lsv)),
      h("div", { className: "card" }, h("div", { className: "label" }, "LSV − LV"),
        h("div", { className: "value" }, signed(r.diff[0]), h("small", {}, ` ± ${fixed(1.96 * r.diff[1])}`)),
        note(clear ? "Statistically significant at 95% confidence." : "Not distinguishable from zero at 95% confidence.",
          " Ranges are 95% intervals. The one on the difference is paired, so it is tighter than the two prices suggest.")),
      card("Rebuilding the gap", table([["Gap to LV", (x) => x[0]], ["Value", (x) => x[1]]], [
        ["Simulated, LSV − LV", spm(r.diff)],
        ["PDE, surviving-path vol", signed(r.projected)],
        ["Gamma along LSV paths", spm(r.flow)],
      ]), note(`The LV price by PDE is ${fixed(r.pde)}. The last two rows rebuild the gap without comparing individual LV and LSV paths.`)),
    ];
  });
  part.run();
  return [part.box,
    card("Why the prices differ",
      html("p", "Both models give every vanilla the same price, because they share the same average variance at each spot:"),
      formula("E[ L²v | S<sub>t</sub> = s ] = σ<sub>LV</sub>²(s, t)"),
      html("p", "That average is over <strong>all</strong> paths. A one-touch depends only on paths that have <strong>not touched yet</strong>:"),
      formula("E[ L²v | S<sub>t</sub> = s, not touched ]"),
      html("p", "Under LV the two are equal. Under LSV they are not, because avoiding the barrier tells you something about a path's variance. That gap is the whole price difference.")),
    card("Two effects compete",
      html("ul", `<li><strong>Clustering.</strong> Paths that reached the barrier and came back tend to have high variance, so survivors at the same spot are calmer. This pulls LSV below LV on both sides.</li>
        <li><strong>Correlation.</strong> With negative correlation, coming back from a downside barrier takes up-moves, which lower variance. That offsets clustering. On the upside it reinforces it.</li>`),
      note("So with negative correlation, downside touches can show almost no gap while upside touches show a large negative one. Try an up barrier at 120 in Inputs."))];
}

function vanilla() {
  const view = (r) => {
    const names = [...new Set(r.rows.map((x) => x.maturity))], box = h("div"), lev = r.leverage;
    const show = (name) => {
      const rows = r.rows.filter((x) => x.maturity === name), x = rows.map((v) => v.strike), col = (k, s = 1) => rows.map((v) => s * v[k]);
      box.replaceChildren(
        h("h3", {}, "Implied volatility (%)"),
        lineChart({ label: `Implied volatility smiles at ${name}`, x, xTitle: "Strike", points: true, series: [
          { name: "Target (PDE)", cls: "neutral", dash: "3 3", y: col("pdeIv", 100) }, { name: "LV", cls: "s1", y: col("lvIv", 100) }, { name: "LSV", cls: "s2", y: col("lsvIv", 100) }] }),
        h("h3", {}, "Calibration error, LSV − LV (bp)"),
        lineChart({ label: `Calibration error at ${name}`, x, xTitle: "Strike", digits: 1, points: true, zero: true, band: [-params.tol, params.tol],
          series: [{ name: "LSV − LV", cls: "s2", y: col("diff"), err: col("paired", 1.96) }] }),
        note("Bars are 95% paired intervals. The grey band is the tolerance. A point is flagged when it leaves the band and is over three standard errors from zero."),
        h("h3", {}, "Calls"),
        table([["Strike", (v) => fixed(v.strike)], ["PDE", (v) => fixed(v.pdeCall, 3)], ["LV", (v) => fixed(v.lvCall, 3)], ["LSV", (v) => fixed(v.lsvCall, 3)],
          ["LV − PDE (bp)", (v) => `${signed(v.lvPde, 1)} ± ${fixed(1.96 * v.lvSe, 1)}`], ["LSV − PDE (bp)", (v) => `${signed(v.lsvPde, 1)} ± ${fixed(1.96 * v.lsvSe, 1)}`],
          ["LSV − LV (bp)", (v) => `${signed(v.diff, 1)} ± ${fixed(1.96 * v.paired, 1)}`], ["Flag", (v) => (v.flag ? "Yes" : "–")]], rows),
        h("h3", {}, "Digitals paying 1"),
        table([["Strike", (v) => fixed(v.strike)], ["LV", (v) => fixed(v.lvDigital, 4)], ["LSV", (v) => fixed(v.lsvDigital, 4)],
          ["LSV − LV", (v) => `${signed(v.digital, 4)} ± ${fixed(1.96 * v.digitalSe, 4)}`]], rows),
        h("h3", {}, "Forward"),
        table([["Model", (v) => v.model], ["Average spot", (v) => fixed(v.mean, 3)], ["Forward", (v) => fixed(v.forward, 3)], ["Error (bp)", (v) => signed(v.error, 1)], ["z", (v) => signed(v.z, 1)]],
          r.martingale.filter((v) => v.maturity === name)));
    };
    const first = names.at(-1);
    show(first);
    return [
      notice(r, true), ...r.warnings.map(warn),
      h("div", { className: "card" }, choice("Maturity", names.map((n) => [n, n]), first, show), box),
      card("Spot at the horizon", lineChart({ label: "Density of terminal spot", x: r.density.x, xTitle: "Spot", xDigits: 1, digits: 4, zero: true,
        series: [{ name: "LV", cls: "s1", y: r.density.lv }, { name: "LSV", cls: "s2", y: r.density.lsv }] })),
      card("Calibrated leverage function L(S, t)", heatmap({ label: "Leverage by time and spot", z: lev.z, unit: "", diverging: false,
        x: { title: "Time (years)", ...edgesOf(lev.x) }, y: { title: "Spot", ...edgesOf(lev.y) } }),
        note("Blank where too few particles support the regression.")),
    ];
  };
  const part = live("vanilla", view);
  part.run();
  return [part.box,
    params.T < 2 ? study("Extend to 2 years", "Runs a separate simulation with the same step size.", "Run the 2-year check", "vanilla2y", () => ({}), view) : null,
    how("Before blaming barrier differences on the model, check that both models agree on vanillas. Strikes sit at fixed numbers of standard deviations, and the reference comes from the Dupire PDE.",
      "The leverage function is fitted with simulated particles:", formula("L²(S, t) = σ<sub>LV</sub>²(S, t) / E[ v | S ]"),
      "At each step, a local-linear kernel regression estimates E[v | S] from the particles, and that estimate moves them to the next step. Pricing then uses different random numbers, so every LSV price is out of sample.")];
}
const edgesOf = (centres) => {
  const half = (centres.at(-1) - centres[0]) / (centres.length - 1) / 2;
  return { edges: [...centres.map((c) => c - half), centres.at(-1) + half], digits: half < 0.1 ? 2 : 1 };
};

function notice(r, always = false) {
  if (r.flags.length) {
    return h("div", { className: "card notice" }, h("strong", {}, "Vanillas are off by more than the tolerance."),
      note(`RMS ${fixed(r.rms, 1)} bp, worst ${fixed(r.worst, 1)} bp. Part of any barrier gap may be calibration error. Try more paths or a narrower bandwidth.`),
      h("details", {}, h("summary", {}, `${r.flags.length} flagged`), h("ul", {}, r.flags.map((f) => h("li", {}, f)))));
  }
  return always ? h("p", { className: "card" }, `Vanillas agree: LSV − LV is ${fixed(r.rms, 1)} bp RMS and ${fixed(r.worst, 1)} bp at worst, with nothing flagged.`) : null;
}

function barriers(info) {
  let mode = "weight", which = `${params.kind}-${params.level}`;
  const prices = live("barriers", (rows) => ["down", "up"].map((kind) => {
    const r = rows.filter((x) => x.kind === kind), x = r.map((b) => b.level);
    if (!r.length) return null;
    const chart = r.length > 1 ? [
      lineChart({ label: `${kind} one-touch prices`, x, xTitle: "Barrier", xDigits: 0, points: true, zero: true, series: [
        { name: "LV", cls: "s1", y: firsts(r.map((b) => b.lv)) }, { name: "LSV", cls: "s2", y: firsts(r.map((b) => b.lsv)) }, { name: "Black-Scholes", cls: "neutral", dash: "3 3", y: firsts(r.map((b) => b.bs)) }] }),
      h("h3", {}, "LSV − LV, 95% paired interval"),
      lineChart({ label: `${kind} one-touch price differences`, x, xTitle: "Barrier", xDigits: 0, points: true, zero: true, series: [{ name: "LSV − LV", cls: "s2", y: firsts(r.map((b) => b.diff)), err: ci(r.map((b) => b.diff)) }] })] : [];
    return card(kind === "down" ? "Downside one-touch" : "Upside one-touch", ...chart,
      table([["Barrier", (b) => fixed(b.level, 0)], ["LV", (b) => fixed(b.lv[0])], ["LSV", (b) => fixed(b.lsv[0])], ["LSV − LV", (b) => spm(b.diff)],
        ["Relative", (b) => (b.lv[0] > 0 ? `${signed((100 * b.diff[0]) / b.lv[0], 1)}%` : "–")], ["LV by PDE, continuous", (b) => fixed(b.pde)], [`BS at ${params.bsVol}%`, (b) => fixed(b.bs[0])],
        ["BS formula", (b) => fixed(b.exact)], ["BS at barrier-strike vol", (b) => fixed(b.skew)]], r));
  }));
  const passage = live("passage", (r) => [
    h("h3", {}, "Probability of having touched"),
    lineChart({ label: "Cumulative touch probability", x: r.t, xTitle: "Time (years)", digits: 3, zero: true, series: [
      { name: "LV", cls: "s1", y: r.lv }, { name: "LSV", cls: "s2", y: r.lsv }, { name: "BS formula", cls: "neutral", dash: "3 3", y: r.bs }] }),
    h("h3", {}, "First-touch times (density per year)"),
    lineChart({ label: "First-touch time density", x: r.mid, xTitle: "Time (years)", digits: 3, zero: true, series: [{ name: "LV", cls: "s1", y: r.lvDensity }, { name: "LSV", cls: "s2", y: r.lsvDensity }] })]);
  const first = () => passage.run({ barrier: info.barriers.find((b) => `${b.kind}-${b.level}` === which), mode });
  prices.run({ mode });
  first();
  return [
    h("div", { className: "card" }, choice("Monitoring", MODES, mode, (v) => {
      mode = v;
      prices.run({ mode });
      first();
    })),
    prices.box,
    card("First passage for one barrier", choice("Barrier", info.barriers.map((b) => [`${b.kind}-${b.level}`, `${b.kind === "down" ? "Down" : "Up"} ${b.level}`]), which, (v) => {
      which = v;
      first();
    }), passage.box),
    how("Spot can cross the barrier between two time steps. A Brownian bridge gives the chance of that:", formula("p = exp( −2 d₀ d₁ / (σ² Δt) )"),
      "d₀ and d₁ are the log-distances to the barrier at each end of the step.",
      html("ul", `<li><strong>Bridge probability</strong> keeps a survival weight for each path. It gives the smoothest prices.</li>
        <li><strong>Sampled crossings</strong> draws yes or no, which gives definite touch times.</li><li><strong>Discrete</strong> only looks at the monitoring dates.</li></ul>`),
      "The Black-Scholes formula column is the exact first-passage price. For discrete monitoring it uses the Broadie-Glasserman-Kou barrier shift.")];
}

const CATEGORIES = { A: "Both touch", B: "Neither touches", C: "LV only", D: "LSV only" };
const PANELS = [["spot", "Spot", 2], ["vol", "Instantaneous volatility (%)", 1, 100], ["intVar", "Integrated variance", 4], ["extreme", "Running extreme", 2], ["distance", "Log-distance to barrier (%)", 1],
  ["variance", "Heston variance v", 4], ["leverage", "Leverage L(S, t)", 2], ["touch", "Touch probability so far", 3]];

function panels(series, windows) {
  const dt = params.T / params.steps, x = series[0].d.spot.map((_, i) => i * dt);
  return PANELS.flatMap(([key, title, digits, scale = 1]) => {
    const shown = series.filter((s) => s.d[key]);
    return [h("h3", {}, title), lineChart({
      label: title, x, xTitle: "Time (years)", xDigits: 3, digits, height: 170, windows,
      hline: key === "spot" || key === "extreme" ? params.level : key === "distance" ? 0 : undefined,
      series: shown.map((s) => ({ name: s.name, cls: s.cls, y: s.d[key].map((v) => scale * v) })),
      touches: shown.filter((s) => s.d.hit !== null).map((s) => ({ x: x[s.d.hit], y: scale * s.d[key][s.d.hit], cls: s.cls })),
    })];
  });
}
// Previous and next buttons around a position among `count` items.
function pager(count, position, go) {
  const box = h("div", { className: "actions" }, button("Previous", () => go(position - 1)), h("span", {}, `${position.toLocaleString("en-US")} of ${count.toLocaleString("en-US")}`), button("Next", () => go(position + 1)));
  box.firstChild.disabled = position <= 1;
  box.lastChild.disabled = position >= count;
  return box;
}

function paths() {
  const ask_ = { mode: "sampled", category: "C", closest: false, position: 1 }, two = { which: "lsv", tolerance: 0.5, position: 1 }, dt = params.T / params.steps;
  const all = live("pairs", (r) => [
    table([["Pairs", (k) => CATEGORIES[k]], ["Share", (k) => pct(r.count[k] / r.m)], ["Count", (k) => r.count[k].toLocaleString("en-US")]], Object.keys(CATEGORIES)),
    h("h3", {}, "Where each pair finishes"),
    h("div", { className: "legend" }, [["A", "s3"], ["B", "neutral"], ["C", "s1"], ["D", "s2"]].map(([k, cls]) => h("span", {}, h("i", { className: cls }), CATEGORIES[k]))),
    scatter({ label: "Terminal spot in LSV against LV", dots: r.dots, classes: { A: "s3", B: "neutral", C: "s1", D: "s2" }, xTitle: "LV terminal spot", yTitle: "LSV terminal spot" }),
    note(`The first ${r.dots.length.toLocaleString("en-US")} of ${r.m.toLocaleString("en-US")} stored pairs.`)]);
  const go = (position) => pair.run({ ...Object.assign(ask_, { position }) });
  const pair = live("pair", (r) => {
    if (!r.count) return note("No pairs in this category.");
    const [start, end] = r.window, cat = ask_.category, windows = [{ from: start * dt, to: end * dt, cls: "parting" }];
    if (cat !== "B" && end > 0) windows.push({ from: (end - 1) * dt, to: end * dt, cls: "touching" });
    const avg = (d) => d.vol.slice(start, end).reduce((a, b) => a + b, 0) / Math.max(1, end - start), other = cat === "C" ? r.lsv : r.lv;
    const model = [["LV", r.lv], ["LSV", r.lsv]];
    return [pager(r.count, r.position, go),
      cat === "C" || cat === "D" ? note(`The paths were last within 1% of each other at t = ${fixed(start * dt, 3)} (amber). ${cat === "C" ? "LV" : "LSV"} first touches by t = ${fixed(end * dt, 3)} (red), with the other model at ${fixed(other.spot[end])}. In the amber window, volatility averaged ${pct(avg(r.lv))} in LV and ${pct(avg(r.lsv))} in LSV.`) : null,
      ...panels([{ name: "LV", cls: "s1", d: r.lv }, { name: "LSV", cls: "s2", d: r.lsv }], windows),
      table([["Model", (m) => m[0]], ["Terminal spot", ([, d]) => fixed(d.spot.at(-1))], ["First touch", ([, d]) => (d.hit === null ? "–" : `${fixed(d.hit * dt, 3)}y`)],
        ["Seen on the grid?", ([, d]) => (!d.hit ? "–" : d.distance[d.hit] <= 0 ? "Yes" : "No, between steps")], ["Crossing chance, that step", ([, d]) => (!d.hit ? "–" : pct(d.stepProb[d.hit - 1]))],
        ["Whole-path touch probability", ([, d]) => pct(d.touch.at(-1))]], model)];
  });
  const go2 = (position) => similar.run({ mode: ask_.mode, ...Object.assign(two, { position }) });
  const similar = live("similar", (r) => (!r.count ? note("No such paths. Widen the gap.") : [pager(r.count, r.position, go2),
    note(`One path touched and finished at ${fixed(r.touched.spot.at(-1))}. The other never touched and finished at ${fixed(r.clean.spot.at(-1))}. A European payoff can hardly tell them apart.`),
    ...panels([{ name: "Touched", cls: "s2", d: r.touched }, { name: "Not touched", cls: "s1", d: r.clean }])]));
  const shown = h("div", { className: "card" });
  const views = {
    shocks: () => {
      shown.replaceChildren(h("h2", {}, "One pair"), choice("Category", Object.entries(CATEGORIES), ask_.category, (v) => {
        ask_.category = v;
        go(1);
      }), choice("Order", [["", "As simulated"], ["1", "Closest finish first"]], ask_.closest ? "1" : "", (v) => {
        ask_.closest = Boolean(v);
        go(1);
      }), pair.box);
      go(ask_.position);
    },
    model: () => {
      shown.replaceChildren(h("h2", {}, "Same finish, different outcome"), choice("Model", [["lsv", "LSV"], ["lv", "LV"]], two.which, (v) => {
        two.which = v;
        go2(1);
      }), choice("Largest gap in terminal spot", [["0.1", "0.1%"], ["0.5", "0.5%"], ["2", "2%"]], String(two.tolerance), (v) => {
        two.tolerance = Number(v);
        go2(1);
      }), similar.box);
      go2(two.position);
    },
  };
  let view = "shocks";
  all.run({ mode: ask_.mode });
  views[view]();
  return [
    h("div", { className: "card" }, choice("Touch events", MODES.slice(1), ask_.mode, (v) => {
      ask_.mode = v;
      ask_.position = two.position = 1;
      all.run({ mode: v });
      views[view]();
    }), choice("Compare", [["shocks", "Same shocks in both models"], ["model", "Two paths of one model"]], view, (v) => {
      view = v;
      views[v]();
    })),
    shown, card("All pairs", all.box),
    how("Each pair of LV and LSV paths gets the same random spot shocks, so any separation comes from volatility alone. Crosses mark first touches.",
      "A cross uses one yes/no draw per step. The touch probability makes no draw: it is the chance that a bridge through these points touches. A path can carry a 30% probability and still count as not touching.")];
}

function surviving() {
  let weighting = "weight", at = null, width = 3;
  const near = live("near", (r) => (!r.x ? note(`Only ${r.n} paths are that close to the barrier at this time. Choose a later time or a wider band.`) : [
    lineChart({ label: "Volatility distribution near the barrier", x: r.x, xTitle: "Instantaneous volatility (%)", xDigits: 1, digits: 3, zero: true, series: [
      { name: "All", cls: "neutral", y: r.all }, { name: "Not touched", cls: "s2", y: r.alive }, { name: "Touched", cls: "s3", y: r.touched }] }),
    note(`${r.n.toLocaleString("en-US")} paths, with survival weights summing to ${fixed(r.surviving, 0)}. LV would put every one near ${pct(r.local)}.`)]));
  const main = live("survivors", (s) => {
    const FLOOR = 50, n = s.times.length, { centres } = s;
    at ??= Math.floor(n / 2);
    const gap = s.times.map((_, i) => centres.map((_, j) => (s.count.alive[i][j] < FLOOR || s.count.all[i][j] < FLOOR ? NaN : 100 * (s.vol.alive[i][j] - s.vol.all[i][j]))));
    const used = centres.map((_, j) => s.count.all.some((row) => row[j] >= FLOOR)), lo = used.indexOf(true), hi = used.lastIndexOf(true) + 1;
    const cut = (z) => z.map((col) => col.slice(lo, hi)), y = { title: "Spot", edges: s.edges.slice(lo, hi + 1) }, x = { title: "Time (years)", ...edgesOf(s.times) };
    const slice = h("div"), refresh = delayed(() => near.run({ step: s.steps[at], width, weighting }), 250);
    const show = (i) => {
      at = i;
      const keep = centres.map((_, j) => j).filter((j) => s.count.all[i][j] >= FLOOR), series = [["all", "All", "neutral"], ["alive", "Not touched", "s2"], ["touched", "Touched", "s3"]];
      slice.replaceChildren(...(keep.length < 2 ? [note("Too few paths at this time.")] : [
        lineChart({ label: "Conditional volatility by spot", x: keep.map((j) => centres[j]), xTitle: "Spot", xDigits: 1, vline: { x: params.level }, series: [
          ...series.map(([k, name, cls]) => ({ name, cls, y: keep.map((j) => (s.count[k][i][j] >= FLOOR ? 100 * s.vol[k][i][j] : NaN)), err: keep.map((j) => (196 * s.spread[k][i][j]) / Math.sqrt(Math.max(1, s.count[k][i][j]))) })),
          { name: "Target σ_LV", cls: "ink", dash: "3 3", y: keep.map((j) => 100 * s.target[i][j]) }] }),
        table([["Spot", (j) => fixed(centres[j], 1)], ...series.flatMap(([k, name]) => [[`${name}: vol (%)`, (j) => (s.count[k][i][j] >= 1 ? fixed(100 * s.vol[k][i][j]) : "–")], [`${name}: paths`, (j) => fixed(s.count[k][i][j], 0)]]),
          ["Spread of vol, all", (j) => fixed(100 * s.spread.all[i][j])], ["Spread, not touched", (j) => (s.count.alive[i][j] >= 1 ? fixed(100 * s.spread.alive[i][j]) : "–")]], keep)]));
      refresh();
    };
    show(Math.min(at, n - 1));
    return [
      card("Are survivors calmer?", heatmap({ label: "Surviving-path volatility minus unconditional volatility", x, y, z: cut(gap), unit: "vol pts" }),
        note("Volatility of paths that have not touched, minus that of all paths at the same spot. Blue means survivors are calmer. Under LV it would be zero everywhere.")),
      card("Where the price gap arises", heatmap({ label: "Gamma attribution by time and spot", x: { title: "Time (years)", edges: s.flowTimes, digits: 2 }, y, z: cut(s.flow), unit: "price", digits: 3 }),
        note(`Gamma attribution: the cells build up to ${spm(s.total)}. It does not depend on how LV and LSV paths are paired.`)),
      card("Effective surviving paths", heatmap({ label: "Effective number of surviving paths, log scale", x, y, z: cut(s.count.alive.map((c) => c.map((v) => Math.log10(Math.max(v, 1))))), unit: "log10 n", diverging: false, digits: 1 })),
      card("At one date", slider("Time (years)", { min: 0, max: n - 1, step: 1, value: Math.min(at, n - 1), show: (i) => fixed(s.times[i], 2) }, show), slice,
        h("h3", {}, "Volatility near the barrier"), slider("Distance to barrier", { min: 1, max: 10, step: 0.5, value: width, show: (v) => `within ${v}%` }, (v) => {
          width = v;
          refresh();
        }), near.box),
    ];
  });
  main.run({ weighting });
  return [h("div", { className: "card" }, choice("How survival is decided", MODES, weighting, (v) => {
    weighting = v;
    main.run({ weighting });
  })), main.box,
  how("Put the volatility of surviving paths into the LV one-touch PDE and you get the LSV price back. That is the first check on the Overview page.", "The second adds up the gap along surviving LSV paths:",
    formula("LSV − LV = E ∫<sub>until touch</sub> e<sup>−rt</sup> ½ (L²v − σ<sub>LV</sub>²) S² Γ<sub>LV</sub> dt"),
    "This is a hedging P&amp;L: sell the one-touch at the LV price, delta-hedge with LV, and realise LSV variance.", "Cells with fewer than 50 effective paths are left blank.")];
}

function contributions() {
  let mode = "weight";
  const pick = { which: "lsv", name: "" };
  const main = live("contributions", (r) => [
    card("By category", table([["Pairs", (x) => CATEGORIES[x.category]], ["Share", (x) => pct(x.share, 2)], ["Contribution", (x) => (x.contribution ? spm([x.contribution, x.se]) : "0")]], r.rows),
      note(`LSV − LV is ${signed(r.direct, 3)}${mode === "weight" ? "" : " on the stored paths"}. The categories add up to ${signed(r.rows.reduce((s, x) => s + x.contribution, 0), 3)}.`)),
    card("By time of first touch (years)", barList(r.times.map((x) => ({ label: `${fixed(x.lo)}–${fixed(x.hi)}`, value: x.contribution }))))]);
  const split = live("buckets", (r) => {
    pick.name = r.name;
    return [
      choice("Characteristic", r.names.map((n) => [n, n]), r.name, (v) => {
        pick.name = v;
        split.run({ mode, ...pick });
      }),
      ...(r.rows ? [barList(r.rows.map((x) => ({ label: `${fixed(x.lo, 1)} to ${fixed(x.hi, 1)}`, value: x.contribution, err: 1.96 * x.se }))),
        note(`Equal-sized buckets with 95% intervals. They add up to ${signed(r.rows.reduce((s, x) => s + x.contribution, 0), 3)}, the gap on the stored paths.`)] : [note("This characteristic barely varies here, so there is nothing to split.")]),
      h("h3", {}, "Largest contributors"),
      table([["Contribution", (x) => spm([x.contribution, x.se])], ["Range", (x) => `${fixed(x.lo, 1)} to ${fixed(x.hi, 1)}`], ["Characteristic", (x) => x.name]], r.ranked)];
  });
  const run = () => {
    main.run({ mode });
    split.run({ mode, ...pick });
  };
  run();
  return [h("div", { className: "card" }, choice("Monitoring", MODES, mode, (v) => {
    mode = v;
    run();
  }), note("These splits depend on giving both models the same spot shocks. Another pairing would move paths between categories without changing either price, so treat them as a diagnostic.")),
  main.box, card("By path characteristic", choice("Measured on", [["lsv", "LSV path"], ["lv", "LV path"]], pick.which, (v) => {
    pick.which = v;
    split.run({ mode, ...pick });
  }), split.box),
  how("Pairs where both models touch, or neither does, add nothing. So the whole gap is:", formula("LSV − LV = payout × discount × [ P(LSV only) − P(LV only) ]"),
    "With bridge probabilities, each pair is split using its two touch probabilities instead of yes or no.", "Buckets use one model's path, so large offsetting bars partly reflect selection on that path.")];
}

const XIS = [0.1, 0.2, 0.3, 0.5, 0.7, 1], RHOS = [-0.9, -0.7, -0.5, -0.3, 0, 0.3];
const SWEEPS = { xi: ["Vol of vol", [0, 0.1, 0.2, 0.3, 0.5, 0.7, 1]], rho: ["Correlation", RHOS], kappa: ["Mean reversion", [0.5, 1, 2, 4, 8]] };

function sweeps() {
  const size = { paths: Math.min(params.paths, 20000), steps: Math.min(params.steps, 126) };
  const one = (field) => {
    const [title, values] = SWEEPS[field];
    return study(title, null, `Run ${title.toLowerCase()} sweep`, "sweep", () => ({ ...size, points: values.map((v) => ({ [field]: v })) }), (out) => {
      const { rows } = out, x = values, bad = rows.filter((r) => r.flagged), chart = (label, series, more = {}) => lineChart({ label: `${label} against ${title.toLowerCase()}`, x, xTitle: title, points: true, series, ...more });
      const zero = field === "xi" ? rows[0] : null, same = zero && Math.abs(zero.diff[0]) < 1e-6 && zero.worst < 0.01;
      return [
        h("h3", {}, "LSV − LV, 95% paired interval"), chart("Price difference", [{ name: "LSV − LV", cls: "s2", y: firsts(rows.map((r) => r.diff)), err: ci(rows.map((r) => r.diff)) }], { zero: true }),
        h("h3", {}, "One-touch price"), chart("Price", [{ name: "LSV", cls: "s2", y: firsts(rows.map((r) => r.price)), err: ci(rows.map((r) => r.price)) }, { name: "LV", cls: "s1", dash: "3 3", y: x.map(() => out.lv[0]) }]),
        h("h3", {}, "Vanilla error, LSV − LV (bp)"), chart("Vanilla error", [{ name: "RMS", cls: "s2", y: rows.map((r) => r.rms) }, { name: "Worst", cls: "neutral", dash: "3 3", y: rows.map((r) => r.worst) }], { zero: true, digits: 1 }),
        h("h3", {}, "Spread of volatility near the barrier (vol pts)"), chart("Volatility spread", [{ name: "Spread", cls: "s2", y: rows.map((r) => 100 * r.spread) }], { zero: true }),
        zero ? note(same ? "At zero vol of vol the two models coincide, as they must." : "At zero vol of vol the two models should coincide, but they don't. Treat these results with caution.") : null,
        bad.length ? note(`Some vanillas are off by more than both ${params.tol} bp and three standard errors at ${title.toLowerCase()} ${bad.map((r) => r[field]).join(", ")}. Part of the gap there may be calibration error.`) : null,
        table([[title, (r) => String(r[field])], ["LSV", (r) => pm(r.price)], ["LSV − LV", (r) => spm(r.diff)], ["Vanilla RMS (bp)", (r) => fixed(r.rms, 1)], ["Worst (bp)", (r) => fixed(r.worst, 1)],
          ["Feller ratio", (r) => (r.feller > 1e6 ? "∞" : fixed(r.feller))], ["Time at zero variance", (r) => pct(r.zeroShare)]], rows)];
    });
  };
  return [
    h("p", { className: "card" }, `The leverage function is recalibrated at every point, so vanillas should stay put while the barrier price moves. Each point uses ${size.paths.toLocaleString("en-US")} paths and ${size.steps} steps.`),
    one("rho"), one("xi"), one("kappa"),
    study("Correlation and vol of vol together", `${XIS.length * RHOS.length} recalibrations, so this is the slowest study.`, "Run the heatmap", "sweep", () => ({ ...size, points: XIS.flatMap((xi) => RHOS.map((rho) => ({ xi, rho }))) }), ({ rows }) => {
      const grid = (f) => XIS.map((_, i) => RHOS.map((_, j) => f(rows[i * RHOS.length + j])));
      return [heatmap({ label: "LSV minus LV by vol of vol and correlation", x: { title: "Vol of vol", labels: XIS.map(String) }, y: { title: "Correlation", labels: RHOS.map(String) }, z: grid((r) => r.diff[0]), unit: "price",
        text: grid((r) => signed(r.diff[0], 1) + (Math.abs(r.diff[0]) < 1.96 * r.diff[1] ? "?" : "") + (r.flagged ? "*" : "")) }),
      note(`? not significant at 95%. * some vanillas are off by more than both ${params.tol} bp and three standard errors, so read with care.`)];
    }),
    how("Every point uses the same random numbers, which makes differences between points much less noisy than the prices themselves. At zero vol of vol, LSV must match LV exactly.")];
}

function forward() {
  const left = params.T, fields = [
    { id: "fw-t", label: "Future time (years)", value: 0.5 * left, min: 0.1 * left, max: 0.9 * left, step: 0.05 },
    { id: "fw-spot", label: "Spot at that time", value: 0.9 * params.spot, min: 0.3 * params.spot, max: 3 * params.spot, step: 5 },
    { id: "fw-tenor", label: "Smile tenor (years)", value: Math.min(0.25, 0.5 * left), min: 0.02, max: 0.9 * left, step: 0.05 }];
  let aliveOnly = false;
  const inputs = h("div", { className: "card" }), part = live("forward", (r) => {
    if (r.empty) return h("p", { className: "card" }, "Too few simulated paths to draw variance states from. Choose a spot nearer today's or include touched paths.");
    const all = r.smiles, styles = [["s1"], ["s2"], ["s2", "2 3"], ["s2", "7 4"], ["s2", "10 3 2 3"]];
    return [
      r.radius > 0.05 ? warn(`Few simulated paths are near this spot, so variance states came from up to ${fixed(100 * r.radius, 0)}% away.`) : null,
      card("Future implied volatility (%)", lineChart({
        // Each state has its own strikes, so show every smile against standard deviations from the forward.
        label: "Forward smiles by variance state", x: [-1.5, -1, -0.5, -0.25, 0, 0.25, 0.5, 1, 1.5], xTitle: "Strike, in standard deviations from the forward", height: 260,
        series: all.map((s, i) => ({ name: s.label, cls: styles[i][0], dash: styles[i][1], y: s.iv.map((v) => 100 * v) })) }),
      table([["State", (s) => s.label], ["ATM vol (%)", (s) => fixed(100 * s.atm)], ["Skew, pts per 10% strike", (s) => signed(10 * s.skew)], ["Chance of touching by maturity", (s) => `${pct(s.hit[0])} ± ${pct(1.96 * s.hit[1])}`], ["Average v", (s) => (s.meanVariance === null ? "–" : fixed(s.meanVariance, 4))]], all),
      note("LV attaches one smile to each future spot. LSV attaches a range, one per variance state, which only average out to the same vanillas.")),
      card("How the smile moves with spot", table([["Dynamics", (m) => m.dynamics], ["Stickiness ratio", (m) => fixed(m.ssr)], ["ATM vol", (m) => pct(m.atm, 2)], ["Skew dσ/dlnK", (m) => signed(m.skew, 3)], ["dσ ATM/dlnS", (m) => signed(m.slope, 3)], ["Fixed-strike vol, spot −2% (bp)", (m) => signed(m.fixedStrike, 0)]], r.moves),
        note(`Spot is shocked by ±2%, with LSV at the median variance for that spot (v = ${fixed(r.middle, 4)}). "Correlated" also moves v by its average response to spot.`))];
  });
  const run = () => {
    const v = read(fields, inputs);
    if (v) part.run({ t: v["fw-t"], spot: v["fw-spot"], tenor: v["fw-tenor"], aliveOnly });
  };
  inputs.append(...fields.map((f) => numberField(f, delayed(run))), choice("Variance states from", [["", "All paths near that spot"], ["1", "Only paths that have not touched"]], "", (v) => {
    aliveOnly = Boolean(v);
    run();
  }));
  run();
  return [inputs, part.box, how("New paths start from the chosen date and spot. For LSV, starting variances are drawn from simulated paths near that spot, split into low, middle and high thirds.",
    "The skew stickiness ratio is the move in at-the-money vol per unit of log-spot, divided by the skew. Short-dated theory gives a value near 2 for LV, and for LSV with correlated variance.")];
}

function bumps() {
  const T = params.T, scale = params.spot / 100, end = T + 1e-9;
  const regions = { "Spot 80–85%, all dates": [80, 85, 0, end], "Spot 90–95%, all dates": [90, 95, 0, end], "Spot 110–115%, all dates": [110, 115, 0, end],
    "All spots, first quarter of the life": [0.01, 1e4, 0, T / 4], "All spots, last quarter of the life": [0.01, 1e4, (3 * T) / 4, end], "Custom region": null };
  const fields = [["bp-lo", "Spot from (%)", 80, 1, 1000, 5], ["bp-hi", "Spot to (%)", 90, 1, 1000, 5], ["bp-from", "Time from (years)", 0, 0, T, 0.25], ["bp-to", "Time to (years)", T, 0, T, 0.25]]
    .map(([id, label, value, min, max, step]) => ({ id, label, value, min, max, step }));
  const sizeField = { id: "bp-size", label: "Bump (vol points)", value: 1, min: -5, max: 10, step: 0.5 };
  let name = Object.keys(regions)[0];
  const custom = h("div", { hidden: true }, fields.map((f) => numberField(f, () => {}))), size = numberField(sizeField, () => {}), settings = h("div", {}, size, custom);
  const args = () => {
    const s = read([sizeField], settings), c = regions[name] ? {} : read(fields, settings);
    if (!s || !c) return null;
    const [lo, hi, from, to] = regions[name] ?? [c["bp-lo"], c["bp-hi"], c["bp-from"], c["bp-to"] >= T ? end : c["bp-to"]];
    return { region: { sLo: lo * scale, sHi: hi * scale, tLo: from, tHi: to }, size: s["bp-size"], paths: 50000 };
  };
  return [
    h("p", { className: "card" }, "These bumps move the target surface itself, so they also change vanilla prices. LSV is recalibrated to the new target."),
    h("div", { className: "card" }, choice("Region", Object.keys(regions).map((n) => [n, n]), name, (v) => {
      name = v;
      custom.hidden = regions[v] !== null;
    }), settings),
    study("Price the bump", null, "Price the bump", "bump", args, (r) => [
      table([["Model", (x) => x.model], ["Change", (x) => (x.change[1] === null ? signed(x.change[0], 3) : spm(x.change, 3))], ["Base", (x) => fixed(x.base)], ["Bumped", (x) => fixed(x.bumped)]], r.rows),
      h("h3", {}, "Change in implied vol at maturity (bp)"),
      lineChart({ label: "Implied volatility change at maturity", x: r.smile.K, xTitle: "Strike", xDigits: 1, digits: 1, zero: true, series: [{ name: "Change", cls: "s1", y: r.smile.shift }] })]),
    study("Sensitivity by spot and time", "LV price change for a 1-point bump in each cell, by PDE, so free of sampling noise.", "Compute the map", "map", () => ({}), (r) => {
      const label = (v) => fixed(v / scale, 0), total = r.z.flat().reduce((a, b) => a + b, 0);
      return [heatmap({ label: "One-touch sensitivity to local volatility", height: 320, digits: 3, unit: "price", z: r.z, x: { title: "Time (years)", edges: r.times, digits: 2 },
        y: { title: "Spot (% of today's)", labels: r.spots.slice(1).map((hi, j) => (hi >= r.open ? `over ${label(r.spots[j])}` : r.spots[j] <= 1.01 * scale ? `under ${label(hi)}` : `${label(r.spots[j])}–${label(hi)}`)) } }),
      note(`The cells add up to ${signed(total, 3)}. A positive cell means more local volatility there raises the price.`)];
    }),
    how("A bump adds volatility inside a box of spot and time. LV is repriced on the new surface, and LSV is recalibrated to it. Base and bumped runs share random numbers, so small changes are still visible above the noise.")];
}

function numerics() {
  const size = { paths: Math.min(params.paths, 20000) }, n = size.paths.toLocaleString("en-US");
  const main = live("numerics", (r) => [
    card("Sources of error", table([["Source", (x) => x[0]], ["Here", (x) => x[1]]], [
      ["Sampling, LSV − LV", `± ${fixed(1.96 * r.diff.at(-1)[1])}`], ["Feller ratio", r.feller > 1e6 ? "∞" : fixed(r.feller)], ["Time at zero variance", pct(r.zeroShare)], ["Extrapolated particles, worst", pct(r.extrapolated, 2)]]),
      note("Error bars cover sampling only. They leave out time-step error and bias in the leverage regression, which the studies below measure.")),
    ...r.warnings.map(warn),
    card("LV price against paths", lineChart({ label: "LV price convergence", x: r.counts, logX: true, xTitle: "Paths", points: true, series: [{ name: "Simulated", cls: "s1", y: firsts(r.lv), err: ci(r.lv) }, { name: "PDE", cls: "ink", dash: "3 3", y: r.counts.map(() => r.pde) }] }),
      h("h3", {}, "LSV − LV against paths"), lineChart({ label: "Price difference convergence", x: r.counts, logX: true, xTitle: "Paths", points: true, zero: true, series: [{ name: "LSV − LV", cls: "s2", y: firsts(r.diff), err: ci(r.diff) }] }))]);
  main.run();
  return [main.box,
    study("Time steps", `Uses ${n} paths at 25, 50, 100 and 200 steps.`, "Run the time-step study", "steps", () => size, (r) => {
      const x = r.map((s) => s.steps);
      return [h("h3", {}, "LV price"), lineChart({ label: "LV price against time steps", x, xTitle: "Time steps", xDigits: 0, points: true, series: [{ name: "Bridge", cls: "s1", y: firsts(r.map((s) => s.lvWeight)), err: ci(r.map((s) => s.lvWeight)) }, { name: "Discrete", cls: "s1", dash: "3 3", y: firsts(r.map((s) => s.lvDiscrete)) }] }),
        h("h3", {}, "LSV − LV"), lineChart({ label: "Price difference against time steps", x, xTitle: "Time steps", xDigits: 0, points: true, zero: true, series: [{ name: "Full-truncation Euler", cls: "s2", y: firsts(r.map((s) => s.euler.diff)), err: ci(r.map((s) => s.euler.diff)) }, { name: "QE", cls: "s3", y: firsts(r.map((s) => s.qe.diff)), err: ci(r.map((s) => s.qe.diff)) }] }),
        table([["Steps", (s) => String(s.steps)], ["Vanilla RMS, Euler (bp)", (s) => fixed(s.euler.rms, 1)], ["Vanilla RMS, QE (bp)", (s) => fixed(s.qe.rms, 1)]], r),
        note("Different step counts use different random numbers, so neighbouring points also differ by sampling noise.")];
    }),
    study("Calibration particles", `Prices on ${n} paths, with the calibration using 1,000 to 100,000 particles.`, "Run the particle study", "particles", () => size, (r) => {
      const x = r.map((s) => s.particles);
      return [h("h3", {}, "Vanilla error, LSV − LV (bp)"), lineChart({ label: "Vanilla error against particles", x, logX: true, xTitle: "Particles", digits: 1, points: true, zero: true, series: [{ name: "RMS", cls: "s2", y: r.map((s) => s.rms) }, { name: "Worst", cls: "neutral", dash: "3 3", y: r.map((s) => s.worst) }] }),
        h("h3", {}, "LSV − LV"), lineChart({ label: "Price difference against particles", x, logX: true, xTitle: "Particles", points: true, zero: true, series: [{ name: "LSV − LV", cls: "s2", y: firsts(r.map((s) => s.diff)), err: ci(r.map((s) => s.diff)) }] })];
    }),
    how("Spot follows a log-Euler step with volatility frozen over each step. Variance uses full truncation, where v may dip below zero but only its positive part is used, or Andersen's QE scheme, which keeps it positive.",
      "The PDE prices use Crank-Nicolson with a few implicit starting steps. They have no sampling noise.")];
}

function inputsPage() {
  const problem = h("p", { className: "card error", role: "alert", hidden: true }), root = h("div");
  const text = { kind: params.kind, scheme: params.scheme };
  const values = (from) => GROUPS.map(([title, fields], i) => h(i < 2 ? "div" : "details", { className: "card" }, h(i < 2 ? "h2" : "summary", {}, title),
    i === 0 ? choice("Barrier type", [["down", "Down"], ["up", "Up"]], from.kind, (v) => (text.kind = v)) : null,
    fields.map((f) => numberField({ ...f, value: from[f.id] }, () => {})),
    i === 2 ? choice("Variance scheme", [["euler", "Full-truncation Euler"], ["qe", "Andersen QE"]], from.scheme, (v) => (text.scheme = v)) : null));
  const fill = (from) => {
    Object.assign(text, { kind: from.kind, scheme: from.scheme });
    root.replaceChildren(...values(from));
  };
  const apply = () => {
    const v = read(FIELDS, root), bad = FIELDS.find((f) => root.querySelector(`#${f.id}`).getAttribute("aria-invalid") === "true");
    const message = bad ? `${bad.label} must be ${bad.whole ? "a whole number " : ""}between ${bad.min.toLocaleString("en-US")} and ${bad.max.toLocaleString("en-US")}.`
      : (text.kind === "down" ? v.level >= v.spot : v.level <= v.spot) ? `${text.kind === "down" ? "A down" : "An up"} barrier must be ${text.kind === "down" ? "below" : "above"} spot.`
        : v.sFloor > v.sCap ? "The volatility floor must not be above the cap." : "";
    problem.textContent = message;
    problem.hidden = !message;
    if (bad) root.querySelector(`#${bad.id}`).closest(".card").open = true;
    if (message) return problem.scrollIntoView({ block: "center" });
    params = { ...v, ...text };
    try {
      localStorage.setItem(STORE, JSON.stringify(params));
    } catch { /* storage is full or blocked: the settings still apply until the app closes */ }
    reset();
    location.hash = "#/knowledge/barrier-lab";
  };
  fill(params);
  return [root, problem, button("Apply", apply, "button primary full"), button("Reset to defaults", () => fill(DEFAULTS), "button full"),
    note("More paths and steps give tighter results but take longer and use more memory.")];
}

const PAGES = {
  overview: ["Overview", "The LV and LSV prices, and why they differ", overview],
  vanilla: ["Vanilla calibration", "Do the models agree on vanillas?", vanilla],
  barriers: ["Barrier prices", "One-touches at every level, and first-passage times", barriers],
  paths: ["Path explorer", "Follow one path through both models", paths],
  surviving: ["Surviving paths", "Volatility of paths that have not touched yet", surviving],
  contributions: ["Path contributions", "Which paths make the difference", contributions],
  sweeps: ["Parameter sweeps", "Correlation, vol of vol and mean reversion", sweeps],
  forward: ["Forward smiles", "Future smiles and how they move with spot", forward],
  bumps: ["Local vol bumps", "Where local volatility matters to the barrier", bumps],
  numerics: ["Numerical validation", "Convergence and sources of error", numerics],
};
const INPUTS = "#/knowledge/barrier-lab/inputs";
const arrow = () => html("span", '<svg viewBox="0 0 12 20" width="9" height="15" aria-hidden="true"><path d="m2 2 8 8-8 8" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');
const link = (href, title, text) => h("a", { className: "card row", href }, h("span", {}, h("strong", {}, title), h("small", {}, text)), arrow());

/* ---------- Entry point ---------- */

// Shows the menu, or one page, inside `root`. Returns the title for the header.
export function show(root, page) {
  if (page === "inputs") {
    root.replaceChildren(...inputsPage());
    return "Inputs";
  }
  const status = h("div", { className: "card" }), body = h("div");
  const attempt = async () => {
    const progress = working(status);
    status.hidden = false;
    status.firstChild.textContent = "Simulating Black-Scholes, LV and LSV…";
    baseProgress.clear();
    baseProgress.add(progress);
    try {
      const info = await runBase();
      if (PAGES[page]) {
        status.hidden = true;
        body.replaceChildren(...[page === "vanilla" ? null : notice(info), ...PAGES[page][2](info)].filter(Boolean));
      } else status.replaceWith(notice(info, true));
    } catch {
      reset();
      failed(status, attempt);
    }
  };
  if (PAGES[page]) root.replaceChildren(link(INPUTS, contract(), `${params.paths.toLocaleString("en-US")} paths. Tap to change the inputs.`), status, body);
  else {
    root.replaceChildren(link(INPUTS, contract(), `Vol of vol ${params.xi}, correlation ${params.rho}, ${params.paths.toLocaleString("en-US")} paths. Tap to change the inputs.`), status,
      ...Object.entries(PAGES).map(([slug, [title, text]]) => link(`#/knowledge/barrier-lab/${slug}`, title, text)),
      note("LV is local volatility. LSV is local stochastic volatility, calibrated to the same vanillas. The market here is a made-up example, not live data."));
  }
  attempt();
  return PAGES[page]?.[0] ?? "Barrier lab";
}
