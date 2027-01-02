// Screen for the American knock-in put. The calculations are in knockin.js and run in a worker.
import { button, h, numberField } from "../dom.js";
import { barList, fixed, heatmap, lineChart, signed, table, thumbnail } from "./plot.js";
import {
  CATEGORIES, MODEL_GROUPS, card, choice, ci, createClient, failed, firsts, formula, how, html, note, pager, panels, pct, pm, read, spm, tile, warn, working,
} from "./ui.js";

const GROUPS = [
  ["Payoff", [
    { id: "strike", label: "Put strike", value: 100, min: 1, max: 1e5, step: 5 },
    { id: "level", label: "Knock-in barrier", value: 70, min: 1, max: 1e5, step: 5 },
    { id: "lowStrike", label: "Low strike (0 = none)", value: 0, min: 0, max: 1e5, step: 5 },
    { id: "T", label: "Maturity (years)", value: 1, min: 0.1, max: 5, step: 0.25 },
    { id: "notional", label: "Notional", value: 100, min: 1, max: 1e9, step: 10 },
    { id: "gearing", label: "Gearing (%)", value: 100, min: 1, max: 1000, step: 10 },
    { id: "every", label: "Discrete: watch every (steps)", value: 1, min: 1, max: 250, step: 1, whole: true },
  ]],
  ["Market", [
    { id: "spot", label: "Spot", value: 100, min: 1, max: 1e5, step: 1 },
    { id: "r", label: "Interest rate (%)", value: 0, min: -10, max: 30, step: 0.5 },
    { id: "q", label: "Dividend yield (%)", value: 0, min: -10, max: 30, step: 0.5 },
    { id: "bsVol", label: "Black-Scholes vol (%)", value: 20, min: 1, max: 200, step: 1 },
  ]],
  ...MODEL_GROUPS.map(([title, fields]) => [title === "Heston variance" ? "LSV model (Heston)" : title, fields.filter((f) => f.id !== "every")]),
];
const FIELDS = GROUPS.flatMap(([, fields]) => fields);
const DEFAULTS = { mode: "weight", scheme: "euler", ...Object.fromEntries(FIELDS.map((f) => [f.id, f.value])) };
const STORE = "cj-ki-put", ID = "ki-", TITLE = "American KI put";
const NAMES = { A: "Both knocked in", B: "Neither knocked in", C: "LV only", D: "LSV only" };

let params = { ...DEFAULTS };
try {
  params = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE)) };
} catch { /* unreadable settings: use the defaults */ }
let base = null; // promise of the main calculation for the current inputs
const { ask, live, study, reset } = createClient(() => (base = null));

/* ---------- Inputs ---------- */

function inputs(priced) {
  const root = h("div"), problem = h("p", { className: "card error", role: "alert", hidden: true }), text = {};
  const fill = (from) => {
    Object.assign(text, { mode: from.mode, scheme: from.scheme });
    root.replaceChildren(...GROUPS.map(([title, fields], i) => h("details", { className: "card", open: i === 0 || i === 2 }, h("summary", {}, title),
      i === 0 ? choice("Barrier watched", [["weight", "Continuously"], ["discrete", "On monitoring dates"]], from.mode, (v) => (text.mode = v)) : null,
      fields.map((f) => numberField({ ...f, id: ID + f.id, value: from[f.id] }, () => {})),
      title === "Simulation" ? choice("Variance scheme", [["euler", "Full-truncation Euler"], ["qe", "Andersen QE"]], from.scheme, (v) => (text.scheme = v)) : null)));
  };
  const apply = () => {
    const v = read(FIELDS, root, ID), bad = FIELDS.find((f) => root.querySelector(`#${ID}${f.id}`).getAttribute("aria-invalid") === "true");
    const message = bad ? `${bad.label} must be ${bad.whole ? "a whole number " : ""}between ${bad.min.toLocaleString("en-US")} and ${bad.max.toLocaleString("en-US")}.`
      : v.level >= v.spot ? "The knock-in barrier must be below spot."
        : v.lowStrike >= v.strike ? "The low strike must be below the put strike."
          : v.sFloor > v.sCap ? "The volatility floor must not be above the cap." : "";
    problem.textContent = message;
    problem.hidden = !message;
    if (bad) root.querySelector(`#${ID}${bad.id}`).closest("details").open = true;
    if (message) return problem.scrollIntoView({ block: "center" });
    params = { ...v, ...text };
    try {
      localStorage.setItem(STORE, JSON.stringify(params));
    } catch { /* storage is full or blocked: the inputs still apply until the app closes */ }
    reset();
    scrollTo(0, 0);
    priced();
  };
  fill(params);
  return [root, problem, button("Price", apply, "button primary full"), h("div", { style: "margin:12px 0" }, button("Reset to defaults", () => fill(DEFAULTS), "button full"))];
}

/* ---------- Results ---------- */

const contract = () => `${params.lowStrike ? `${params.strike}/${params.lowStrike} put spread` : `${params.strike} put`}, knock-in at ${params.level}, ${params.T}y`;
const clear = ([m, se]) => Math.abs(m) >= 1.96 * se;

function headline(r) {
  const { diff, lv } = r.price;
  return [
    h("p", { className: "summary" }, `${contract()}. Values are for a notional of ${params.notional.toLocaleString("en-US")}.`),
    h("div", { className: "tiles" }, tile("LV price", lv), tile("LSV price", r.price.lsv)),
    h("div", { className: "card" }, h("div", { className: "label" }, "LSV − LV"), h("div", { className: "value" }, signed(diff[0]), h("small", {}, ` ± ${fixed(1.96 * diff[1])}`)),
      note(clear(diff) ? `LSV is ${diff[0] > 0 ? "more expensive" : "cheaper"}${lv[0] > 0 ? ` by ${fixed((100 * Math.abs(diff[0])) / lv[0], 1)}%` : ""}. Significant at 95% confidence.` : "Not distinguishable from zero at 95% confidence.", " Ranges are 95% intervals.")),
  ];
}

function breakdown(r) {
  const given = (price, knock) => (knock[0] > 0 ? fixed(price[0] / knock[0]) : "–"), row = (name, x, f = pm, g = spm) => [name, f(x.lv), f(x.lsv), g(x.diff)];
  const chance = ([m, se]) => `${pct(m)} ± ${pct(1.96 * se)}`, rebuilt = live("kiRebuild", (x) => table([["Gap, LSV − LV", (v) => v[0]], ["Value", (v) => v[1]]], [
    ["Simulated", spm(r.price.diff)], ["PDE, surviving-path vol", signed(x.projected)], ["Gamma along LSV paths", spm(x.flow)]]));
  if (params.mode === "weight") rebuilt.run();
  return [
    r.vanillas.flagged ? warn(`Some vanillas differ between the models by more than both ${params.tol} bp and three standard errors, so part of the gap may be calibration error. Try more paths.`) : null,
    ...r.warnings.map(warn),
    card("What makes up the price", table([["", (x) => x[0]], ["LV", (x) => x[1]], ["LSV", (x) => x[2]], ["LSV − LV", (x) => x[3]]], [
      row("American KI put", r.price), row("KI at maturity only", r.maturity), row("Put, no barrier", r.vanilla),
      row("Chance of knock-in", r.knock, chance, ([m, se]) => `${signed(100 * m, 1)} ± ${fixed(196 * se, 1)} pts`),
      ["Chance of a payout", chance(r.pays[0]), chance(r.pays[1]), ""],
      ["Average payout if in", given(r.price.lv, r.knock.lv), given(r.price.lsv, r.knock.lsv), ""]]),
    note("The put with no barrier and the put that knocks in only at maturity depend on the final spot alone. LV and LSV share that distribution, so those two rows should match apart from noise. The American barrier row depends on the path.")),
    card("Checks", table([["Price", (x) => x[0]], ["Value", (x) => x[1]]], [
      ...(r.pde === undefined ? [] : [["LV by PDE", fixed(r.pde)]]), ["LV simulated", pm(r.price.lv)], [`Black-Scholes at ${params.bsVol}%`, fixed(r.bs)], ["No-barrier put by PDE", fixed(r.vanilla.pde)]]),
    params.mode === "weight" ? h("div", { style: "margin-top:16px" }, rebuilt.box) : null,
    params.mode === "weight" ? note("The last two rows rebuild the gap without comparing individual LV and LSV paths.") : note("PDE checks of the barrier price assume continuous monitoring, so they are not shown here.")),
    card("Gap by barrier level", lineChart({ label: "LSV minus LV by knock-in barrier", x: r.ladder.map((b) => b.level), xTitle: "Knock-in barrier", xDigits: 0, digits: 3, points: true, zero: true, vline: { x: params.level },
      series: [{ name: "LSV − LV", cls: "s2", y: firsts(r.ladder.map((b) => b.diff)), err: ci(r.ladder.map((b) => b.diff)) }] }),
    table([["Barrier", (b) => String(b.level)], ["LV", (b) => fixed(b.lv[0])], ["LSV", (b) => fixed(b.lsv[0])], ["LSV − LV", (b) => spm(b.diff)]], r.ladder)),
  ];
}

function pathAnalysis() {
  const terminal = live("kiTerminal", (r) => {
    const used = r.x.map((_, j) => Number.isFinite(r.lv.chance[j]) && Number.isFinite(r.lsv.chance[j])), from = Math.max(0, used.indexOf(true)), to = used.lastIndexOf(true) + 1, cut = (a) => a.slice(from, to), x = cut(r.x);
    return [
      card("Chance of knock-in, by final spot", lineChart({ label: "Chance of having knocked in given final spot", x, xTitle: "Final spot", xDigits: 1, digits: 3, zero: true, height: 240, vline: { x: params.strike }, series: [
        { name: "LV", cls: "s1", y: cut(r.lv.chance), err: cut(r.lv.error).map((e) => 1.96 * e) }, { name: "LSV", cls: "s2", y: cut(r.lsv.chance), err: cut(r.lsv.error).map((e) => 1.96 * e) }] }),
      note(`This is where the price gap comes from. Both models finish at each spot equally often, so they can only differ in how many of those paths touched the barrier and recovered. The dotted line is the strike, ${params.strike}. Only paths finishing below it pay.`)),
      card("Price gap by final spot", barList(r.bars.map((b) => ({ label: `${fixed(b.lo, 0)}–${fixed(b.hi, 0)}`, value: b.value, err: 1.96 * b.se }))), note(`The bars add up to ${signed(r.bars.reduce((s, b) => s + b.value, 0))}, the LSV − LV gap. Orange raises the LSV price, blue lowers it.`)),
      card("Where knocked-in paths finish", lineChart({ label: "Final spot of knocked-in paths", x, xTitle: "Final spot", xDigits: 1, digits: 4, zero: true, vline: { x: params.strike }, series: [{ name: "LV", cls: "s1", y: cut(r.lv.density) }, { name: "LSV", cls: "s2", y: cut(r.lsv.density) }] }),
        note("Paths to the right of the strike knocked in but recovered, so they pay nothing.")),
    ];
  });
  const time = live("kiTime", (r) => [barList(r.map((b) => ({ label: `${fixed(b.lo)}–${fixed(b.hi)}`, value: b.value, err: 1.96 * b.se }))),
    table([["Knocked in (years)", (b) => `${fixed(b.lo)}–${fixed(b.hi)}`], ["LV: share", (b) => pct(b.lv.share)], ["LSV: share", (b) => pct(b.lsv.share)], ["LV: average payout", (b) => fixed(b.lv.payoff)], ["LSV: average payout", (b) => fixed(b.lsv.payoff)]], r),
    note("An early knock-in leaves more time to recover, or to fall further.")]);
  const categories = live("kiCategories", (rows) => [table([["Pairs", (x) => NAMES[x.category]], ["Share", (x) => pct(x.share)], ["Effect on LSV − LV", (x) => (x.category === "B" ? "0" : spm([x.contribution, x.se]))]], rows),
    note("Pairs that both knock in can still differ, because the two paths finish at different spots.")]);

  const pick = { show: "lower", position: 1 }, dt = params.T / params.steps;
  const go = (position) => pair.run({ ...Object.assign(pick, { position }) });
  const pair = live("kiPair", (r) => {
    if (!r.count) return note("No pairs like this.");
    const [start, end] = r.window, [a, b] = r.pays, hits = [r.lv.hit, r.lsv.hit].filter((x) => x !== null), windows = [{ from: start * dt, to: end * dt, cls: "parting" }];
    const avg = (d) => d.vol.slice(start, end).reduce((s, v) => s + v, 0) / Math.max(1, end - start), when = (d) => (d.hit === null ? "never knocked in" : `knocked in at ${fixed(d.hit * dt)}y`);
    return [pager(r.count, r.position, go),
      table([["Model", (x) => x[0]], ["Pays", (x) => fixed(x[2])], ["Final spot", (x) => fixed(x[1].spot.at(-1))], ["Lowest spot", (x) => fixed(x[1].extreme.at(-1))], ["Knocked in", (x) => (x[1].hit === null ? "Never" : `${fixed(x[1].hit * dt)}y`)]], [["LV", r.lv, a], ["LSV", r.lsv, b]]),
      note(`LV ${when(r.lv)}; LSV ${when(r.lsv)}. This pair ${Math.abs(b - a) < 0.005 ? "pays the same in both models" : `${b > a ? "raises" : "lowers"} the LSV price relative to LV`}.`,
        end > start ? ` From t = ${fixed(start * dt)} to ${fixed(end * dt)} (amber), where the paths ${hits.length ? "part before the first knock-in" : "part before maturity"}, volatility averaged ${pct(avg(r.lv))} in LV and ${pct(avg(r.lsv))} in LSV.` : ""),
      ...panels([{ name: "LV", cls: "s1", d: r.lv }, { name: "LSV", cls: "s2", d: r.lsv }], { windows, dt, level: params.level, strike: params.strike })];
  });
  const split = { which: "lsv", name: "" };
  const buckets = live("kiBuckets", (r) => {
    split.name = r.name;
    return [choice("Characteristic", r.names.map((n) => [n, n]), r.name, (v) => {
      split.name = v;
      buckets.run({ ...split });
    }),
    ...(r.rows ? [barList(r.rows.map((x) => ({ label: `${fixed(x.lo, 1)} to ${fixed(x.hi, 1)}`, value: x.contribution, err: 1.96 * x.se }))), note("Equal-sized buckets. Each bar is that group's share of LSV − LV.")] : [note("This characteristic barely varies here, so there is nothing to split.")]),
    h("h3", {}, "Largest contributors"), table([["Effect", (x) => spm([x.contribution, x.se])], ["Range", (x) => `${fixed(x.lo, 1)} to ${fixed(x.hi, 1)}`], ["Characteristic", (x) => x.name]], r.ranked)];
  });
  terminal.run();
  time.run();
  categories.run();
  go(1);
  buckets.run({ ...split });
  return [
    h("h2", { className: "section" }, "Path analysis"), terminal.box,
    card("Price gap by knock-in date (years)", time.box),
    card("Which pairs of paths differ", note("Each LV path is paired with an LSV path that gets the same spot shocks. Another pairing would change this split but not the prices."), categories.box),
    card("Look at one pair", choice("Show", [["lower", "Pairs that lower the LSV price most"], ["higher", "Pairs that raise the LSV price most"], ...Object.keys(CATEGORIES).map((k) => [k, NAMES[k]])], pick.show, (v) => {
      pick.show = v;
      go(1);
    }), pair.box),
    card("By path characteristic", choice("Measured on", [["lsv", "LSV path"], ["lv", "LV path"]], split.which, (v) => {
      split.which = v;
      buckets.run({ ...split });
    }), buckets.box),
  ];
}

const SWEEPS = [["xi", "Vol of vol", [0, 0.1, 0.2, 0.3, 0.5, 0.7, 1]], ["rho", "Correlation", [-0.9, -0.7, -0.5, -0.3, 0, 0.3]], ["kappa", "Mean reversion", [0.5, 1, 2, 4, 8]]];
function sweeps() {
  const size = { paths: Math.min(params.paths, 20000), steps: Math.min(params.steps, 126) };
  return [h("h2", { className: "section" }, "LSV parameters"),
    h("p", { className: "card" }, "LSV is recalibrated at every point, so vanillas stay put and only the barrier price moves. LV does not depend on these parameters."),
    ...SWEEPS.map(([field, title, values]) => study(title, null, `Run ${title.toLowerCase()} sweep`, "kiSweep", () => ({ ...size, points: values.map((v) => ({ [field]: v })) }), ({ rows, knock }) => {
      const bad = rows.filter((r) => r.flagged);
      return [
        h("h3", {}, "LSV − LV, 95% paired interval"), lineChart({ label: `Price gap against ${title.toLowerCase()}`, x: values, xTitle: title, digits: 3, points: true, zero: true, series: [{ name: "LSV − LV", cls: "s2", y: firsts(rows.map((r) => r.diff)), err: ci(rows.map((r) => r.diff)) }] }),
        h("h3", {}, "Chance of knock-in (%)"), lineChart({ label: `Knock-in chance against ${title.toLowerCase()}`, x: values, xTitle: title, points: true, series: [{ name: "LSV", cls: "s2", y: rows.map((r) => 100 * r.knock) }, { name: "LV", cls: "s1", dash: "3 3", y: rows.map(() => 100 * knock) }] }),
        bad.length ? note(`Some vanillas are off by more than both ${params.tol} bp and three standard errors at ${title.toLowerCase()} ${bad.map((r) => r[field]).join(", ")}. Part of the gap there may be calibration error.`) : null,
        table([[title, (r) => String(r[field])], ["LSV", (r) => pm(r.lsv)], ["LSV − LV", (r) => spm(r.diff)], ["Feller ratio", (r) => (r.feller > 1e6 ? "∞" : fixed(r.feller))]], rows)];
    }))];
}

/* ---------- Grids ---------- */

const XIS = Array.from({ length: 14 }, (_, i) => i / 10), RHOS = Array.from({ length: 10 }, (_, i) => -i / 10);
const percent = (v) => `${fixed(100 * v, 0)}%`, years = (T) => (T < 0.999 && Math.abs(12 * T - Math.round(12 * T)) < 1e-9 ? `${Math.round(12 * T)}M` : `${Number(T.toFixed(2))}Y`);
// Too few time steps a year bias the gap when vol of vol is high.
const QUALITY = { fine: [20000, 252], standard: [10000, 252], quick: [10000, 100] };
let quality = "standard";
const nearest = (list, v) => list.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(list[best] - v) ? i : best), 0);
const withOwn = (list, own) => (list.some((v) => Math.abs(v - own) < 1e-9) ? list : [...list, own]).sort((a, b) => a - b);

function grids() {
  const { spot } = params, maturities = withOwn([0.25, 0.5, 1, 2], params.T), levels = withOwn([50, 60, 70, 80, 90].map((v) => (v * spot) / 100), params.level);
  const getArgs = () => {
    const [paths, perYear] = QUALITY[quality], args = { params, maturities, levels, paths, stepsPerYear: Math.min(perYear, 504 / maturities.at(-1)) };
    return points.map((point) => ({ ...args, point }));
  };
  // With no vol of vol the correlation has no effect, so that row needs one point only.
  const points = XIS.flatMap((xi) => (xi ? RHOS : [params.rho]).map((rho) => ({ xi, rho }))), at = (i, j) => (j ? 1 + (j - 1) * RHOS.length + i : 0);
  const barrierName = (l) => `${Number(((100 * l) / spot).toFixed(1))}%`, pick = { m: maturities.indexOf(params.T), b: levels.indexOf(params.level), i: nearest(RHOS, params.rho), j: nearest(XIS, params.xi) };
  const UNIT = "% of notional", x = { title: "Correlation (%)", labels: RHOS.map((r) => fixed(100 * r, 0)), count: 10 }, y = { title: "Vol of vol", labels: XIS.map((v) => fixed(v, 1)) };

  const draw = (results, [{ paths, stepsPerYear }]) => {
    const cells = (m, b) => RHOS.map((_, i) => XIS.map((_, j) => results[at(i, j)].diff[m][b])), part = (c, f) => c.map((col) => col.map(f));
    // At least 0.05 at full colour, so that gaps too small to show stay pale.
    const chart = (c, spec) => heatmap({ unit: UNIT, top: Math.max(0.05, ...c.flat().map((v) => Math.abs(v[0]))), z: part(c, (v) => v[0]), interval: part(c, (v) => 1.96 * v[1]), text: part(c, (v) => signed(v[0]).replace(/([+−])0\./, "$1.")), ...spec });
    const top = Math.max(...results.flatMap((r) => r.diff.flat().map((v) => Math.abs(v[0])))), big = h("div"), other = h("div"), buttons = [];
    const main = () => {
      const c = cells(pick.m, pick.b), name = `${years(maturities[pick.m])}, barrier ${barrierName(levels[pick.b])}`;
      buttons.forEach(([node, m, b]) => node.setAttribute("aria-pressed", m === pick.m && b === pick.b));
      big.replaceChildren(h("h3", {}, name), chart(c, { label: `LSV minus LV by vol of vol and correlation, ${name}`, x, y, height: 400 }),
        h("details", {}, h("summary", {}, "Table with 95% intervals"), table([["Vol of vol", (j) => fixed(XIS[j], 1)], ...RHOS.map((r, i) => [`ρ ${percent(r)}`, (j) => spm(c[i][j])])], XIS.map((_, j) => j))));
    };
    const across = () => {
      const c = maturities.map((_, m) => levels.map((_, b) => results[at(pick.i, pick.j)].diff[m][b]));
      other.replaceChildren(chart(c, { label: "LSV minus LV by maturity and barrier", x: { title: "Maturity", labels: maturities.map(years) }, y: { title: "Knock-in barrier", labels: levels.map(barrierName) }, height: 50 + 32 * levels.length }));
    };
    const small = h("div", { className: "thumbs", style: `grid-template-columns:44px repeat(${maturities.length}, 1fr)` }, h("span"), maturities.map((T) => h("span", {}, years(T))),
      levels.flatMap((l, b) => [h("span", {}, barrierName(l)), ...maturities.map((T, m) => {
        const node = h("button", { type: "button", "aria-label": `${years(T)}, barrier ${barrierName(l)}`, onclick: () => {
          Object.assign(pick, { m, b });
          main();
        } }, thumbnail(part(cells(m, b), (v) => v[0]), top));
        buttons.push([node, m, b]);
        return node;
      })]));
    const off = points.filter((_, k) => results[k].flagged > 2);
    main();
    across();
    const selectOf = (label, list, key, name) => choice(label, list.map((v, i) => [i, name(v)]), pick[key], (v) => {
      pick[key] = Number(v);
      across();
    });
    return [big, note("Bold values differ from zero at 95% confidence. Orange-red means LSV is more expensive, blue means cheaper.", ` ${paths.toLocaleString("en-US")} paths, ${fixed(stepsPerYear, 0)} steps a year.`, " All cells use the same random numbers, so a whole patch can be off in the same direction. Change the random seed and run again to check."),
      off.length ? note(`At ${off.length} of ${points.length} points, several vanillas are off by more than both ${params.tol} bp and three standard errors, from vol of vol ${fixed(Math.min(...off.map((p) => p.xi)), 1)} up. Treat those cells with more caution.`) : null,
      h("h3", {}, "Every maturity and barrier"), note("Tap one to open it above. Axes are the same, and all share one colour scale, so stronger colour means a larger gap."), small,
      h("h3", {}, "Maturity against barrier"), h("div", { className: "inline" }, selectOf("Vol of vol", XIS, "j", (v) => fixed(v, 1)), selectOf("Correlation", RHOS, "i", percent)), other];
  };
  const box = study("Vol of vol and correlation grids", `LSV − LV for an American KI put struck at 100% of spot, in % of notional${params.gearing === 100 ? "" : ` with ${params.gearing}% gearing`}. One run fills every grid and can take a few minutes, so keep the app open. The strikes, notional, paths and time steps above are not used here.`,
    "Run grids", "kiGrid", getArgs, draw);
  box.insertBefore(choice("Accuracy", [["quick", "Quick: 10,000 paths, 100 steps a year"], ["standard", "Standard: 10,000 paths, 252 steps a year"], ["fine", "Fine: 20,000 paths, 252 steps a year"]], quality, (v) => (quality = v)), box.querySelector("button"));
  return box;
}

const explain = () => how("<strong>American</strong> here means the barrier can be hit at any time. The put itself pays only at maturity:",
  formula("notional × gearing × [ max(K − S<sub>T</sub>, 0) − max(K<sub>low</sub> − S<sub>T</sub>, 0) ] / S<sub>0</sub>"), "if spot has ever traded at or below the barrier, and zero otherwise.",
  "A knock-in put plus the matching knock-out put equals a put with no barrier. LV and LSV agree on that put, so the knock-in gap is exactly minus the knock-out gap.",
  html("ul", `<li><strong>Same finish, different journey.</strong> Both models finish at each spot equally often. The gap comes only from how many of those paths visited the barrier on the way.</li>
    <li><strong>Vol of vol</strong> makes high-volatility spells cluster, which changes how often a path touches and then recovers.</li>
    <li><strong>Correlation</strong> decides what volatility does after a touch. When it is negative, volatility tends to rise as spot falls and ease as it recovers.</li></ul>`),
  "The grids price every maturity and barrier from the same paths. Payoffs that depend only on the final spot have no true LSV − LV gap, so any gap they show is noise, and the grids use it to correct the barrier gap. The result is more precise than the main price, and can differ from it within the intervals.",
  "With continuous monitoring, each step uses a Brownian bridge for the chance that spot crossed between two dates. Path-by-path views use one yes/no draw per step instead, so their totals differ slightly from the price.");

// Shows the page inside `root` and returns the title for the header.
export function show(root) {
  const top = h("div"), rest = h("div");
  const price = async () => {
    const status = h("div", { className: "card" }), progress = working(status);
    top.replaceChildren(status);
    rest.replaceChildren();
    status.firstChild.textContent = "Simulating LV and LSV…";
    const mine = (base ??= ask("kiBase", params, (f) => progress(f)));
    try {
      const r = await mine;
      if (base !== mine) return; // the inputs changed meanwhile
      top.replaceChildren(...headline(r));
      rest.replaceChildren(...[...breakdown(r), ...pathAnalysis(), ...sweeps(), grids(), explain()].filter(Boolean));
    } catch (error) {
      if (base && base !== mine) return; // base is empty after the worker crashed
      reset();
      failed(status, error, price);
    }
  };
  root.replaceChildren(top, ...inputs(price), rest);
  price();
  return TITLE;
}
