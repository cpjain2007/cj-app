// LV and LSV pricing engine. JavaScript port of lv-lsv-lab/lab (surface, calibration, simulation, barrier,
// pde, vanilla). No interface code here. Volatilities, rates and variances are decimals.
import { normCdf } from "../black-scholes.js";

/* ---------- Small numerical helpers ---------- */

// Rounds halves to even, as Python does, so both versions pick the same time steps.
export const rint = (v) => {
  const f = Math.floor(v), d = v - f;
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 ? f + 1 : f;
};
export const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => a + (i * (b - a)) / (n - 1));
export const unique = (a) => [...new Set(a)].sort((x, y) => x - y);
export const sortedCopy = (a) => Float64Array.from(a).sort();
export function quantile(sorted, p) {
  const pos = p * (sorted.length - 1), i = Math.floor(pos);
  return i + 1 < sorted.length ? sorted[i] + (pos - i) * (sorted[i + 1] - sorted[i]) : sorted[i];
}
// Number of entries of `edges` that are <= v.
export function countBelow(edges, v) {
  let lo = 0, hi = edges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (edges[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
export function interp(x, xs, ys) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  const i = countBelow(xs, x) - 1;
  return ys[i] + ((x - xs[i]) / (xs[i + 1] - xs[i])) * (ys[i + 1] - ys[i]);
}
export const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
// Mean and standard error of f(0), ..., f(n - 1).
export function estimateOf(n, f, ddof = 1) {
  let m = 0, s = 0;
  for (let i = 0; i < n; i++) {
    const v = f(i), d = v - m;
    m += d / (i + 1);
    s += d * (v - m);
  }
  return [m, Math.sqrt(s / (n - ddof) / n)];
}

/* ---------- Settings ---------- */

export const dtOf = (cfg) => cfg.T / cfg.steps;
export const stepAt = (cfg, t) => rint(t / dtOf(cfg));
export const feller = (h) => (h.xi === 0 ? Infinity : (2 * h.kappa * h.theta) / h.xi ** 2);

/* ---------- Random numbers ----------
   Draws are keyed by (seed, stream, step), so every model and every sweep point sees the same shocks. */

const SPOT = 0, PERP = 1, BRIDGE = 2;

function seeded(seed, stream, step) {
  // splitmix-style scrambling of the key into the four words of sfc32
  let h = (seed ^ Math.imul(stream + 1, 0x9e3779b1) ^ Math.imul(step + 1, 0x85ebca6b)) | 0;
  const word = () => {
    h = (h + 0x9e3779b9) | 0;
    let t = h ^ (h >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    return t ^ (t >>> 15);
  };
  let a = word(), b = word(), c = word(), d = 1;
  const next = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}
export const uniforms = (seed) => seeded(seed, 9, 0);

// Tests replace these two functions to replay the draws of the Python version.
export const draws = {
  normal(out, seed, stream, step) {
    const next = seeded(seed, stream, step);
    for (let i = 0; i < out.length; i += 2) {
      let u, v, s;
      do {
        u = 2 * next() - 1;
        v = 2 * next() - 1;
        s = u * u + v * v;
      } while (s >= 1 || s === 0);
      const k = Math.sqrt((-2 * Math.log(s)) / s);
      out[i] = u * k;
      if (i + 1 < out.length) out[i + 1] = v * k;
    }
  },
  uniform(out, seed, stream, step) {
    const next = seeded(seed, stream, step);
    for (let i = 0; i < out.length; i++) out[i] = next();
  },
};

/* ---------- Target surface ----------
   sigma(S, t) = clip(level + slope * log(S / ref), floor, cap) + bumps */

// The surface at time t, as a function of log-spot.
export function volSlice(surface, t) {
  const { level, slope, floor, cap } = surface, ref = Math.log(surface.ref);
  const base = (x) => Math.min(cap, Math.max(floor, level + slope * (x - ref)));
  const active = (surface.bumps ?? [])
    .filter((b) => b.tLo <= t + 1e-12 && t + 1e-12 < b.tHi)
    .map((b) => [Math.log(b.sLo), Math.log(b.sHi), b.size]);
  if (!active.length) return base;
  return (x) => {
    let s = base(x);
    for (const [lo, hi, size] of active) if (x >= lo && x < hi) s += size;
    return s;
  };
}
export const bumped = (surface, bump) => ({ ...surface, bumps: [...(surface.bumps ?? []), bump] });

/* ---------- Leverage calibration ----------
   Regression of E[y | X = x]: particles are binned on a standardised grid, then a local-linear kernel
   regression runs on the bins. E[v | S] is stored, not L, so kinks in sigma_LV are never smoothed. */

const M = 481, CENTRE = 240, DY = 12 / (M - 1);

export class ConditionalMean {
  constructor(nTimes, bandwidth = 0.5, minEff = 100, floor = 1e-6) {
    Object.assign(this, { nTimes, bandwidth, minEff, floor });
    this.centre = new Float64Array(nTimes);
    this.scale = new Float64Array(nTimes).fill(1);
    this.values = new Float64Array(nTimes * M);
    this.first = new Int32Array(nTimes); // trusted grid points run from first to last
    this.last = new Int32Array(nTimes).fill(M - 1);
    this.extrapolated = new Float64Array(nTimes); // share of particles outside the trusted region
    this.floored = 0;
  }

  fit(i, x, y, w = null) {
    const n = x.length, row = this.values.subarray(i * M, (i + 1) * M);
    let total = 0, sx = 0, sy = 0, sw2 = 0;
    for (let p = 0; p < n; p++) {
      const k = w ? w[p] : 1;
      total += k;
      sw2 += k * k;
      sx += k * x[p];
      sy += k * y[p];
    }
    if (total < 1e-9) { // nobody left: reuse the previous slice
      row.set(this.values.subarray((i - 1) * M, i * M));
      for (const a of [this.centre, this.scale, this.first, this.last]) a[i] = a[i - 1];
      return;
    }
    const centre = sx / total;
    let sq = 0;
    for (let p = 0; p < n; p++) sq += (w ? w[p] : 1) * (x[p] - centre) ** 2;
    const sd = Math.sqrt(Math.max(sq / total, 0));
    this.centre[i] = centre;
    this.scale[i] = Math.max(sd, 1e-8);
    if (sd < 1e-8) { // all particles at one point, as at t = 0
      row.fill(Math.max(sy / total, this.floor));
      return;
    }

    const count = new Float64Array(M), sumY = new Float64Array(M), unit = this.scale[i] * DY;
    for (let p = 0; p < n; p++) {
      const pos = Math.min(M - 1.000001, Math.max(0, (x[p] - centre) / unit + CENTRE));
      const j = pos | 0, k = w ? w[p] : 1, hi = k * (pos - j), lo = k - hi;
      count[j] += lo;
      count[j + 1] += hi;
      sumY[j] += lo * y[p];
      sumY[j + 1] += hi * y[p];
    }

    const h = Math.max(this.bandwidth * 1.06 * (total ** 2 / sw2) ** -0.2, 1.5 * DY);
    const reach = Math.min(Math.ceil((5 * h) / DY), M - 1);
    const kernel = Float64Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-0.5 * (((k - reach) * DY) / h) ** 2));
    const nEff = new Float64Array(M), fallback = sy / total;
    let best = 0;
    for (let m = 0; m < M; m++) {
      let s0 = 0, s1 = 0, s2 = 0, t0 = 0, t1 = 0, kk = 0;
      const from = Math.max(0, m - reach), to = Math.min(M - 1, m + reach);
      for (let j = from; j <= to; j++) {
        const k = kernel[j - m + reach], u = (j - m) * DY, c = k * count[j], r = k * sumY[j];
        s0 += c;
        s1 += c * u;
        s2 += c * u * u;
        t0 += r;
        t1 += r * u;
        kk += k * c;
      }
      const local = s0 > 0 ? t0 / s0 : fallback;
      let fit = (s2 * t0 - s1 * t1) / (s0 * s2 - s1 * s1);
      if (!Number.isFinite(fit)) fit = local;
      // Local-linear lines can swing in thin regions; keep them near the local average.
      row[m] = Math.min(4 * local, Math.max(0.25 * local, fit));
      nEff[m] = kk > 0 ? s0 ** 2 / kk : 0;
      best = Math.max(best, nEff[m]);
    }

    const needed = Math.min(this.minEff, 0.2 * best);
    let first = CENTRE, last = CENTRE, inside = 0;
    while (first > 0 && nEff[first - 1] >= needed) first--;
    while (last < M - 1 && nEff[last + 1] >= needed) last++;
    row.fill(row[first], 0, first);
    row.fill(row[last], last + 1);
    for (let m = 0; m < M; m++) {
      if (m >= first && m <= last) inside += count[m];
      if (row[m] < this.floor) {
        this.floored++;
        row[m] = this.floor;
      }
    }
    this.first[i] = first;
    this.last[i] = last;
    this.extrapolated[i] = 1 - inside / total;
  }

  // The fitted slice at step i, as a function of log-spot.
  slice(i) {
    const { values } = this, c = this.centre[i], unit = this.scale[i] * DY, o = i * M;
    return (x) => {
      const pos = Math.min(M - 1.000001, Math.max(0, (x - c) / unit + CENTRE)), j = pos | 0, a = values[o + j];
      return a + (values[o + j + 1] - a) * (pos - j);
    };
  }

  trusts(i, x) {
    const pos = (x - this.centre[i]) / (this.scale[i] * DY) + CENTRE;
    return pos >= 0 && pos <= M - 1 && pos > this.first[i] - 0.5 && pos < this.last[i] + 0.5;
  }

  get worstExtrapolation() {
    return this.extrapolated.reduce((a, b) => Math.max(a, b), 0);
  }

  warnings() {
    const out = [], worst = this.worstExtrapolation;
    if (worst > 0.02)
      out.push(`Up to ${(100 * worst).toFixed(1)}% of particles sit where the leverage regression is too sparse to trust, so it is carried flat there. Use more paths or a wider bandwidth.`);
    if (this.floored) out.push("E[v|S] hit its numerical floor in places. The leverage function is unreliable there.");
    return out;
  }
}

/* ---------- Barriers ----------
   Three conventions are tracked on the same paths:
   discrete: touched if spot is beyond the barrier on a monitoring date;
   sampled:  a yes/no Brownian-bridge crossing, using a uniform shared by all models;
   weight:   no draw; each path carries its survival probability, the product of (1 - p). */

export const keyOf = (b) => `${b.kind}-${b.level}`;
export const signOf = (b) => (b.kind === "down" ? 1 : -1);
export const distance = (b, x) => signOf(b) * (x - Math.log(b.level)); // positive while untouched

// Chance that a Brownian bridge with fixed volatility touches the barrier within the step.
export const bridgeCrossing = (d0, d1, varDt) => (d0 <= 0 || d1 <= 0 ? 1 : Math.exp((-2 * d0 * d1) / varDt));

export class Tracker {
  constructor(barrier, x0, steps, every = 1, start = 0) {
    const n = x0.length;
    Object.assign(this, { barrier, every, n, never: steps + 1, log: Math.log(barrier.level), sign: signOf(barrier) });
    this.d = Float64Array.from(x0, (x) => distance(barrier, x));
    this.discrete = Int32Array.from(this.d, (d) => (d <= 0 ? start : this.never));
    this.sampled = this.discrete.slice();
    this.surv = Float64Array.from(this.d, (d) => (d <= 0 ? 0 : 1));
    const touched = this.d.reduce((c, d) => c + (d <= 0), 0);
    this.totals = { weight: touched, sampled: touched, discrete: touched };
    this.cdf = {};
    for (const m in this.totals) {
      this.cdf[m] = new Float64Array(steps + 1);
      this.cdf[m][start] = touched / n;
    }
  }

  // Moves to `step`, the end of an interval over which each path's log-variance was varDt.
  update(step, x, varDt, u) {
    const { d, surv, sampled, discrete, sign, log, never, n, totals } = this, watch = step % this.every === 0;
    let weight = 0, hits = 0, seen = 0;
    for (let p = 0; p < n; p++) {
      const d0 = d[p], d1 = sign * (x[p] - log);
      d[p] = d1;
      // Further away than this the probability is below 1e-15.
      if (2 * d0 * d1 < 35 * varDt[p]) {
        if (surv[p] > 0) {
          const q = bridgeCrossing(d0, d1, varDt[p]);
          weight += surv[p] * q;
          surv[p] *= 1 - q;
          if (u[p] < q && sampled[p] === never) {
            sampled[p] = step;
            hits++;
          }
        }
      }
      if (watch && d1 <= 0 && discrete[p] === never) {
        discrete[p] = step;
        seen++;
      }
    }
    totals.weight += weight;
    totals.sampled += hits;
    totals.discrete += seen;
    for (const m in totals) this.cdf[m][step] = totals[m] / n;
  }

  // Touch indicator of path p, or its touch probability when mode is "weight".
  touch(mode) {
    if (mode === "weight") return (p) => 1 - this.surv[p];
    const hit = this[mode];
    return (p) => (hit[p] === this.never ? 0 : 1);
  }
}

// P(first passage <= T) under Black-Scholes. With dt, uses the Broadie-Glasserman-Kou barrier shift.
export function analyticHit(barrier, spot, vol, T, r = 0, q = 0, dt = null) {
  const e = signOf(barrier);
  let b = Math.log(barrier.level / spot);
  if (b * e >= 0) return 1;
  if (T <= 0) return 0;
  if (dt !== null) b -= e * 0.5825971579 * vol * Math.sqrt(dt);
  const mu = r - q - 0.5 * vol ** 2, sd = vol * Math.sqrt(T);
  return normCdf((e * (b - mu * T)) / sd) + Math.exp((2 * mu * b) / vol ** 2) * normCdf((e * (b + mu * T)) / sd);
}

/* ---------- Simulation ----------
   Log-Euler in spot with volatility frozen over each step. Variance uses full truncation ("euler") or
   Andersen's quadratic-exponential scheme ("qe"). */

export function stepVariance(v, zv, h, dt, scheme) {
  const n = v.length, { kappa, theta, xi } = h, e = Math.exp(-kappa * dt);
  if (xi === 0) {
    for (let p = 0; p < n; p++) v[p] = theta + (v[p] - theta) * e;
  } else if (scheme === "euler") {
    for (let p = 0; p < n; p++) {
      const vp = Math.max(v[p], 0);
      v[p] += kappa * (theta - vp) * dt + xi * Math.sqrt(vp * dt) * zv[p];
    }
  } else {
    const a = (xi ** 2 * e * (1 - e)) / kappa, b = (theta * xi ** 2 * (1 - e) ** 2) / (2 * kappa);
    for (let p = 0; p < n; p++) {
      const m = theta + (v[p] - theta) * e, psi = (v[p] * a + b) / m ** 2;
      if (psi <= 1.5) {
        const c = 2 / psi, b2 = c - 1 + Math.sqrt(c * (c - 1));
        v[p] = (m / (1 + b2)) * (Math.sqrt(b2) + zv[p]) ** 2;
      } else {
        const q = (psi - 1) / (psi + 1);
        v[p] = (Math.max(Math.log((1 - q) / Math.max(normCdf(-zv[p]), 1e-300)), 0) * m) / (1 - q);
      }
    }
  }
}

// Volatility of log-spot at step i of a run, as a function of (log-spot, variance).
export function sigmaSlice(run, i) {
  if (run.model === "bs") return () => run.flatVol;
  const local = volSlice(run.surface, i * dtOf(run.cfg));
  if (run.model === "lv") return local;
  const cond = run.condVar.slice(i);
  return (x, v) => local(x) * Math.sqrt(Math.max(v, 0) / cond(x));
}
export const leverage = (run, i, x) => volSlice(run.surface, i * dtOf(run.cfg))(x) / Math.sqrt(run.condVar.slice(i)(x));

/* Simulates "bs", "lv" or "lsv". An LSV run without condVar calibrates the leverage function as it goes.
   store = m keeps the histories of the first m paths. start = {step, x, v} begins from given states.
   onSnap(step, x, trackers) is called at each snapshot, with the barrier state so far.
   nearWidth accumulates the volatility of survivors within that log-distance of each barrier. */
export function simulate({ model, market, surface, cfg, heston = null, condVar = null, flatVol = null, barriers = [],
  snapSteps = [], store = 0, nearWidth = 0, start = null, onSnap = null }) {
  const n = cfg.paths, dt = dtOf(cfg), root = Math.sqrt(dt), first = start?.step ?? 0, lsv = model === "lsv";
  const x = start ? Float64Array.from(start.x) : new Float64Array(n).fill(Math.log(market.spot));
  const v = !lsv ? null : start ? Float64Array.from(start.v) : new Float64Array(n).fill(heston.v0);
  const calibrating = lsv && !condVar;
  const run = {
    model, market, surface, cfg, heston, flatVol, snaps: {}, x: null, v: null, near: {}, zeroShare: 0,
    condVar: calibrating ? new ConditionalMean(cfg.steps, cfg.bandwidth, cfg.minEff) : condVar,
    trackers: Object.fromEntries(barriers.map((b) => [keyOf(b), new Tracker(b, x, cfg.steps, cfg.every, first)])),
  };
  const trackers = Object.entries(run.trackers);
  if (nearWidth) for (const [k] of trackers) run.near[k] = [0, 0, 0];
  if (store) {
    run.x = [];
    run.x[first] = Float32Array.from(x.subarray(0, store));
    if (lsv) (run.v = [])[first] = Float32Array.from(v.subarray(0, store));
  }
  const vol = new Float64Array(n), varDt = new Float64Array(n), z = new Float64Array(n), u = new Float64Array(n);
  const perp = lsv && Math.abs(heston.rho) < 1 && heston.xi > 0 ? new Float64Array(n) : null;
  const positive = calibrating ? new Float64Array(n) : null;
  const drift = (market.r - market.q) * dt, snap = new Set(snapSteps);
  let zero = 0;

  for (let i = first; i < cfg.steps; i++) {
    if (calibrating) {
      for (let p = 0; p < n; p++) positive[p] = Math.max(v[p], 0);
      run.condVar.fit(i, x, positive);
    }
    const sigma = sigmaSlice(run, i);
    for (let p = 0; p < n; p++) vol[p] = sigma(x[p], lsv ? v[p] : 0);
    if (nearWidth) {
      for (const [k, t] of trackers) {
        const acc = run.near[k];
        for (let p = 0; p < n; p++) {
          if (t.d[p] > 0 && t.d[p] < nearWidth) {
            acc[0] += t.surv[p];
            acc[1] += t.surv[p] * vol[p];
            acc[2] += t.surv[p] * vol[p] ** 2;
          }
        }
      }
    }
    draws.normal(z, cfg.seed, SPOT, i);
    for (let p = 0; p < n; p++) {
      varDt[p] = vol[p] * vol[p] * dt;
      x[p] += drift - 0.5 * varDt[p] + vol[p] * root * z[p];
    }
    if (lsv) {
      for (let p = 0; p < n; p++) if (v[p] <= 1e-10) zero++;
      const { rho } = heston, rest = Math.sqrt(1 - rho ** 2);
      if (perp) draws.normal(perp, cfg.seed, PERP, i);
      for (let p = 0; p < n; p++) z[p] = rho * z[p] + (perp ? rest * perp[p] : 0);
      stepVariance(v, z, heston, dt, cfg.scheme);
    }
    if (trackers.length) {
      draws.uniform(u, cfg.seed, BRIDGE, i);
      for (const [, t] of trackers) t.update(i + 1, x, varDt, u);
    }
    if (store) {
      run.x[i + 1] = Float32Array.from(x.subarray(0, store));
      if (lsv) run.v[i + 1] = Float32Array.from(v.subarray(0, store));
    }
    if (snap.has(i + 1)) {
      run.snaps[i + 1] = x.slice();
      onSnap?.(i + 1, x, run.trackers);
    }
  }
  run.zeroShare = zero / n / Math.max(cfg.steps - first, 1);
  return run;
}

// Fits E[v | S] on particles independent of those used for pricing.
export const calibrate = (market, surface, heston, cfg) =>
  simulate({ model: "lsv", market, surface, heston, cfg: { ...cfg, seed: cfg.seed + 1_000_003 } }).condVar;

// Discounted one-touch payoff of each path, or its conditional expectation when mode is "weight".
export function payoff(run, barrier, mode, payout) {
  const scale = payout * Math.exp(-run.market.r * run.cfg.T), touch = run.trackers[keyOf(barrier)].touch(mode);
  return (p) => scale * touch(p);
}
export const price = (run, barrier, mode, payout) => estimateOf(run.cfg.paths, payoff(run, barrier, mode, payout));
export function gap(lsv, lv, barrier, mode, payout, n = lv.cfg.paths) {
  const a = payoff(lv, barrier, mode, payout), b = payoff(lsv, barrier, mode, payout);
  return estimateOf(n, (p) => b(p) - a(p));
}

// Walks through stored paths, calling visit(step, x, vol, tracker) with the tracker as of that step.
export function replay(run, barrier, visit) {
  const { cfg } = run, m = run.x[0].length, dt = dtOf(cfg);
  const tracker = new Tracker(barrier, run.x[0], cfg.steps, cfg.every);
  const vol = new Float64Array(m), varDt = new Float64Array(m), u = new Float64Array(m);
  for (let i = 0; i < cfg.steps; i++) {
    const sigma = sigmaSlice(run, i), x = run.x[i], v = run.v?.[i];
    for (let p = 0; p < m; p++) {
      vol[p] = sigma(x[p], v ? v[p] : 0);
      varDt[p] = vol[p] ** 2 * dt;
    }
    if (visit(i, x, vol, tracker) === false) return;
    draws.uniform(u, cfg.seed, BRIDGE, i);
    tracker.update(i + 1, run.x[i + 1], varDt, u);
  }
}

/* ---------- PDE references: LV prices without sampling noise ---------- */

// One theta-scheme step of dV/dtau = A V for tridiagonal A, solved in place by elimination.
function march(V, lower, diag, upper, dt, theta, left, right, rhs, work) {
  const n = V.length, e = (1 - theta) * dt, i = theta * dt;
  for (let j = 1; j < n - 1; j++) rhs[j] = V[j] + e * (lower[j] * V[j - 1] + diag[j] * V[j] + upper[j] * V[j + 1]);
  rhs[1] += i * lower[1] * left;
  rhs[n - 2] += i * upper[n - 2] * right;
  let beta = 1 - i * diag[1];
  V[1] = rhs[1] / beta;
  for (let j = 2; j < n - 1; j++) {
    work[j] = (-i * upper[j - 1]) / beta;
    beta = 1 - i * diag[j] + i * lower[j] * work[j];
    V[j] = (rhs[j] + i * lower[j] * V[j - 1]) / beta;
  }
  for (let j = n - 3; j >= 1; j--) V[j] -= work[j + 1] * V[j + 1];
  V[0] = left;
  V[n - 1] = right;
}

// Call prices for every strike by the forward (Dupire) equation: {K, logK, prices: [one array per maturity]}.
export function dupireCalls(market, surface, maturities, stepsPerYear = 500, nodes = 1201) {
  const { spot, r, q } = market, mid = Math.log(spot), width = 3.2 * Math.sqrt(Math.max(...maturities, 0.08));
  const k = linspace(mid - width, mid + 0.7 * width, nodes);
  let at = 0;
  for (let j = 0; j < nodes; j++) if (Math.abs(k[j] - mid) < Math.abs(k[at] - mid)) at = j;
  const shift = mid - k[at];
  for (let j = 0; j < nodes; j++) k[j] += shift;
  const K = k.map(Math.exp), dk = k[1] - k[0];
  const c = Float64Array.from(K, (s) => Math.max(spot - s, 0));
  c[at] = (spot * dk) / 8; // cell-averaged kink
  const [lo, di, up, rhs, work] = Array.from({ length: 5 }, () => new Float64Array(nodes));
  const prices = [];
  let t = 0;
  for (const target of maturities) {
    const n = Math.max(Math.ceil((target - t) * stepsPerYear), 4), dt = (target - t) / n;
    for (let s = 0; s < n; s++) {
      // Damp the payoff kink with four implicit quarter steps, then use Crank-Nicolson.
      const [parts, theta] = t < 2.5 / stepsPerYear ? [4, 1] : [1, 0.5], h = dt / parts;
      for (let m = 0; m < parts; m++) {
        const vol = volSlice(surface, t + 0.5 * h);
        for (let j = 1; j < nodes - 1; j++) {
          const a = 0.5 * vol(k[j]) ** 2, b = -a - (r - q);
          lo[j] = a / dk ** 2 - b / (2 * dk);
          up[j] = a / dk ** 2 + b / (2 * dk);
          di[j] = (-2 * a) / dk ** 2 - q;
        }
        t += h;
        march(c, lo, di, up, h, theta, spot * Math.exp(-q * t) - K[0] * Math.exp(-r * t), 0, rhs, work);
      }
    }
    prices.push(c.slice());
  }
  return { K, logK: k, prices };
}

/* Value of a claim that pays terminal(S) at maturity if the barrier is never touched, and is worth edge(tau)
   on the barrier with tau years left. volAt(t) returns the volatility as a function of log-spot.
   Returns {price, x, G}; G[i] holds S^2 * Gamma at time step i when wantGrid is set. */
export function barrierPde(market, volAt, barrier, T, steps, { terminal = null, edge = () => 0, nodes = 801, substeps = 2, wantGrid = false } = {}) {
  const { r, q } = market, b = Math.log(barrier.level), x0 = Math.log(market.spot), down = barrier.kind === "down";
  if (distance(barrier, x0) <= 0) return { price: edge(T) };
  const far = Math.abs(x0 - b) + 2 * Math.sqrt(T) * (down ? 0.45 : 1);
  const x = down ? linspace(b, b + far, nodes) : linspace(b - far, b, nodes);
  const dx = x[1] - x[0], dt = T / steps, V = new Float64Array(nodes), G = wantGrid ? [] : null;
  const [lo, di, up, rhs, work] = Array.from({ length: 5 }, () => new Float64Array(nodes));
  if (terminal) for (let j = 1; j < nodes - 1; j++) V[j] = terminal(Math.exp(x[j]));
  for (let i = steps - 1; i >= 0; i--) {
    const [parts, theta] = i >= steps - 2 ? [4, 1] : [substeps, 0.5], h = dt / parts;
    for (let m = 0; m < parts; m++) {
      const vol = volAt((i + 1) * dt - (m + 0.5) * h);
      for (let j = 1; j < nodes - 1; j++) {
        const a = 0.5 * vol(x[j]) ** 2, c = -a + r - q;
        lo[j] = a / dx ** 2 - c / (2 * dx);
        up[j] = a / dx ** 2 + c / (2 * dx);
        di[j] = (-2 * a) / dx ** 2 - r;
      }
      const value = edge(T - (i + 1) * dt + (m + 1) * h);
      march(V, lo, di, up, h, theta, down ? value : 0, down ? 0 : value, rhs, work);
    }
    if (wantGrid) {
      const g = (G[i] = new Float64Array(nodes));
      for (let j = 1; j < nodes - 1; j++)
        g[j] = (V[j + 1] - 2 * V[j] + V[j - 1]) / dx ** 2 - (V[j + 1] - V[j - 1]) / (2 * dx);
      g[0] = g[1];
      g[nodes - 1] = g[nodes - 2];
    }
  }
  return { price: interp(x0, x, V), x, G };
}
// Continuously monitored one-touch paid at maturity.
export const oneTouch = (market, volAt, barrier, T, steps, payout = 100, options = {}) =>
  barrierPde(market, volAt, barrier, T, steps, { edge: (tau) => payout * Math.exp(-market.r * tau), ...options });
export const lvOneTouch = (market, surface, barrier, T, steps, payout) =>
  oneTouch(market, (t) => volSlice(surface, t), barrier, T, steps, payout).price;

/* ---------- Vanillas ---------- */

const MATURITIES = { "1M": 1 / 12, "3M": 0.25, "6M": 0.5, "1Y": 1, "2Y": 2 };
const Z_GRID = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5]; // strikes in standard deviations

export function bsPrice(F, K, T, vol, df, call) {
  const sd = Math.max(vol * Math.sqrt(T), 1e-12), d1 = Math.log(F / K) / sd + 0.5 * sd;
  const c = df * (F * normCdf(d1) - K * normCdf(d1 - sd));
  return call ? c : c - df * (F - K);
}
export function bsVega(F, K, T, vol, df) {
  const sd = Math.max(vol * Math.sqrt(T), 1e-12), d1 = Math.log(F / K) / sd + 0.5 * sd;
  return (df * F * Math.sqrt(T) * Math.exp(-0.5 * d1 ** 2)) / Math.sqrt(2 * Math.PI);
}
// Bisection. NaN where the price is outside the no-arbitrage bounds.
export function impliedVol(value, F, K, T, df, call) {
  let lo = 1e-4, hi = 5;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (bsPrice(F, K, T, mid, df, call) > value) hi = mid;
    else lo = mid;
  }
  const vol = 0.5 * (lo + hi);
  return vol < 2e-4 || vol > 4.99 ? NaN : vol;
}
// Implied vols and standard errors from simulated spots, using out-of-the-money options.
export function smile(s, F, strikes, T, df) {
  const iv = [], se = [];
  for (const K of strikes) {
    const call = K >= F, sign = call ? 1 : -1;
    const [m, e] = estimateOf(s.length, (p) => df * Math.max(sign * (s[p] - K), 0), 0);
    const vol = impliedVol(m, F, K, T, df, call);
    iv.push(vol);
    se.push(e / bsVega(F, K, T, Number.isNaN(vol) ? 0.2 : vol, df));
  }
  return { iv, se };
}
// Steps of the standard maturities that fit in the horizon, as [name, step].
export const snapList = (cfg) =>
  Object.entries(MATURITIES).filter(([, t]) => t <= cfg.T + 1e-9 && stepAt(cfg, t) >= 1).map(([name, t]) => [name, stepAt(cfg, t)]);
export const snapSteps = (cfg) => snapList(cfg).map(([, s]) => s);

const levels = (market, T) => [market.spot * Math.exp((market.r - market.q) * T), Math.exp(-market.r * T)];

/* RMS and largest LSV-LV implied vol gap, in bp, over the standard maturities and strikes. `flagged` counts the
   gaps that exceed both tolBp and three paired standard errors. */
export function vanillaError(lv, lsv, tolBp = 25) {
  const gaps = [];
  let flagged = 0;
  for (const [, step] of snapList(lv.cfg)) {
    const T = step * dtOf(lv.cfg), [F, df] = levels(lv.market, T), K = Z_GRID.map((z) => F * Math.exp(z * 0.2 * Math.sqrt(T)));
    const s = lv.snaps[step].map(Math.exp), u = lsv.snaps[step].map(Math.exp), a = smile(s, F, K, T, df).iv, b = smile(u, F, K, T, df).iv;
    K.forEach((k, j) => {
      const sign = k >= F ? 1 : -1, [, se] = estimateOf(s.length, (p) => df * (Math.max(sign * (u[p] - k), 0) - Math.max(sign * (s[p] - k), 0)), 0);
      gaps.push(1e4 * (b[j] - a[j]));
      if (Math.abs(gaps.at(-1)) > Math.max(tolBp, (3e4 * se) / bsVega(F, k, T, a[j], df))) flagged++;
    });
  }
  return { ...gapSummary(gaps), flagged };
}
function gapSummary(gaps) {
  const g = gaps.filter((v) => !Number.isNaN(v));
  return { rms: Math.sqrt(mean(g.map((v) => v * v))), worst: Math.max(...g.map(Math.abs)) };
}

/* Compares LV and LSV vanillas with each other and with the Dupire PDE. A point is flagged when
   |LSV - LV| exceeds both tolBp and three paired standard errors. */
export function calibrationReport(lv, lsv, extraStrike, tolBp) {
  const { market, cfg } = lv, n = cfg.paths, list = snapList(cfg), rows = [], martingale = [], flags = [];
  const pde = dupireCalls(market, lv.surface, list.map(([, s]) => s * dtOf(cfg)));
  list.forEach(([maturity, step], m) => {
    const T = step * dtOf(cfg), [F, df] = levels(market, T);
    const K = unique([...Z_GRID.map((z) => F * Math.exp(z * 0.2 * Math.sqrt(T))),
      ...(Math.abs(Math.log(extraStrike / F)) < 0.5 * Math.sqrt(T) ? [extraStrike] : [])].map((k) => rint(100 * k) / 100));
    const a = lv.snaps[step].map(Math.exp), b = lsv.snaps[step].map(Math.exp);
    const sa = smile(a, F, K, T, df), sb = smile(b, F, K, T, df);
    const refK = [], refIv = []; // implied vol is far smoother in strike than price, so interpolate that
    pde.K.forEach((k, j) => {
      if (k <= K[0] * 0.95 || k >= K.at(-1) * 1.05) return;
      const call = k >= F;
      refK.push(k);
      refIv.push(impliedVol(pde.prices[m][j] - (call ? 0 : df * (F - k)), F, k, T, df, call));
    });
    K.forEach((k, j) => {
      const sign = k >= F ? 1 : -1, pdeIv = interp(k, refK, refIv), vega = bsVega(F, k, T, pdeIv, df);
      const [, se] = estimateOf(n, (p) => df * (Math.max(sign * (b[p] - k), 0) - Math.max(sign * (a[p] - k), 0)), 0);
      const [dig, digSe] = estimateOf(n, (p) => df * ((b[p] > k) - (a[p] > k)), 0);
      const call = (s) => estimateOf(n, (p) => df * Math.max(s[p] - k, 0))[0], digital = (s) => df * estimateOf(n, (p) => +(s[p] > k))[0];
      const row = {
        maturity, T, strike: k, pdeIv, lvIv: sa.iv[j], lsvIv: sb.iv[j],
        pdeCall: interp(Math.log(k), pde.logK, pde.prices[m]), lvCall: call(a), lsvCall: call(b),
        lvPde: 1e4 * (sa.iv[j] - pdeIv), lvSe: 1e4 * sa.se[j], lsvPde: 1e4 * (sb.iv[j] - pdeIv), lsvSe: 1e4 * sb.se[j],
        diff: 1e4 * (sb.iv[j] - sa.iv[j]), paired: (1e4 * se) / vega,
        lvDigital: digital(a), lsvDigital: digital(b), digital: dig, digitalSe: digSe,
      };
      row.flag = Math.abs(row.diff) > Math.max(tolBp, 3 * row.paired);
      if (row.flag) flags.push(`${maturity} strike ${k}: LSV − LV is ${row.diff.toFixed(0)} bp`);
      rows.push(row);
    });
    for (const [model, s] of [["LV", a], ["LSV", b]]) {
      const [avg, e] = estimateOf(n, (p) => s[p], 0), err = avg / F - 1, se = e / F;
      martingale.push({ maturity, model, mean: avg, forward: F, error: 1e4 * err, se: 1e4 * se, z: err / se });
      if (Math.abs(err) > 4 * se) flags.push(`${maturity} ${model}: the forward is off by ${(err / se).toFixed(1)} standard errors`);
    }
  });
  return { rows, martingale, flags, ...gapSummary(rows.map((r) => r.diff)) };
}
