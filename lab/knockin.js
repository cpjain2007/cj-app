// Down-and-in put with an American barrier: pays a put at maturity if spot ever touched the barrier.
// Prices under LV and LSV, independent checks, and path analysis.
import {
  barrierPde, calibrate, countBelow, distance, dtOf, dupireCalls, estimateOf, feller, impliedVol, keyOf, linspace, rint,
  simulate, snapSteps, unique, vanillaError, volSlice,
} from "./engine.js";
import { survivorAnalysis } from "./analysis.js";
import { normCdf } from "../black-scholes.js";

/* ---------- Payoff ---------- */

// unit * [max(strike - S, 0) - max(lowStrike - S, 0)]. A low strike of zero gives a plain put.
export const putOf = ({ strike, lowStrike, unit }) => (s) => unit * (Math.max(strike - s, 0) - Math.max(lowStrike - s, 0));

/* Discounted payoff of each path. How the knock-in is decided: "weight" and "sampled" watch the barrier
   continuously, "discrete" on monitoring dates, "maturity" only on the last day, "none" ignores it. */
export function pays(run, barrier, mode, put) {
  const { cfg, market } = run, x = run.snaps[cfg.steps], df = Math.exp(-market.r * cfg.T);
  const touch = mode === "none" ? () => 1 : mode === "maturity" ? (p) => (distance(barrier, x[p]) <= 0 ? 1 : 0) : run.trackers[keyOf(barrier)].touch(mode);
  return (p) => {
    const value = put(Math.exp(x[p]));
    return value ? df * touch(p) * value : 0;
  };
}
// LV and LSV prices with the paired difference, each as [mean, standard error].
function both(lv, lsv, barrier, mode, put) {
  const a = pays(lv, barrier, mode, put), b = pays(lsv, barrier, mode, put), n = lv.cfg.paths;
  return { lv: estimateOf(n, a), lsv: estimateOf(n, b), diff: estimateOf(n, (p) => b(p) - a(p)) };
}

/* ---------- References without sampling noise ---------- */

// Black-Scholes price by the reflection principle. With dt, uses the discrete-monitoring barrier shift.
export function bsKnockIn({ spot, r, q }, level, vol, T, { strike, lowStrike, unit }, dt = null) {
  const B = dt === null ? level : level * Math.exp(-0.5825971579 * vol * Math.sqrt(dt));
  const mu = r - q - 0.5 * vol ** 2, sd = vol * Math.sqrt(T), image = (B / spot) ** ((2 * mu) / vol ** 2);
  // E[(K - S_T) 1(lo < S_T < hi)] for a path started at s
  const piece = (s, K, lo, hi) => {
    const d = (x) => (Math.log(x / s) - mu * T) / sd, [a, b] = [lo ? d(lo) : -Infinity, d(hi)], F = s * Math.exp((r - q) * T);
    return K * (normCdf(b) - normCdf(a)) - F * (normCdf(b - sd) - normCdf(a - sd));
  };
  const put = (K) => (K <= 0 ? 0 : piece(spot, K, 0, Math.min(K, B)) + (K > B ? image * piece((B * B) / spot, K, B, K) : 0));
  return unit * Math.exp(-r * T) * (put(strike) - put(lowStrike));
}

// Put with no barrier on the local volatility surface, from the Dupire equation.
export function vanillaPut(market, surface, T, { strike, lowStrike, unit }) {
  const pde = dupireCalls(market, surface, [T]), F = market.spot * Math.exp((market.r - market.q) * T), df = Math.exp(-market.r * T);
  const put = (K) => {
    if (K <= pde.K[1]) return 0;
    const j = Math.min(pde.K.length - 1, countBelow(pde.K, K)), w = (K - pde.K[j - 1]) / (pde.K[j] - pde.K[j - 1]);
    // Interpolate the time value: the call price itself has a slope that changes quickly in strike.
    const at = (i) => {
      const k = pde.K[i], call = k >= F, iv = impliedVol(pde.prices[0][i] - (call ? 0 : df * (F - k)), F, k, T, df, call);
      return Number.isNaN(iv) ? 0 : iv;
    };
    const iv = at(j - 1) + w * (at(j) - at(j - 1)), sd = iv * Math.sqrt(T);
    if (!(sd > 0)) return df * Math.max(K - F, 0);
    const d1 = Math.log(F / K) / sd + 0.5 * sd;
    return df * (K * normCdf(sd - d1) - F * normCdf(-d1));
  };
  return unit * (put(strike) - put(lowStrike));
}

// The matching knock-out put: worth zero once the barrier is touched. Knock-in = vanilla - knock-out.
export const knockOut = (market, volAt, barrier, T, steps, put, wantGrid = false) =>
  barrierPde(market, volAt, barrier, T, steps, { terminal: put, wantGrid });

/* ---------- Main calculation ---------- */

const everyStep = (cfg) => unique([...snapSteps(cfg), cfg.steps]);
const LADDER = [50, 55, 60, 65, 70, 75, 80, 85, 90];

export function simulateBoth(k, progress) {
  const { market, surface, heston, cfg, barrier } = k, own = barrier.level;
  const levels = unique([...LADDER.map((l) => (l * market.spot) / 100), own]);
  k.ladder = levels.map((level) => ({ kind: "down", level }));
  const store = Math.min(cfg.paths, 20_000, Math.floor(5e6 / (cfg.steps + 1))), common = { market, surface, cfg, barriers: k.ladder, snapSteps: everyStep(cfg), store };
  const condVar = calibrate(market, surface, heston, cfg);
  progress(0.25);
  k.lv = simulate({ model: "lv", ...common });
  progress(0.55);
  k.lsv = simulate({ model: "lsv", heston, condVar, ...common });
  progress(0.9);
}

export function summary({ market, surface, cfg, barrier, bsVol, lv, lsv, ladder, mode, terms, tol }) {
  const put = putOf(terms), n = cfg.paths, x = [lv, lsv].map((r) => r.snaps[cfg.steps]);
  const touch = [lv, lsv].map((r) => r.trackers[keyOf(barrier)].touch(mode)), vanilla = vanillaPut(market, surface, cfg.T, terms);
  const out = {
    price: both(lv, lsv, barrier, mode, put), maturity: both(lv, lsv, barrier, "maturity", put), vanilla: { ...both(lv, lsv, barrier, "none", put), pde: vanilla },
    knock: { lv: estimateOf(n, touch[0]), lsv: estimateOf(n, touch[1]), diff: estimateOf(n, (p) => touch[1](p) - touch[0](p)) },
    pays: [0, 1].map((m) => estimateOf(n, (p) => (Math.exp(x[m][p]) < terms.strike ? touch[m](p) : 0))),
    bs: bsKnockIn(market, barrier.level, bsVol, cfg.T, terms, mode === "discrete" ? dtOf(cfg) * cfg.every : null),
    ladder: ladder.map((b) => ({ level: b.level, ...both(lv, lsv, b, mode, put) })),
    vanillas: vanillaError(lv, lsv, tol), warnings: lsv.condVar.warnings(), stored: lv.x[0].length,
  };
  if (mode === "weight") out.pde = vanilla - knockOut(market, (t) => volSlice(surface, t), barrier, cfg.T, cfg.steps, put).price;
  return out;
}

/* Rebuilds the LSV - LV gap without pairing paths. Vanillas match, so the knock-in gap is minus the
   knock-out gap, and a knock-out depends only on the volatility of paths that have not touched. */
export function rebuild({ cfg, market, barrier, lsv, terms }) {
  const put = putOf(terms), pde = (volAt, wantGrid) => knockOut(market, volAt, barrier, cfg.T, cfg.steps, put, wantGrid);
  const s = survivorAnalysis(lsv, barrier, null, "weight", { pde });
  return { projected: s.lvPrice - s.projected, flow: [-s.total[0], s.total[1]] };
}

/* ---------- Path analysis ---------- */

/* Both models have the same terminal distribution, so the whole gap comes from how likely a path was to
   have knocked in given where it finished. */
export function byTerminal({ market, cfg, barrier, lv, lsv, mode, terms }) {
  const put = putOf(terms), n = cfg.paths, runs = [lv, lsv], spots = runs.map((r) => r.snaps[cfg.steps].map(Math.exp));
  const touch = runs.map((r) => r.trackers[keyOf(barrier)].touch(mode)), edges = linspace(30, 150, 49).map((e) => (e * market.spot) / 100), width = edges[1] - edges[0], nb = edges.length - 1;
  const profile = runs.map((_, m) => {
    const count = new Float64Array(nb), hit = new Float64Array(nb), square = new Float64Array(nb);
    let total = 0;
    for (let p = 0; p < n; p++) {
      const w = touch[m](p), j = Math.floor((spots[m][p] - edges[0]) / width);
      total += w;
      if (j < 0 || j >= nb) continue;
      count[j]++;
      hit[j] += w;
      square[j] += w * w;
    }
    const chance = Array.from(count, (c, j) => (c < 30 ? NaN : hit[j] / c));
    return { chance, error: chance.map((c, j) => Math.sqrt(Math.max(square[j] / count[j] - c * c, 0) / count[j])), density: Array.from(hit, (v) => v / Math.max(total, 1e-9) / width) };
  });
  const a = pays(lv, barrier, mode, put), b = pays(lsv, barrier, mode, put), top = terms.strike;
  const cuts = unique([0, ...[40, 50, 60, 70, 75, 80, 85, 90, 95, 100, 110, 120].map((v) => (v * top) / 100).filter((v) => v <= top)]);
  const bars = cuts.slice(1).map((hi, j) => {
    const lo = cuts[j], inside = (s) => s >= lo && (s < hi || hi === top);
    const [value, se] = estimateOf(n, (p) => (inside(spots[1][p]) ? b(p) : 0) - (inside(spots[0][p]) ? a(p) : 0));
    return { lo, hi, value, se };
  });
  return { x: edges.slice(1).map((e, j) => (e + edges[j]) / 2), lv: profile[0], lsv: profile[1], bars };
}

// Yes/no knock-ins, which give each path a definite knock-in time.
export const definite = (mode) => (mode === "weight" ? "sampled" : mode);

export function byTime({ cfg, barrier, lv, lsv, mode, terms }, buckets = 8) {
  const m = definite(mode), put = putOf(terms), a = pays(lv, barrier, m, put), b = pays(lsv, barrier, m, put), n = cfg.paths, key = keyOf(barrier);
  const hit = [lv, lsv].map((r) => r.trackers[key][m]), edges = unique(linspace(0, cfg.steps, buckets + 1).map(rint));
  return edges.slice(1).map((hi, j) => {
    const inside = (s) => s > edges[j] && s <= hi, [value, se] = estimateOf(n, (p) => (inside(hit[1][p]) ? b(p) : 0) - (inside(hit[0][p]) ? a(p) : 0));
    const average = [a, b].map((f, k) => {
      let sum = 0, count = 0;
      for (let p = 0; p < n; p++) if (inside(hit[k][p])) {
        sum += f(p);
        count++;
      }
      return { share: count / n, payoff: count ? sum / count : NaN };
    });
    return { lo: edges[j] * dtOf(cfg), hi: hi * dtOf(cfg), value, se, lv: average[0], lsv: average[1] };
  });
}

// Payoffs of the stored pairs, with yes/no knock-ins, and the price difference split by category.
export function pairPayoffs({ barrier, lv, lsv, mode, terms }, pairs) {
  const put = putOf(terms), f = [lv, lsv].map((r) => pays(r, barrier, definite(mode), put)), m = pairs.m;
  const value = f.map((g) => Float64Array.from({ length: m }, (_, p) => g(p)));
  const rows = ["A", "B", "C", "D"].map((category) => {
    const [contribution, se] = estimateOf(m, (p) => (pairs.category[p] === category ? value[1][p] - value[0][p] : 0));
    return { category, share: pairs.category.filter((c) => c === category).length / m, contribution, se };
  });
  return { value, rows };
}

/* ---------- Model sensitivity ---------- */

// Recalibrates LSV for each Heston set, so vanillas stay put, and prices on common random numbers.
export function sweepModel({ market, surface, heston, barrier, mode, terms, tol }, cfg, points, progress) {
  const put = putOf(terms), common = { market, surface, cfg, barriers: [barrier], snapSteps: everyStep(cfg) }, lv = simulate({ model: "lv", ...common });
  const rows = points.map((point, k) => {
    const h = { ...heston, ...point }, lsv = simulate({ model: "lsv", heston: h, condVar: calibrate(market, surface, h, cfg), ...common });
    progress((k + 1) / points.length);
    return { ...h, feller: feller(h), ...both(lv, lsv, barrier, mode, put), knock: estimateOf(cfg.paths, lsv.trackers[keyOf(barrier)].touch(mode))[0], flagged: vanillaError(lv, lsv, tol).flagged };
  });
  return { rows, knock: estimateOf(cfg.paths, lv.trackers[keyOf(barrier)].touch(mode))[0] };
}

/* ---------- Grids over vol of vol, correlation, maturity and barrier ---------- */

/* Mean and standard error of f(p), less the part explained by control variates: functions of p whose true mean
   is zero. Uses least squares, and drops controls that do not vary. */
export function controlled(n, f, controls) {
  const mean = (g) => {
    let s = 0;
    for (let p = 0; p < n; p++) s += g(p);
    return s / n;
  };
  const m = mean(f), residual = Float64Array.from({ length: n }, (_, p) => f(p) - m), used = [];
  const dot = (a, b) => {
    let s = 0;
    for (let p = 0; p < n; p++) s += a[p] * b[p];
    return s / n;
  };
  let estimate = m;
  for (const g of controls) {
    const e = Float64Array.from({ length: n }, (_, p) => g(p)), scale = dot(e, e);
    let centre = mean((p) => e[p]); // mean of the control after removing the earlier ones
    for (let p = 0; p < n; p++) e[p] -= centre;
    for (const u of used) {
      const k = dot(e, u.e) / u.size;
      for (let p = 0; p < n; p++) e[p] -= k * u.e[p];
      centre -= k * u.centre;
    }
    const size = dot(e, e);
    if (!(size > 1e-10 * scale) || size < 1e-18) continue;
    const beta = dot(residual, e) / size;
    for (let p = 0; p < n; p++) residual[p] -= beta * e[p];
    estimate -= beta * centre;
    used.push({ e, size, centre });
  }
  return [estimate, Math.sqrt(dot(residual, residual) / (n - 1 - used.length))];
}

/* One simulation to the longest maturity prices every maturity and barrier. Returns price(heston), which
   recalibrates LSV and gives diff[maturity][barrier] = LSV - LV as [mean, standard error].
   LV and LSV have the same distribution of final spot, so payoffs of the final spot alone have a true gap of
   zero. They serve as control variates, which removes noise that has nothing to do with the barrier. */
export function gapGrid({ market, surface, mode, terms, tol }, cfg, maturities, barriers) {
  const put = putOf(terms), n = cfg.paths, ends = maturities.map((T) => Math.max(1, rint(T / dtOf(cfg))));
  const common = { market, surface, cfg, barriers, snapSteps: unique([...snapSteps(cfg), ...ends]) };
  const run = (spec) => {
    const paid = ends.map(() => null), simulated = simulate({ ...common, ...spec, onSnap: (step, x, trackers) => ends.forEach((end, m) => {
      if (end !== step) return;
      const df = Math.exp(-market.r * step * dtOf(cfg)), value = Float64Array.from(x, (v) => df * put(Math.exp(v)));
      paid[m] = barriers.map((b) => {
        const touch = trackers[keyOf(b)].touch(mode);
        return value.map((v, p) => (v ? v * touch(p) : 0));
      });
    }) });
    return { paid, simulated };
  };
  const lv = run({ model: "lv" });
  return (heston) => {
    const lsv = run({ model: "lsv", heston, condVar: calibrate(market, surface, heston, cfg) });
    const diff = ends.map((end, m) => {
      const [a, b] = [lv, lsv].map((r) => r.simulated.snaps[end].map(Math.exp)), gap = (f) => (p) => f(b[p]) - f(a[p]), below = (k) => gap((s) => Math.max(k - s, 0));
      return barriers.map(({ level }, j) => controlled(n, (p) => lsv.paid[m][j][p] - lv.paid[m][j][p],
        [gap((s) => s), gap(put), below(level), below((level + terms.strike) / 2)]));
    });
    return { diff, flagged: vanillaError(lv.simulated, lsv.simulated, tol).flagged };
  };
}
