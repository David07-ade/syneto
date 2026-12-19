// Demo page: runs the same pattern through the built-in RegExp and Steady, each in its own worker.
// The built-in engine's worker is terminated if it runs too long, which is the only way to stop it.
import { ATTACKS } from "../examples/attacks.js";

const LIMIT_MS = 15000;
const $ = (id) => document.getElementById(id);
const ui = {
  preset: $("preset"), note: $("presetNote"), pattern: $("pattern"), flags: $("flags"), text: $("text"),
  size: $("size"), sizeOut: $("sizeOut"), sizeField: $("sizeField"), run: $("run"), stop: $("stop"),
  builtin: $("builtin"), builtinClock: $("builtinClock"), builtinOut: $("builtinOut"), frost: $("frost"),
  steady: $("steady"), steadyClock: $("steadyClock"), steadyOut: $("steadyOut"), pulse: $("pulsePath"), verdict: $("verdict"),
};

// Presets: the attacks, sized so the built-in engine visibly hangs, plus ordinary patterns that show identical results.
const ORDINARY = [
  { name: "Ordinary: dates with named groups", pattern: "(?<year>\\d{4})-(?<month>\\d\\d)-(?<day>\\d\\d)", flags: "", text: "Kickoff 2026-12-18, deadline 2026-12-21." },
  { name: "Ordinary: price after a currency sign (lookbehind)", pattern: "(?<=[$€£])(\\d+)(?:\\.(\\d\\d))?", flags: "", text: "Total: €129.99 incl. tax" },
  { name: "Ordinary: password rules (lookaheads)", pattern: "^(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}$", flags: "", text: "Correct1Horse" },
];
const presets = [
  ...ATTACKS.map((a) => ({ ...a, attackable: true, size: a.growth === "exponential" ? 31 : a.growth === "cubic" ? 3000 : 40000 })),
  ...ORDINARY,
];
for (const [i, p] of presets.entries()) ui.preset.add(new Option(p.name, String(i)));

const sizeRange = (p) => (p.growth === "exponential" ? [10, 60] : p.growth === "cubic" ? [500, 20000] : [5000, 200000]);
const preview = (s) => (s.length > 120 ? `${s.slice(0, 60)}… (${s.length.toLocaleString("en")} characters) …${s.slice(-20)}` : s);
let fullText = "";

function choosePreset() {
  const p = presets[Number(ui.preset.value)];
  ui.pattern.value = p.pattern;
  ui.flags.value = p.flags;
  ui.note.textContent = p.source ?? "Same pattern, same answer from both engines.";
  ui.sizeField.hidden = !p.attackable;
  if (p.attackable) {
    const [min, max] = sizeRange(p);
    ui.size.min = String(min);
    ui.size.max = String(max);
    ui.size.step = p.growth === "exponential" ? "1" : String(min);
    ui.size.value = String(p.size);
    setAttackText();
  } else {
    fullText = p.text;
    ui.text.value = p.text;
    ui.text.readOnly = false;
  }
}
function setAttackText() {
  const p = presets[Number(ui.preset.value)];
  fullText = p.attack(Number(ui.size.value));
  ui.sizeOut.textContent = Number(ui.size.value).toLocaleString("en");
  ui.text.value = preview(fullText);
  ui.text.readOnly = fullText.length > 120;
}
ui.preset.addEventListener("change", choosePreset);
ui.size.addEventListener("input", setAttackText);
ui.text.addEventListener("input", () => {
  if (!ui.text.readOnly) fullText = ui.text.value;
});

// ---- running ----
let builtinWorker = null;
let steadyWorker = null;
let timer = 0;

const BUILTIN_SOURCE = `onmessage = ({ data: { pattern, flags, text } }) => {
  let re;
  try { re = new RegExp(pattern, flags); } catch (e) { postMessage({ ok: false, error: e.message }); return; }
  const t0 = performance.now();
  const m = re.exec(text);
  postMessage({ ok: true, ms: performance.now() - t0, result: m && { match: [...m], index: m.index, groups: m.groups ? { ...m.groups } : null } });
};`;
const builtinUrl = URL.createObjectURL(new Blob([BUILTIN_SOURCE], { type: "text/javascript" }));

function fmtMs(ms) {
  if (ms < 1) return "< 1 ms";
  if (ms < 1000) return `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}
function describe(result) {
  if (!result) return "No match.";
  const groups = result.match.slice(1).map((g, i) => `$${i + 1} = ${g === null || g === undefined ? "undefined" : JSON.stringify(preview(g))}`);
  const named = result.groups ? Object.entries(result.groups).map(([k, v]) => `${k} = ${v === undefined || v === null ? "undefined" : JSON.stringify(v)}`) : [];
  return [`Match ${JSON.stringify(preview(result.match[0]))} at index ${result.index}.`, ...groups, ...named].join("\n");
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function stopBuiltin(reason) {
  if (builtinWorker) builtinWorker.terminate();
  builtinWorker = null;
  cancelAnimationFrame(timer);
  ui.stop.hidden = true;
  if (reason) {
    ui.builtin.classList.add("frozen");
    ui.builtinOut.textContent = reason;
  }
}

function run() {
  stopBuiltin();
  steadyWorker?.terminate();
  const pattern = ui.pattern.value;
  const flags = ui.flags.value;
  const text = ui.text.readOnly ? fullText : ui.text.value;
  ui.builtin.classList.remove("frozen", "done");
  ui.steady.classList.remove("done");
  ui.frost.style.setProperty("--ice", "0");
  ui.verdict.textContent = "";
  ui.builtinOut.textContent = "Running…";
  ui.steadyOut.textContent = "Running…";
  let builtinResult;
  let steadyResult;
  const settle = () => {
    if (!builtinResult || !steadyResult) return;
    if (builtinResult === "frozen") {
      ui.verdict.textContent = steadyResult.ok
        ? `RegExp gave up after ${LIMIT_MS / 1000} seconds. Steady answered in ${fmtMs(steadyResult.ms)}.`
        : "";
    } else if (builtinResult.ok && steadyResult.ok) {
      ui.verdict.textContent = same(builtinResult.result, steadyResult.result) ? "Both engines gave identical results." : "The results differ. Please report this pattern.";
    }
  };

  // Steady
  steadyWorker = new Worker(new URL("./steady-worker.js", import.meta.url), { type: "module" });
  const s0 = performance.now();
  steadyWorker.onmessage = ({ data }) => {
    steadyResult = data;
    ui.steady.classList.add("done");
    if (data.ok) {
      ui.steadyClock.textContent = fmtMs(data.ms);
      ui.steadyOut.textContent = `${describe(data.result)}\n${data.steps.toLocaleString("en")} VM steps for ${text.length.toLocaleString("en")} characters.`;
      drawPulse(data.steps, text.length);
    } else {
      ui.steadyClock.textContent = "–";
      ui.steadyOut.textContent = data.code === "unsupported" || data.code === "too-large" ? `Refused: ${data.error}` : data.error;
    }
    settle();
  };
  steadyWorker.postMessage({ pattern, flags, text });
  void s0;

  // Built-in
  builtinWorker = new Worker(builtinUrl);
  const b0 = performance.now();
  ui.stop.hidden = false;
  const tick = () => {
    const ms = performance.now() - b0;
    ui.builtinClock.textContent = fmtMs(ms);
    ui.frost.style.setProperty("--ice", String(Math.min(1, ms / LIMIT_MS)));
    if (ms > LIMIT_MS) {
      builtinResult = "frozen";
      stopBuiltin(`Still backtracking after ${LIMIT_MS / 1000} seconds, so the worker was stopped. On this input it would need far longer: each extra character can double the time.`);
      settle();
      return;
    }
    timer = requestAnimationFrame(tick);
  };
  timer = requestAnimationFrame(tick);
  builtinWorker.onmessage = ({ data }) => {
    builtinResult = data;
    stopBuiltin();
    ui.builtin.classList.add("done");
    ui.builtinClock.textContent = data.ok ? fmtMs(data.ms) : "–";
    ui.builtinOut.textContent = data.ok ? describe(data.result) : data.error;
    settle();
  };
  builtinWorker.postMessage({ pattern, flags, text });
}

/** A flat line with one small blip: Steady's work is level, character after character. */
function drawPulse(steps, n) {
  const perChar = n ? steps / n : 0;
  const h = Math.max(4, Math.min(16, perChar / 4));
  ui.pulse.setAttribute("d", `M0 20 H120 L132 ${20 - h} L144 ${20 + h} L156 20 H300`);
}

ui.run.addEventListener("click", run);
ui.stop.addEventListener("click", () => {
  stopBuiltin("Stopped by you.");
});
choosePreset();
