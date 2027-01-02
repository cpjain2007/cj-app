// Path diagnostics, parameter studies and forward smiles. JavaScript port of lv-lsv-lab/lab
// (diagnostics, sensitivity, forward).
import {
  ConditionalMean, analyticHit, bridgeCrossing, bumped, calibrate, countBelow, distance, dtOf, dupireCalls, estimateOf, feller,
  gap, impliedVol, keyOf, leverage, linspace, lvOneTouch, oneTouch, payoff, price, quantile, replay, rint, sigmaSlice, simulate,
  smile, snapSteps, sortedCopy, stepAt, uniforms, unique, vanillaError, volSlice,
} from "./engine.js";

/* ---------- Paired paths ---------- */

export const CATEGORIES = { A: "Both touch", B: "Neither touches", C: "LV only", D: "LSV only" };
const SIGN = { A: 0, B: 0, C: -1, D: 1 };

// LV and LSV paths driven by the same spot shocks. mode is "sampled" or "discrete".
export class Pairs {
  constructor(lv, lsv, barrier, mode = "sampled") {
    const a = lv.trackers[keyOf(barrier)], b = lsv.trackers[keyOf(barrier)];
    Object.assign(this, { lv, lsv, barrier, m: lv.x[0].length, never: a.never, hit: { lv: a[mode], lsv: b[mode] } });
    this.category = Array.from({ length: this.m }, (_, p) => {
      const x = a[mode][p] !== a.never, y = b[mode][p] !== a.never;
      return x ? (y ? "A" : "C") : y ? "D" : "B";
    });
  }

  terminalGap(p) {
    return Math.abs(Math.expm1(this.lsv.x.at(-1)[p] - this.lv.x.at(-1)[p]));
  }

  members(category, closestFirst = false) {
    const idx = [];
    for (let p = 0; p < this.m; p++) if (this.category[p] === category) idx.push(p);
    return closestFirst ? idx.sort((a, b) => this.terminalGap(a) - this.terminalGap(b)) : idx;
  }

  // Pairs of different paths of one model: one touched, one did not, with close terminal spots.
  similarTerminal(which, tolerance, limit = 200) {
    const xT = this[which].x.at(-1), hit = this.hit[which], touched = [], clean = [];
    for (let p = 0; p < this.m; p++) (hit[p] === this.never ? clean : touched).push(p);
    if (clean.length < 2) return [];
    clean.sort((a, b) => xT[a] - xT[b]);
    const ends = clean.map((p) => xT[p]), out = [];
    for (const p of touched) {
      const k = Math.min(clean.length - 1, Math.max(1, countBelow(ends, xT[p])));
      const [l, r] = [clean[k - 1], clean[k]], partner = Math.abs(xT[l] - xT[p]) < Math.abs(xT[r] - xT[p]) ? l : r;
      if (Math.abs(xT[partner] - xT[p]) <= tolerance) out.push([p, partner]);
      if (out.length === limit) break;
    }
    return out;
  }

  // Every diagnostic series for stored path p of one model.
  detail(p, which) {
    const run = this[which], { cfg } = run, n = cfg.steps, dt = dtOf(cfg), { barrier } = this;
    const x = run.x.map((s) => s[p]), v = run.v?.map((s) => s[p]), spot = x.map(Math.exp);
    const vol = Array.from({ length: n }, (_, i) => sigmaSlice(run, i)(x[i], v?.[i]));
    const pick = barrier.kind === "down" ? Math.min : Math.max, d = x.map((s) => distance(barrier, s));
    const extreme = [spot[0]], intVar = [0], touch = [0], stepProb = [];
    let survive = 1;
    for (let i = 0; i < n; i++) {
      const q = bridgeCrossing(d[i], d[i + 1], vol[i] ** 2 * dt);
      survive *= 1 - q;
      stepProb.push(q);
      touch.push(1 - survive);
      intVar.push(intVar[i] + vol[i] ** 2 * dt);
      extreme.push(pick(extreme[i], spot[i + 1]));
    }
    const hit = this.hit[which][p];
    const out = { spot, vol: [...vol, vol[n - 1]], intVar, extreme, distance: d.map((s) => 100 * s), touch, stepProb, hit: hit === this.never ? null : hit };
    if (v) {
      const lev = Array.from({ length: n }, (_, i) => leverage(run, i, x[i]));
      out.variance = v.map((s) => Math.max(s, 0));
      out.leverage = [...lev, lev[n - 1]];
    }
    return out;
  }

  /* [start, end] steps of the window in which a pair separates. end is the first touch, or the horizon.
     start is the last step before it at which the log-spots were within `threshold` of each other. */
  divergence(p, threshold = 0.01) {
    const a = this.hit.lv[p], b = this.hit.lsv[p], c = this.category[p];
    const end = c === "C" ? a : c === "D" ? b : Math.min(a, b, this.never - 1);
    for (let i = end; i > 0; i--) if (Math.abs(this.lsv.x[i][p] - this.lv.x[i][p]) <= threshold) return [i, end];
    return [0, end];
  }

  // Price contribution by category, for yes/no monitoring.
  table(scale) {
    const rows = Object.keys(CATEGORIES).map((c) => {
      const share = this.category.filter((k) => k === c).length / this.m;
      return { category: c, share, contribution: SIGN[c] * scale * share, se: Math.abs(SIGN[c]) * scale * Math.sqrt((share * (1 - share)) / this.m) };
    });
    let direct = 0;
    for (let p = 0; p < this.m; p++) direct += (this.hit.lsv[p] !== this.never) - (this.hit.lv[p] !== this.never);
    return { rows, direct: (scale * direct) / this.m };
  }
}

// The same split using each pair's conditional touch probabilities p (LV) and q (LSV).
export function weightedTable(lv, lsv, barrier, scale) {
  const p = lv.trackers[keyOf(barrier)].touch("weight"), q = lsv.trackers[keyOf(barrier)].touch("weight"), n = lv.cfg.paths;
  const part = { A: (i) => p(i) * q(i), B: (i) => (1 - p(i)) * (1 - q(i)), C: (i) => p(i) * (1 - q(i)), D: (i) => q(i) * (1 - p(i)) };
  const rows = Object.entries(part).map(([category, f]) => {
    const [share, se] = estimateOf(n, f);
    return { category, share, contribution: SIGN[category] * scale * share, se: Math.abs(SIGN[category]) * scale * se };
  });
  return { rows, direct: scale * estimateOf(n, (i) => q(i) - p(i))[0] };
}

// Per-path characteristics used to bucket the price difference.
export function features(run, barrier, hit) {
  const { cfg } = run, m = run.x[0].length, n = cfg.steps, dt = dtOf(cfg), month = Math.max(stepAt(cfg, 1 / 12), 1);
  const down = barrier.kind === "down", make = (v = 0) => new Float64Array(m).fill(v);
  const realised = make(), maxVol = make(), closest = make(Infinity), closestVol = make(), before = make(), move = make();
  const recent = Array.from({ length: 5 }, () => make());
  for (let i = 0; i < n; i++) {
    const sigma = sigmaSlice(run, i), x = run.x[i], next = run.x[i + 1], v = run.v?.[i], k = Math.min(i + 1, 5);
    for (let p = 0; p < m; p++) {
      const vol = sigma(x[p], v ? v[p] : 0);
      realised[p] += vol * vol * dt;
      if (vol > maxVol[p]) maxVol[p] = vol;
      recent[i % 5][p] = vol;
      let avg = 0;
      for (let j = 0; j < k; j++) avg += recent[j][p];
      avg /= k;
      const d = distance(barrier, next[p]);
      if (d < closest[p]) {
        closest[p] = d;
        closestVol[p] = avg;
      }
      if (hit[p] === i + 1) before[p] = avg;
      if (i < month) move[p] = (down ? Math.min : Math.max)(move[p], next[p] - run.x[0][p]);
    }
  }
  return {
    "Terminal spot": run.x[n].map(Math.exp),
    "Realised volatility (%)": realised.map((s) => 100 * Math.sqrt(s / cfg.T)),
    "Highest instantaneous volatility (%)": maxVol.map((s) => 100 * s),
    [`${down ? "Worst" : "Best"} move in first month (%)`]: move.map((s) => 100 * Math.expm1(s)),
    "Closest distance to barrier (%)": closest.map((s) => 100 * s),
    "Volatility just before the touch, or closest approach (%)": before.map((s, p) => 100 * (hit[p] === n + 1 ? closestVol[p] : s)),
  };
}

// Splits the mean of diff(p) into equal-sized buckets of `values`. Contributions add up to the total.
export function bucketContributions(values, diff, buckets) {
  const sorted = sortedCopy(values), n = values.length;
  const edges = unique(linspace(0, 1, buckets + 1).map((p) => quantile(sorted, p)));
  if (edges.length < 3) return null;
  const k = Array.from(values, (v) => Math.min(edges.length - 2, Math.max(0, countBelow(edges, v) - 1)));
  return edges.slice(1).map((hi, j) => {
    const [contribution, se] = estimateOf(n, (p) => (k[p] === j ? diff(p) : 0), 0);
    return { lo: edges[j], hi, paths: k.filter((b) => b === j).length, contribution, se };
  });
}

// LSV minus LV by time of first touch, each model on its own touch time.
export function touchTimes(lv, lsv, barrier, mode, scale, buckets = 12) {
  const a = lv.trackers[keyOf(barrier)].cdf[mode], b = lsv.trackers[keyOf(barrier)].cdf[mode], dt = dtOf(lv.cfg);
  const edges = unique(linspace(0, lv.cfg.steps, buckets + 1).map(rint));
  return edges.slice(1).map((e, j) => ({ lo: edges[j] * dt, hi: e * dt, contribution: scale * (b[e] - b[edges[j]] - (a[e] - a[edges[j]])) }));
}

/* ---------- Surviving paths ----------
   Two checks come out of one pass through the stored LSV paths. Neither depends on path pairing.
   1. Survivor projection: surviving paths obey the absorbing forward equation with diffusion
      E[L^2 v | S, alive], so an LV barrier price on that surface equals the LSV price.
   2. Gamma attribution: LSV - LV = E[ integral until touch of df * (L^2 v - sigma_LV^2) / 2 * S^2 V_SS dt ]. */
// pde(volAt, wantGrid) replaces the one-touch with another claim that stops at the barrier.
export function survivorAnalysis(lsv, barrier, payout, weighting = "weight", { every = 4, blocks = 12, pde = null } = {}) {
  const { cfg, market, surface } = lsv, m = lsv.x[0].length, dt = dtOf(cfg), scale = market.spot / 100;
  const edges = linspace(40, 160, 49).map((s) => s * scale), logs = edges.map(Math.log), nb = edges.length - 1;
  const steps = [];
  for (let i = every; i < cfg.steps; i += every) steps.push(i);
  const acc = {};
  for (const name of ["all", "alive", "touched"]) acc[name] = steps.map(() => [0, 1, 2].map(() => new Float64Array(nb)));
  const ratio = new ConditionalMean(cfg.steps, cfg.bandwidth, cfg.minEff);
  const solve = pde ?? ((volAt, wantGrid) => oneTouch(market, volAt, barrier, cfg.T, cfg.steps, payout, { wantGrid }));
  const lv = solve((t) => volSlice(surface, t), true);
  const x0 = lv.x[0], dx = lv.x[1] - x0, top = lv.x.length - 1;
  const flow = Array.from({ length: blocks }, () => new Float64Array(nb)), perPath = new Float64Array(m), rel = new Float64Array(m);

  replay(lsv, barrier, (i, x, vol, tr) => {
    const local = volSlice(surface, i * dt), G = lv.G[i], df = Math.exp(-market.r * i * dt);
    const row = i && i % every === 0 ? i / every - 1 : -1, block = flow[Math.min(Math.floor((i * blocks) / cfg.steps), blocks - 1)];
    for (let p = 0; p < m; p++) {
      const s = vol[p], local2 = local(x[p]) ** 2, bucket = countBelow(logs, x[p]) - 1, inside = bucket >= 0 && bucket < nb;
      rel[p] = (s * s) / local2;
      const pos = Math.min(top, Math.max(0, (x[p] - x0) / dx)), j = Math.min(top - 1, pos | 0);
      const gain = tr.surv[p] * df * 0.5 * (s * s - local2) * (G[j] + (pos - j) * (G[j + 1] - G[j])) * dt;
      perPath[p] += gain;
      if (!inside) continue;
      block[bucket] += gain / m;
      if (row < 0) continue;
      const alive = weighting === "weight" ? tr.surv[p] : tr[weighting][p] === tr.never ? 1 : 0;
      for (const [name, w] of [["all", 1], ["alive", alive], ["touched", 1 - alive]]) {
        const a = acc[name][row];
        a[0][bucket] += w;
        a[1][bucket] += w * s;
        a[2][bucket] += w * s * s;
      }
    }
    ratio.fit(i, x, rel, tr.surv);
  });

  const projected = (t) => {
    const local = volSlice(surface, t), r = ratio.slice(Math.min(Math.floor(t / dt), cfg.steps - 1));
    return (x) => local(x) * Math.sqrt(r(x));
  };
  const each = (f) => Object.fromEntries(Object.entries(acc).map(([name, rows]) =>
    [name, rows.map(([w, a, b]) => Array.from(w, (_, j) => f(w[j], a[j], b[j])))]));
  const centres = edges.slice(1).map((e, j) => (e + edges[j]) / 2);
  return {
    steps, times: steps.map((i) => i * dt), edges, centres,
    count: each((w) => w),
    vol: each((w, _, b) => Math.sqrt(b / w)), // sqrt of conditional mean variance
    spread: each((w, a, b) => Math.sqrt(Math.max(b / w - (a / w) ** 2, 0))),
    target: steps.map((i) => centres.map((s) => volSlice(surface, i * dt)(Math.log(s)))),
    projected: solve(projected, false).price,
    lvPrice: lv.price,
    flow: flow.map((f) => Array.from(f)), flowTimes: linspace(0, cfg.T, blocks + 1),
    total: estimateOf(m, (p) => perPath[p]),
  };
}

// Volatility and survival weight of the paths within `width` (log) of the barrier at a given step.
export function nearBarrier(lsv, barrier, step, width, weighting) {
  const vols = [], weights = [];
  let local = 0;
  replay(lsv, barrier, (i, x, vol, tr) => {
    if (i < step) return true;
    const level = volSlice(lsv.surface, i * dtOf(lsv.cfg));
    for (let p = 0; p < x.length; p++) {
      if (tr.d[p] > 0 && tr.d[p] < width) {
        vols.push(vol[p]);
        weights.push(weighting === "weight" ? tr.surv[p] : tr[weighting][p] === tr.never ? 1 : 0);
        local += level(x[p]);
      }
    }
    return false;
  });
  return { vols, weights, local: local / vols.length };
}

/* ---------- Parameter studies ---------- */

const lvRun = (market, surface, cfg, barriers) => simulate({ model: "lv", market, surface, cfg, barriers, snapSteps: snapSteps(cfg) });
const lsvRun = (market, surface, cfg, heston, barriers, extra = {}, calCfg = cfg) =>
  simulate({ model: "lsv", market, surface, cfg, heston, condVar: calibrate(market, surface, heston, calCfg), barriers, snapSteps: snapSteps(cfg), ...extra });

// Recalibrates the leverage function for each Heston set and prices on common random numbers.
export function sweep({ market, surface, barrier, payout, tol }, cfg, hestons, progress) {
  const lv = lvRun(market, surface, cfg, [barrier]);
  const rows = hestons.map((h, k) => {
    const lsv = lsvRun(market, surface, cfg, h, [barrier], { nearWidth: 0.03 }), { rms, worst, flagged } = vanillaError(lv, lsv, tol);
    const [w, a, b] = lsv.near[keyOf(barrier)];
    progress((k + 1) / hestons.length);
    return {
      ...h, feller: feller(h), price: price(lsv, barrier, "weight", payout), diff: gap(lsv, lv, barrier, "weight", payout), rms, worst, flagged,
      spread: w > 0 ? Math.sqrt(Math.max(b / w - (a / w) ** 2, 0)) : NaN, zeroShare: lsv.zeroShare, warnings: lsv.condVar.warnings(),
    };
  });
  return { lv: price(lv, barrier, "weight", payout), rows };
}

// Effect of a local volatility bump on LV and LSV one-touches, with LSV recalibrated to it.
export function bumpStudy({ market, surface, heston, barrier, payout }, cfg, bump, progress) {
  const after = bumped(surface, bump), at = (run) => price(run, barrier, "weight", payout);
  const a = lvRun(market, surface, cfg, [barrier]), b = lvRun(market, after, cfg, [barrier]);
  progress(0.3);
  const c = lsvRun(market, surface, cfg, heston, [barrier]);
  progress(0.6);
  const d = lsvRun(market, after, cfg, heston, [barrier]);
  const pde = [surface, after].map((s) => lvOneTouch(market, s, barrier, cfg.T, cfg.steps, payout));
  return {
    rows: [
      { model: "LV, simulated", base: at(a)[0], bumped: at(b)[0], change: gap(b, a, barrier, "weight", payout) },
      { model: "LSV, recalibrated", base: at(c)[0], bumped: at(d)[0], change: gap(d, c, barrier, "weight", payout) },
      { model: "LV, PDE", base: pde[0], bumped: pde[1], change: [pde[1] - pde[0], null] },
    ],
    smile: vanillaShift(market, surface, after, cfg.T),
  };
}

// Implied vol change at maturity T, in bp, from the Dupire PDE.
function vanillaShift(market, surface, after, T) {
  const F = market.spot * Math.exp((market.r - market.q) * T), df = Math.exp(-market.r * T);
  const [a, b] = [surface, after].map((s) => dupireCalls(market, s, [T])), out = { K: [], shift: [] };
  a.K.forEach((K, j) => {
    if (Math.abs(Math.log(K / F)) >= 0.5 * Math.sqrt(T)) return;
    const call = K >= F, parity = call ? 0 : df * (F - K), iv = (c) => impliedVol(c.prices[0][j] - parity, F, K, T, df, call);
    out.K.push(K);
    out.shift.push(1e4 * (iv(b) - iv(a)));
  });
  return out;
}

// LV one-touch change for a 1 vol point bump in each spot-time cell, by PDE. Rows are times.
export function sensitivityMap({ market, surface, barrier, payout }, T, steps, spots, times, progress) {
  const base = lvOneTouch(market, surface, barrier, T, steps, payout);
  return times.slice(1).map((tHi, i) => {
    progress(i / (times.length - 1));
    return spots.slice(1).map((sHi, j) =>
      lvOneTouch(market, bumped(surface, { sLo: spots[j], sHi, tLo: times[i], tHi, size: 0.01 }), barrier, T, steps, payout) - base);
  });
}

// Price against time step, for both barrier conventions and both variance schemes.
export function stepStudy({ market, surface, heston, barrier, payout }, cfg, counts, progress) {
  return counts.map((steps, k) => {
    const c = { ...cfg, steps }, lv = lvRun(market, surface, c, [barrier]);
    const row = { steps, lvWeight: price(lv, barrier, "weight", payout), lvDiscrete: price(lv, barrier, "discrete", payout) };
    for (const scheme of ["euler", "qe"]) {
      const lsv = lsvRun(market, surface, { ...c, scheme }, heston, [barrier]);
      row[scheme] = { diff: gap(lsv, lv, barrier, "weight", payout), rms: vanillaError(lv, lsv).rms };
    }
    progress((k + 1) / counts.length);
    return row;
  });
}

// Quality of the calibration against the number of particles. Pricing paths stay fixed.
export function particleStudy({ market, surface, heston, barrier, payout }, cfg, counts, progress) {
  const lv = lvRun(market, surface, cfg, [barrier]);
  return counts.map((particles, k) => {
    const lsv = lsvRun(market, surface, cfg, heston, [barrier], {}, { ...cfg, paths: particles });
    progress((k + 1) / counts.length);
    return { particles, ...vanillaError(lv, lsv), diff: gap(lsv, lv, barrier, "weight", payout) };
  });
}

/* ---------- Forward smiles: fresh simulations launched from (t, S), and (t, S, v) for LSV ---------- */

const WINGS = [-1.5, -1, -0.5, -0.25, 0, 0.25, 0.5, 1, 1.5], ATM = 4;

// Slope at zero of the least-squares quadratic through (x, y).
function quadraticSlope(x, y) {
  const s = (p, w) => x.reduce((a, v, i) => a + v ** p * (w ? w[i] : 1), 0);
  const [a, b, c, d, e] = [s(0), s(1), s(2), s(3), s(4)], [p, q, r] = [s(0, y), s(1, y), s(2, y)];
  const det = a * (c * e - d * d) - b * (b * e - c * d) + c * (b * d - c * c);
  return (a * (q * e - d * r) - p * (b * e - c * d) + c * (b * r - c * q)) / det;
}

// Variances of the simulated LSV paths whose spot at `step` is closest to `spot`, in increasing order.
export function varianceStates(lsv, barrier, step, spot, aliveOnly) {
  const x = lsv.x[step], target = Math.log(spot), tr = lsv.trackers[keyOf(barrier)], pool = [];
  for (let p = 0; p < x.length; p++) if (!aliveOnly || tr.sampled[p] > step) pool.push(p);
  const gapTo = (p) => Math.abs(x[p] - target);
  const near = pool.sort((a, b) => gapTo(a) - gapTo(b)).slice(0, Math.max(300, Math.round(x.length / 20)));
  return { states: sortedCopy(near.map((p) => Math.max(lsv.v[step][p], 0))), radius: near.length ? gapTo(near.at(-1)) : Infinity };
}
export function sampleStates(states, tercile, n) {
  const cut = (k) => Math.ceil((k * states.length) / 3), part = tercile === null ? states : states.subarray(cut(tercile), cut(tercile + 1));
  const next = uniforms(5);
  return Float64Array.from({ length: n }, () => part[Math.floor(next() * part.length)]);
}

// Smile for a tenor starting at `step` from `spot`, and the chance of touching by the horizon.
export function forwardSmile(run, barrier, step, spot, tenor, n, variance = null, label = "") {
  const { market } = run, cfg = { ...run.cfg, paths: n, seed: run.cfg.seed + 77 }, end = step + tenor;
  const sim = simulate({ ...run, cfg, barriers: [barrier], snapSteps: [end], store: 0, start: { step, x: new Float64Array(n).fill(Math.log(spot)), v: variance } });
  const T = tenor * dtOf(cfg), F = spot * Math.exp((market.r - market.q) * T), df = Math.exp(-market.r * T);
  const s = sim.snaps[end].map(Math.exp), fix = F / estimateOf(n, (p) => s[p])[0]; // removes sampling error in the forward, which distorts skew
  for (let p = 0; p < n; p++) s[p] *= fix;
  const atm = smile(s, F, [F], T, df).iv[0], K = WINGS.map((w) => F * Math.exp(w * atm * Math.sqrt(T)));
  const { iv, se } = smile(s, F, K, T, df), near = WINGS.flatMap((w, j) => (Math.abs(w) <= 1 ? [j] : []));
  return {
    label, spot, K, iv, se, atm: iv[ATM], hit: estimateOf(n, sim.trackers[keyOf(barrier)].touch("weight"), 0),
    // Slope of a quadratic within one standard deviation: far less noisy than differencing two strikes.
    skew: quadraticSlope(near.map((j) => Math.log(K[j] / K[ATM])), near.map((j) => iv[j])),
    meanVariance: variance && estimateOf(n, (p) => variance[p])[0],
  };
}

/* Response of the smile to a small spot move, on common random numbers. "Correlated" moves v by its
   regression on spot, dv = rho * xi / L * dlogS, which is what enters the skew stickiness ratio
   SSR = (d ATM vol / d log S) / (d implied vol / d log K). v0 is a single variance state. */
export function spotVolDynamics(run, barrier, step, spot, tenor, n, v0 = null, shock = 0.02) {
  const cases = run.model === "lv" ? [["LV", false]] : [["LSV, variance fixed", false], ["LSV, correlated", true]];
  return cases.map(([dynamics, moves]) => {
    const at = (e) => {
      let v = v0;
      if (moves) v = Math.max(v0 + ((run.heston.rho * run.heston.xi) / leverage(run, step, Math.log(spot))) * e, 0);
      return forwardSmile(run, barrier, step, spot * Math.exp(e), tenor, n, v0 === null ? null : new Float64Array(n).fill(v));
    };
    const [down, base, up] = [at(-shock), at(0), at(shock)], slope = (up.atm - down.atm) / (2 * shock);
    const k = base.K[ATM], j = Math.min(WINGS.length - 2, Math.max(0, countBelow(down.K, k) - 1));
    const fixed = down.iv[j] + ((k - down.K[j]) / (down.K[j + 1] - down.K[j])) * (down.iv[j + 1] - down.iv[j]);
    return { dynamics, atm: base.atm, skew: base.skew, slope, ssr: Math.abs(base.skew) > 0.01 ? slope / base.skew : NaN, fixedStrike: 1e4 * (fixed - base.atm) };
  });
}

/* ---------- One-touch tables ---------- */

export function barrierRows({ market, surface, payout, bsVol }, cfg, runs, barriers, mode) {
  const F = market.spot * Math.exp((market.r - market.q) * cfg.T), df = Math.exp(-market.r * cfg.T);
  const pde = dupireCalls(market, surface, [cfg.T]);
  return barriers.map((b) => {
    const call = b.level >= F, j = Math.min(pde.K.length - 1, Math.max(1, countBelow(pde.K, b.level)));
    const w = (b.level - pde.K[j - 1]) / (pde.K[j] - pde.K[j - 1]), c = pde.prices[0][j - 1] + w * (pde.prices[0][j] - pde.prices[0][j - 1]);
    const strikeVol = impliedVol(c - (call ? 0 : df * (F - b.level)), F, b.level, cfg.T, df, call);
    const hit = (vol, dt = null) => payout * df * analyticHit(b, market.spot, vol, cfg.T, market.r, market.q, dt);
    return {
      ...b, lv: price(runs.lv, b, mode, payout), lsv: price(runs.lsv, b, mode, payout), bs: price(runs.bs, b, mode, payout),
      diff: gap(runs.lsv, runs.lv, b, mode, payout), exact: hit(bsVol, mode === "discrete" ? dtOf(cfg) * cfg.every : null), skew: hit(strikeVol),
      pde: lvOneTouch(market, surface, b, cfg.T, cfg.steps, payout),
    };
  });
}
export const difference = (lsv, lv, barrier, mode, payout) => {
  const a = payoff(lv, barrier, mode, payout), b = payoff(lsv, barrier, mode, payout);
  return (p) => b(p) - a(p);
};
