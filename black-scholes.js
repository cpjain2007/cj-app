// Black-Scholes terminal distribution. Rates and volatilities are decimals, continuously compounded.
// JavaScript port of learning-dash/models/black_scholes.py.

export const normPdf = (x) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

// Hart's double-precision algorithm, as given by West (2005).
export function normCdf(x) {
  const z = Math.abs(x);
  let tail = 0;
  if (z <= 37) {
    const e = Math.exp((-z * z) / 2);
    if (z < 7.07106781186547) {
      const a = [3.52624965998911e-2, 0.700383064443688, 6.37396220353165, 33.912866078383,
        112.079291497871, 221.213596169931, 220.206867912376];
      const b = [8.83883476483184e-2, 1.75566716318264, 16.064177579207, 86.7807322029461,
        296.564248779674, 637.333633378831, 793.826512519948, 440.413735824752];
      const poly = (c) => c.reduce((sum, k) => sum * z + k, 0);
      tail = (e * poly(a)) / poly(b);
    } else {
      tail = e / (z + 1 / (z + 2 / (z + 3 / (z + 4 / (z + 0.65))))) / 2.506628274631;
    }
  }
  return x > 0 ? 1 - tail : tail;
}

export const forward = (spot, years, rate, repo) => spot * Math.exp((rate - repo) * years);

const d2 = (spot, target, vol, years, rate, repo) =>
  (Math.log(spot / target) + (rate - repo - vol ** 2 / 2) * years) / (vol * Math.sqrt(years));

// P(S_T > target)
export const probAbove = (...args) => normCdf(d2(...args));

export const density = (level, spot, vol, years, rate, repo) =>
  normPdf(d2(spot, level, vol, years, rate, repo)) / (level * vol * Math.sqrt(years));

// Level that is z standard deviations from the median, in log terms.
export const levelAt = (z, spot, vol, years, rate, repo) =>
  spot * Math.exp((rate - repo - vol ** 2 / 2) * years + vol * Math.sqrt(years) * z);
