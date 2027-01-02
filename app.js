import * as bs from "./black-scholes.js";
import { drawChart } from "./chart.js";
import { numberField, parse, trim } from "./dom.js";

const $ = (id) => document.getElementById(id);

/* ---------- Screens ---------- */

const SCREENS = {
  "#/": { name: "home", title: "CJ" },
  "#/knowledge": { name: "knowledge", title: "Knowledge", parent: "#/" },
  "#/knowledge/bs-probability": { name: "bs-probability", title: "BS probability", parent: "#/knowledge" },
  "#/knowledge/ki-put": { name: "ki-put", title: "American KI put", parent: "#/knowledge" },
};

function findScreen(hash) {
  const page = hash.match(/^#\/knowledge\/barrier-lab(?:\/([\w-]+))?$/);
  if (page) return { name: "barrier-lab", title: "Barrier lab", parent: page[1] ? "#/knowledge/barrier-lab" : "#/knowledge", page: page[1] ?? null };
  const list = hash.match(/^#\/tasks(?:\/(\w+))?$/);
  if (!list) return SCREENS[hash] ?? SCREENS["#/"];
  return { name: "tasks", title: "Tasks", parent: list[1] ? "#/tasks" : "#/", listId: list[1] ?? null };
}

// tasks.js and the Firebase code are large, so they load only when Tasks is first opened.
let tasks = null;

// Links in account emails open the app with ?mode=...&oobCode=...
let emailLink = new URLSearchParams(location.search);
if (emailLink.has("oobCode")) history.replaceState(null, "", "#/tasks");
else emailLink = null;

async function showTasks(screen) {
  try {
    tasks ??= await import("./tasks.js");
  } catch {
    $("tasks-view").textContent = "Tasks could not load. Connect to the internet and reopen the app.";
    return;
  }
  if (location.hash !== screen.hash) return;
  if (emailLink) tasks.showEmailLink(emailLink);
  else tasks.show(screen.listId);
  emailLink = null;
}

// The barrier lab is also loaded only when first opened.
let lab = null;

async function showLab({ page, hash }) {
  try {
    lab ??= await import("./barrier-lab/lab.js");
  } catch {
    $("lab-view").textContent = "The barrier lab could not load. Connect to the internet and reopen the app.";
    return;
  }
  if (location.hash === hash) $("title").textContent = lab.show($("lab-view"), page);
}

let kiPut = null;
async function showKiPut() {
  try {
    kiPut ??= await import("./barrier-lab/ki-page.js");
  } catch {
    $("ki-view").textContent = "This page could not load. Connect to the internet and reopen the app.";
    return;
  }
  if (location.hash === "#/knowledge/ki-put") kiPut.show($("ki-view"));
}

function showScreen() {
  const screen = findScreen(location.hash);
  for (const s of document.querySelectorAll("[data-screen]")) s.hidden = s.dataset.screen !== screen.name;
  $("title").textContent = screen.title;
  $("back").hidden = !screen.parent;
  if (screen.parent) {
    $("back").href = screen.parent;
    $("back-label").textContent = screen.parent === "#/" ? "Home" : findScreen(screen.parent).title;
  }
  scrollTo(0, 0);
  if (screen.name === "bs-probability") update();
  if (screen.name === "barrier-lab") showLab({ ...screen, hash: location.hash });
  if (screen.name === "ki-put") showKiPut();
  if (screen.name === "tasks") showTasks({ ...screen, hash: location.hash });
  else tasks?.hide();
}

/* ---------- BS probability ---------- */

const FIELDS = [
  { id: "vol", label: "Volatility (%)", value: 20, min: 0.5, max: 300, step: 1, slider: true },
  { id: "vol2", label: "Compare with volatility (%)", value: 40, min: 0.5, max: 300, step: 1, slider: true },
  { id: "spot", label: "Current spot", value: 100, min: 0.01, max: 1e9, step: 1 },
  { id: "target", label: "Target (% of spot)", value: 100, min: 1, max: 1000, step: 5 },
  { id: "years", label: "Horizon (years)", value: 1, min: 0.01, max: 50, step: 0.25 },
  { id: "rate", label: "Annual rate (%)", value: 0, min: -50, max: 100, step: 0.5 },
  { id: "repo", label: "Annual repo (%)", value: 0, min: -50, max: 100, step: 0.5 },
];
const TABLE_VOLS = [5, 10, 20, 30, 40, 60, 80, 100];

const pct = (p) => `${(100 * p).toFixed(1)}%`;
const money = (v) =>
  v >= 1e7
    ? v.toLocaleString("en-US", { notation: v < 1e15 ? "compact" : "scientific", maximumFractionDigits: 2 })
    : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function update() {
  const v = {};
  let problem = "";
  for (const f of FIELDS) {
    v[f.id] = parse($(f.id).value);
    const bad = !(v[f.id] >= f.min && v[f.id] <= f.max);
    $(f.id).setAttribute("aria-invalid", bad);
    if (bad && !problem) problem = `${f.label} must be between ${f.min} and ${f.max.toLocaleString("en-US")}.`;
  }
  $("message").hidden = !problem;
  $("message").textContent = problem;
  $("results").hidden = $("charts").hidden = Boolean(problem);
  if (problem) return;

  const { spot, years, vol, vol2 } = v;
  const market = [years, v.rate / 100, v.repo / 100];
  const target = (spot * v.target) / 100;
  const prob = (volPct, level = target) => bs.probAbove(spot, level, volPct / 100, ...market);
  const p1 = prob(vol), p2 = prob(vol2);
  const change = 100 * (p2 - p1);

  $("name1").textContent = `At ${trim(vol)}% volatility`;
  $("name2").textContent = `At ${trim(vol2)}% volatility`;
  $("p1").textContent = pct(p1);
  $("p2").textContent = pct(p2);
  $("summary").textContent =
    `Chance spot is above ${money(target)} in ${trim(years)}y. ` +
    `Change: ${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(1)} pts. ` +
    `Forward: ${money(bs.forward(spot, ...market))}.`;

  const top = Math.max(100, 1.25 * vol, 1.25 * vol2);
  const vols = Array.from({ length: 201 }, (_, i) => 0.5 + (i * (top - 0.5)) / 200);
  drawChart($("chart-vol"), {
    label: "Line chart of probability against volatility",
    xs: vols, xRange: [0, top], yMax: 1, xTitle: "Annual volatility (%)",
    yTicks: [0, 0.25, 0.5, 0.75, 1], yFormat: (y) => `${100 * y}%`,
    lines: [{ ys: vols.map((x) => prob(x)), cls: "neutral" }],
    dots: [{ x: vol, y: p1, cls: "s1" }, { x: vol2, y: p2, cls: "s2" }],
    onRead: (x) => {
      $("read-vol").textContent =
        x === null ? "Drag across the chart to read values." : `${Math.max(x, 0.5).toFixed(1)}% volatility: ${pct(prob(Math.max(x, 0.5)))}`;
    },
  });

  const edge = (z, pick) => pick(...[vol, vol2].map((s) => bs.levelAt(z, spot, s / 100, ...market)));
  const low = Math.min(edge(-2.88, Math.min), 0.95 * target);
  const high = Math.max(edge(1.96, Math.max), 1.05 * target);
  const levels = [...Array.from({ length: 401 }, (_, i) => low * (high / low) ** (i / 400)), target].sort((a, b) => a - b);
  const lines = [[vol, "s1"], [vol2, "s2"]].map(([s, cls]) => ({
    cls, ys: levels.map((x) => bs.density(x, spot, s / 100, ...market)),
  }));
  drawChart($("chart-dist"), {
    label: "Distribution of the future spot at both volatilities",
    xs: levels, xRange: [low, high], yMax: 1.05 * Math.max(...lines.flatMap((l) => l.ys)), xTitle: "Future spot",
    lines, shade: { from: target }, marker: { x: target, text: `Target ${money(target)}` },
    onRead: (x) => {
      $("read-dist").textContent =
        x === null ? "Drag across the chart to read values."
          : `Above ${money(x)}: ${pct(prob(vol, x))} at ${trim(vol)}% vol, ${pct(prob(vol2, x))} at ${trim(vol2)}%`;
    },
  });

  $("rows").innerHTML = TABLE_VOLS.map((x) => `<tr><td>${x}%</td><td>${pct(prob(x))}</td></tr>`).join("");
}

/* ---------- Start ---------- */

$("inputs").append(...FIELDS.map((f) => numberField(f, update)));
addEventListener("hashchange", showScreen);
let width = innerWidth;
addEventListener("resize", () => {
  // The iPhone keyboard also fires resize; only a width change needs a redraw.
  if (innerWidth !== width) {
    width = innerWidth;
    if (!document.querySelector('[data-screen="bs-probability"]').hidden) update();
  }
});
showScreen();
navigator.serviceWorker?.register("sw.js");
