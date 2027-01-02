// Runs the engine off the main thread. Each message {id, job, args} gets progress messages and one answer.
import * as E from "./engine.js";
import * as A from "./analysis.js";
import * as K from "./knockin.js";

const DOWN = [60, 70, 75, 80, 85, 90, 95], UP = [105, 110, 115, 120, 130];
let c = null; // settings and simulated paths shared by every page
let memo = {};
const once = (key, make) => (memo[key] ??= make());

let grid = null; // knock-in grids: prices one Heston set at every maturity and barrier

function settings(p) {
  const pct = (v) => v / 100;
  return {
    market: { spot: p.spot, r: pct(p.r), q: pct(p.q) },
    surface: { level: pct(p.sLevel), slope: p.sSlope, ref: p.sRef, floor: pct(p.sFloor), cap: pct(p.sCap) },
    heston: { v0: p.v0, theta: p.theta, kappa: p.kappa, xi: p.xi, rho: p.rho },
    cfg: { T: p.T, steps: p.steps, paths: p.paths, seed: p.seed, scheme: p.scheme, bandwidth: p.bandwidth, minEff: 100, every: p.every },
    barrier: { kind: p.kind, level: p.level }, payout: p.payout, bsVol: pct(p.bsVol), tol: p.tol,
  };
}
const scaleOf = () => c.payout * Math.exp(-c.market.r * c.cfg.T);
const pairs = (mode) => once("pairs" + mode, () => new A.Pairs(c.lv, c.lsv, c.barrier, mode));
const survivors = (weighting) => once("surv" + weighting, () => A.survivorAnalysis(c.lsv, c.barrier, c.payout, weighting));
const study = (paths, steps) => ({ ...c.cfg, paths, steps, every: 1 });
const thin = (n, count) => E.unique(E.linspace(0, n, Math.min(count, n + 1)).map(E.rint));

function histogram(values, edges, weight = () => 1) {
  const out = new Array(edges.length - 1).fill(0), lo = edges[0], w = edges[1] - lo;
  let total = 0;
  for (let p = 0; p < values.length; p++) {
    const k = weight(p), j = Math.floor((values[p] - lo) / w);
    total += k;
    if (j >= 0 && j < out.length) out[j] += k;
  }
  return out.map((v) => v / Math.max(total, 1e-9) / w);
}
const middles = (edges) => edges.slice(1).map((e, j) => (e + edges[j]) / 2);

function vanillaView(lv, lsv, report) {
  const { cfg } = lsv, last = Math.max(...Object.keys(lv.snaps).map(Number));
  const a = lv.snaps[last].map(Math.exp), b = lsv.snaps[last].map(Math.exp), s = E.sortedCopy(a);
  const edges = E.linspace(E.quantile(s, 0.0005), E.quantile(s, 0.9995), 61);
  const steps = thin(cfg.steps - 1, 40).slice(1), spots = E.linspace(50, 150, 41).map((v) => (v * c.market.spot) / 100);
  return {
    ...report, warnings: lsv.condVar.warnings(),
    density: { x: middles(edges), lv: histogram(a, edges), lsv: histogram(b, edges) },
    leverage: {
      x: steps.map((i) => i * E.dtOf(cfg)), y: spots,
      z: steps.map((i) => spots.map((v) => (lsv.condVar.trusts(i, Math.log(v)) ? E.leverage(lsv, i, Math.log(v)) : NaN))),
    },
  };
}

// Splits diff(p) by one path characteristic, and ranks the largest buckets across all of them.
function bucketView(all, diff, name) {
  const names = Object.keys(all), chosen = names.includes(name) ? name : names[0];
  const ranked = names.flatMap((k) => (A.bucketContributions(all[k], diff, 5) ?? []).map((r) => ({ ...r, name: k })));
  ranked.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  return { names, name: chosen, rows: A.bucketContributions(all[chosen], diff, 10), ranked: ranked.slice(0, 10) };
}

const jobs = {
  base(p, progress) {
    memo = {};
    c = settings(p);
    const { market, surface, heston, cfg, barrier } = c, k = market.spot / 100;
    const ladder = [...DOWN.map((l) => ({ kind: "down", level: l * k })), ...UP.map((l) => ({ kind: "up", level: l * k }))];
    c.barriers = Object.values(Object.fromEntries([...ladder, barrier].map((b) => [E.keyOf(b), b])))
      .filter((b) => E.distance(b, Math.log(market.spot)) > 0)
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.level - b.level);
    const common = { market, surface, cfg, barriers: c.barriers, snapSteps: E.snapSteps(cfg) };
    const store = Math.min(cfg.paths, 20_000, Math.floor(5e6 / (cfg.steps + 1)));
    const condVar = E.calibrate(market, surface, heston, cfg);
    progress(0.2);
    c.bs = E.simulate({ model: "bs", flatVol: c.bsVol, ...common });
    progress(0.4);
    c.lv = E.simulate({ model: "lv", store, ...common });
    progress(0.65);
    c.lsv = E.simulate({ model: "lsv", store, heston, condVar, ...common });
    progress(0.9);
    c.report = E.calibrationReport(c.lv, c.lsv, barrier.level, c.tol);
    return { rms: c.report.rms, worst: c.report.worst, flags: c.report.flags, stored: store, barriers: c.barriers };
  },

  overview() {
    const s = survivors("weight"), diff = E.gap(c.lsv, c.lv, c.barrier, "weight", c.payout);
    return {
      lv: E.price(c.lv, c.barrier, "weight", c.payout), lsv: E.price(c.lsv, c.barrier, "weight", c.payout), diff,
      pde: s.lvPrice, projected: s.projected - s.lvPrice, flow: s.total,
    };
  },

  vanilla: () => vanillaView(c.lv, c.lsv, c.report),
  vanilla2y(_, progress) {
    const { market, surface, heston, cfg } = c;
    const long = { ...study(cfg.paths, E.rint((2 * cfg.steps) / cfg.T)), T: 2 }, common = { market, surface, cfg: long, snapSteps: E.snapSteps(long) };
    const condVar = E.calibrate(market, surface, heston, long);
    progress(0.4);
    const lv = E.simulate({ model: "lv", ...common });
    progress(0.6);
    const lsv = E.simulate({ model: "lsv", heston, condVar, ...common });
    progress(0.9);
    return vanillaView(lv, lsv, E.calibrationReport(lv, lsv, c.barrier.level, c.tol));
  },

  barriers: ({ mode }) => once("barriers" + mode, () => A.barrierRows(c, c.cfg, c, c.barriers, mode)),
  passage({ barrier, mode }) {
    const { steps, T } = c.cfg, dt = E.dtOf(c.cfg), at = thin(steps, 126), edges = thin(steps, 25);
    const cdf = (run) => run.trackers[E.keyOf(barrier)].cdf[mode];
    const density = (run) => edges.slice(1).map((e, j) => (cdf(run)[e] - cdf(run)[edges[j]]) / ((e - edges[j]) * dt));
    return {
      T, t: at.map((i) => i * dt), lv: at.map((i) => cdf(c.lv)[i]), lsv: at.map((i) => cdf(c.lsv)[i]),
      bs: at.map((i) => E.analyticHit(barrier, c.market.spot, c.bsVol, i * dt, c.market.r, c.market.q)),
      mid: middles(edges).map((i) => i * dt), lvDensity: density(c.lv), lsvDensity: density(c.lsv),
    };
  },

  pairs({ mode }) {
    const s = pairs(mode), count = { A: 0, B: 0, C: 0, D: 0 }, dots = [];
    for (const k of s.category) count[k]++;
    for (let p = 0; p < Math.min(1200, s.m); p++) dots.push([Math.exp(c.lv.x.at(-1)[p]), Math.exp(c.lsv.x.at(-1)[p]), s.category[p]]);
    return { m: s.m, count, dots };
  },
  pair({ mode, category, closest, position }) {
    const s = pairs(mode), items = once(`members${mode}${category}${closest}`, () => s.members(category, closest));
    if (!items.length) return { count: 0 };
    const at = Math.min(items.length, Math.max(1, position)), p = items[at - 1];
    return { count: items.length, position: at, index: p, lv: s.detail(p, "lv"), lsv: s.detail(p, "lsv"), window: s.divergence(p) };
  },
  similar({ mode, which, tolerance, position }) {
    const s = pairs(mode), items = once(`similar${mode}${which}${tolerance}`, () => s.similarTerminal(which, tolerance / 100));
    if (!items.length) return { count: 0 };
    const at = Math.min(items.length, Math.max(1, position)), [i, j] = items[at - 1];
    return { count: items.length, position: at, index: [i, j], touched: s.detail(i, which), clean: s.detail(j, which) };
  },

  survivors: ({ weighting }) => survivors(weighting),
  near({ step, width, weighting }) {
    const { vols, weights, local } = A.nearBarrier(c.lsv, c.barrier, step, width / 100, weighting);
    if (vols.length < 50) return { n: vols.length };
    const edges = E.linspace(0, 100 * E.quantile(E.sortedCopy(vols), 0.995), 31), v = vols.map((s) => 100 * s);
    return {
      n: vols.length, surviving: weights.reduce((a, b) => a + b, 0), local, x: middles(edges),
      all: histogram(v, edges), alive: histogram(v, edges, (p) => weights[p]), touched: histogram(v, edges, (p) => 1 - weights[p]),
    };
  },

  contributions({ mode }) {
    const table = mode === "weight" ? A.weightedTable(c.lv, c.lsv, c.barrier, scaleOf()) : pairs(mode).table(scaleOf());
    return { ...table, times: A.touchTimes(c.lv, c.lsv, c.barrier, mode, scaleOf()) };
  },
  buckets({ mode, which, name }) {
    const touch = mode === "weight" ? "sampled" : mode;
    const all = once(`features${which}${touch}`, () => A.features(c[which], c.barrier, c[which].trackers[E.keyOf(c.barrier)][touch]));
    return bucketView(all, A.difference(c.lsv, c.lv, c.barrier, mode, c.payout), name);
  },

  sweep: ({ points, paths, steps }, progress) => A.sweep(c, study(paths, steps), points.map((p) => ({ ...c.heston, ...p })), progress),

  forward({ t, spot, tenor, aliveOnly }, progress) {
    const { lv, lsv, barrier, cfg } = c, n = 20_000, step = Math.min(cfg.steps - 1, Math.max(1, E.stepAt(cfg, t)));
    const length = Math.max(1, Math.min(E.stepAt(cfg, tenor), cfg.steps - step));
    const { states, radius } = A.varianceStates(lsv, barrier, step, spot, aliveOnly);
    if (states.length < 30) return { empty: true };
    const smiles = [A.forwardSmile(lv, barrier, step, spot, length, n, null, "LV")];
    [[null, "LSV, all states"], [0, "LSV, low variance"], [1, "LSV, middle variance"], [2, "LSV, high variance"]].forEach(([tercile, label], k) => {
      smiles.push(A.forwardSmile(lsv, barrier, step, spot, length, n, A.sampleStates(states, tercile, n), label));
      progress((k + 2) / 8);
    });
    const middle = E.quantile(states, 0.5), moves = A.spotVolDynamics(lv, barrier, step, spot, length, n);
    progress(0.8);
    moves.push(...A.spotVolDynamics(lsv, barrier, step, spot, length, n, middle));
    return { smiles, moves, radius, middle };
  },

  bump: ({ region, size, paths }, progress) =>
    A.bumpStudy(c, study(Math.min(c.cfg.paths, paths), c.cfg.steps), { ...region, size: size / 100 }, progress),
  map(_, progress) {
    const k = c.market.spot / 100, { kind, level } = c.barrier, all = [1, 60, 65, 70, 75, 80, 85, 90, 95, 100, 105, 110, 115, 120, 125, 130, 140, 1e4];
    const cells = all.slice(1).map((hi, j) => [all[j] * k, hi * k]).filter(([lo, hi]) => (kind === "down" ? hi > level : lo < level));
    const spots = [...cells.map(([lo]) => lo), cells.at(-1)[1]], times = E.linspace(0, c.cfg.T, 9), ends = [...times.slice(0, 8), c.cfg.T + 1e-9];
    return { z: A.sensitivityMap(c, c.cfg.T, 126, spots, ends, progress), times, spots, open: 1e4 * k };
  },

  /* Knock-in put. These jobs run in a worker of their own, where c also holds the payoff terms. */
  kiBase(p, progress) {
    memo = {};
    c = settings({ ...p, kind: "down", payout: 0 });
    c.mode = p.mode;
    c.terms = { strike: p.strike, lowStrike: p.lowStrike, unit: (p.notional * p.gearing) / 100 / p.spot };
    K.simulateBoth(c, progress);
    return K.summary(c);
  },
  kiRebuild: () => K.rebuild(c),
  kiTerminal: () => K.byTerminal(c),
  kiTime: () => K.byTime(c),
  kiCategories: () => K.pairPayoffs(c, pairs(K.definite(c.mode))).rows,
  kiPair({ show, position }) {
    const s = pairs(K.definite(c.mode)), { value } = once("payoffs", () => K.pairPayoffs(c, s));
    const items = once("ki" + show, () => {
      const sign = { lower: 1, higher: -1 }[show], gap = (p) => sign * (value[1][p] - value[0][p]);
      if (!sign) return s.members(show);
      return Array.from({ length: s.m }, (_, p) => p).filter((p) => gap(p) < 0).sort((a, b) => gap(a) - gap(b));
    });
    if (!items.length) return { count: 0 };
    const at = Math.min(items.length, Math.max(1, position)), p = items[at - 1];
    return { count: items.length, position: at, pays: [value[0][p], value[1][p]], lv: s.detail(p, "lv"), lsv: s.detail(p, "lsv"), window: s.divergence(p) };
  },
  kiBuckets({ which, name }) {
    const s = pairs(K.definite(c.mode)), { value } = once("payoffs", () => K.pairPayoffs(c, s));
    return bucketView(once("kiFeatures" + which, () => A.features(c[which], c.barrier, s.hit[which])), (p) => value[1][p] - value[0][p], name);
  },
  kiSweep: ({ points, paths, steps }, progress) => K.sweepModel(c, { ...study(paths, steps), every: Math.max(1, E.rint((c.cfg.every * steps) / c.cfg.steps)) }, points, progress),
  // Runs in several workers at once, each with its own copy of the LV paths.
  kiGrid({ params: p, maturities, levels, stepsPerYear, paths, point }) {
    grid ??= (() => {
      const s = settings({ ...p, kind: "down", payout: 0 }), T = Math.max(...maturities), steps = Math.max(1, E.rint(T * stepsPerYear));
      const every = Math.max(1, E.rint((p.every * p.T * stepsPerYear) / p.steps)); // keeps the time between monitoring dates
      // At-the-money strike, in % of notional
      const terms = { strike: p.spot, lowStrike: 0, unit: p.gearing / p.spot };
      return { heston: s.heston, price: K.gapGrid({ ...s, mode: p.mode, terms }, { ...s.cfg, T, steps, paths, every }, maturities, levels.map((level) => ({ kind: "down", level }))) };
    })();
    return grid.price({ ...grid.heston, ...point });
  },

  numerics() {
    const { paths } = c.cfg, a = E.payoff(c.lv, c.barrier, "weight", c.payout), d = A.difference(c.lsv, c.lv, c.barrier, "weight", c.payout);
    const counts = E.unique(E.linspace(Math.log(500), Math.log(paths), 10).map((v) => Math.round(Math.exp(v))));
    return {
      counts, lv: counts.map((n) => E.estimateOf(n, a)), diff: counts.map((n) => E.estimateOf(n, d)),
      pde: E.lvOneTouch(c.market, c.surface, c.barrier, c.cfg.T, c.cfg.steps, c.payout),
      feller: E.feller(c.heston), zeroShare: c.lsv.zeroShare, extrapolated: c.lsv.condVar.worstExtrapolation, warnings: c.lsv.condVar.warnings(),
    };
  },
  steps: ({ paths }, progress) => A.stepStudy(c, study(paths, 0), [25, 50, 100, 200], progress),
  particles: ({ paths }, progress) => A.particleStudy(c, study(paths, c.cfg.steps), [1000, 3000, 10_000, 30_000, 100_000], progress),
};

onmessage = ({ data: { id, job, args } }) => {
  try {
    postMessage({ id, result: jobs[job](args, (progress) => postMessage({ id, progress })) });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
};
