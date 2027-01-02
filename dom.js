// Small helpers shared by the screens.

// Builds an element. Text is always inserted as text, never as HTML, because other people write some of it.
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null));
  return node;
}

export const button = (text, onclick, className = "button") => h("button", { type: "button", className, onclick }, text);

// Reads typed numbers, accepting a decimal comma and a true minus sign. NaN if it is not a number.
export const parse = (text) => (text.trim() === "" ? NaN : Number(text.trim().replace(",", ".").replace("−", "-")));
export const trim = (v) => String(Number(v.toFixed(4)));

/* A number with minus and plus buttons, and a slider if f.slider is set.
   f: {id, label, value, min, max, step, slider?} */
export function numberField(f, onchange) {
  const input = h("input", { id: f.id, type: "text", inputMode: "decimal", autocomplete: "off", enterKeyHint: "done", value: trim(f.value) });
  const slider = f.slider ? h("input", { type: "range", min: 1, max: 100, value: f.value, "aria-label": `${f.label} slider` }) : null;
  const set = (v) => {
    input.value = trim(v);
    if (slider) slider.value = v;
    onchange();
  };
  const bump = (by) => () => {
    const now = parse(input.value);
    set(Math.min(f.max, Math.max(f.min, (Number.isFinite(now) ? now : f.value) + by)));
  };
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (e) => e.key === "Enter" && input.blur());
  input.addEventListener("input", () => {
    if (slider) slider.value = parse(input.value);
    onchange();
  });
  slider?.addEventListener("input", () => set(Number(slider.value)));
  return h("div", { className: "field" },
    h("label", { htmlFor: f.id }, f.label),
    h("div", { className: "stepper" },
      h("button", { type: "button", "aria-label": `Decrease ${f.label}`, onclick: bump(-f.step) }, "−"),
      input,
      h("button", { type: "button", "aria-label": `Increase ${f.label}`, onclick: bump(f.step) }, "+")),
    slider);
}
