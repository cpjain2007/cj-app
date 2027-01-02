# CJ

A web app that installs on the iPhone Home Screen and works offline.
Plain HTML, CSS and JavaScript: there is no build step and nothing to install.

- `index.html`: every screen (Home, Knowledge, BS probability, Tasks)
- `app.js`: navigation and the calculator
- `black-scholes.js`: the formulas, ported from `learning-dash/models/black_scholes.py`
- `chart.js`: the charts on that screen
- `dom.js`: helpers shared by the screens
- `lab/`: LV against LSV one-touch pricing, ported from `lv-lsv-lab`
  - `engine.js`, `analysis.js`: the calculations. They give the same numbers as the Python version when fed the same random draws
  - `knockin.js`, `ki-page.js`: the American knock-in put, with grids over vol of vol, correlation, maturity and barrier
  - `ui.js`: building blocks shared by both pages
  - `worker.js`: runs them in the background so the screen stays responsive
  - `lab.js`, `plot.js`, `lab.css`: the pages and their charts
- `sw.js`: offline support
- `tasks.js`: shared task lists, stored in Firebase
- `firestore.rules`: who can see and change lists. This is what keeps them private
- `firebase-config.js`: which Firebase project to use

## Add a topic under Knowledge

1. In `index.html`, add a link card to the `knowledge` section and a new `<section data-screen="...">`.
2. In `app.js`, add the screen to `SCREENS`.
3. If you add files, list them in `sw.js` so they work offline.

## Put it on an iPhone

The folder must be hosted on an https address. Open that address in Safari, tap Share,
then **Add to Home Screen**.
