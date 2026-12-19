// Playground: live matches, both engines, ReDoS check and growth test.
// Syneto and the analysis run in a module worker; the built-in RegExp runs in its own worker,
// replaced if it takes too long, so no pattern can freeze the page.
import { profile, toMarkdown, toJSON, toCSV, attackInput, SIZES } from "../src/tools/profile.js";

const $ = (id) => document.getElementById(id);
const ui = {
  pattern: $("pattern"), flags: $("flags"), text: $("text"), error: $("error"),
  count: $("count"), highlight: $("highlight"), groups: $("groups"),
  synetoMetric: $("synetoMetric"), nativeMetric: $("nativeMetric"), agree: $("agree"),
  risk: $("risk"), riskBadge: $("riskBadge"),
  growthRun: $("growthRun"), growthNote: $("growthNote"), chart: $("chart"), growthTable: $("growthTable"), exports: $("exports"),
};
const LIVE_LIMIT_MS = 2000;
const GROWTH_LIMIT_MS = 3000;

// ---- workers ----

const synetoWorker = new Worker(new URL("./playground-worker.js", import.meta.url), { type: "module" });
const NATIVE_SOURCE = `onmessage = ({ data: { id, pattern, flags, text, mode } }) => {
  let re;
  try { re = new RegExp(pattern, mode === "list" && !flags.includes("g") ? flags + "g" : flags); }
  catch (e) { postMessage({ id, ok: false, error: e.message }); return; }
  const t0 = performance.now();
  if (mode === "time") { re.exec(text); postMessage({ id, ok: true, ms: performance.now() - t0 }); return; }
  const matches = []; let m;
  while ((m = re.exec(text)) && matches.length < 500) {
    matches.push({ index: m.index, match: [...m], groups: m.groups ? { ...m.groups } : null });
    if (m[0] === "") re.lastIndex += (re.unicode || re.unicodeSets) && text.codePointAt(re.lastIndex) > 0xffff ? 2 : 1;
  }
  postMessage({ id, ok: true, ms: performance.now() - t0, matches });
};`;
const nativeUrl = URL.createObjectURL(new Blob([NATIVE_SOURCE], { type: "text/javascript" }));

/** A built-in RegExp worker that is replaced after a timeout. */
function nativePool() {
  let worker = null;
  let seq = 0;
  return (message, timeoutMs) =>
    new Promise((resolve) => {
      worker ??= new Worker(nativeUrl);
      const w = worker;
      const id = ++seq;
      const timer = setTimeout(() => {
        w.terminate();
        if (worker === w) worker = null;
        resolve(null);
      }, timeoutMs);
      w.onmessage = ({ data }) => {
        if (data.id !== id) return;
        clearTimeout(timer);
        resolve(data);
      };
      w.postMessage({ ...message, id });
    });
}
const liveNative = nativePool();
const growthNative = nativePool();

// ---- live results ----

let liveId = 0;
let lastAnalysis = null;

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
const show = (v) => (v === undefined || v === null ? "undefined" : JSON.stringify(v));
const fmt = (ms) => (ms < 0.1 ? "< 0.1 ms" : ms < 1000 ? `${ms.toFixed(ms < 10 ? 2 : 0)} ms` : `${(ms / 1000).toFixed(2)} s`);

function renderMatches(text, matches, capped) {
  let html = "";
  let at = 0;
  matches.forEach((m, k) => {
    const end = m.index + m.match[0].length;
    html += escapeHtml(text.slice(at, m.index));
    html += m.match[0] === ""
      ? `<span class="empty-match" title="Empty match at ${m.index}"></span>`
      : `<mark class="m${k % 2}" title="Match ${k + 1} at ${m.index}">${escapeHtml(m.match[0])}</mark>`;
    at = Math.max(at, end);
  });
  html += escapeHtml(text.slice(at));
  ui.highlight.innerHTML = html || '<span class="muted">(empty text)</span>';
  ui.count.textContent = matches.length === 0 ? "No match" : `${matches.length}${capped ? "+" : ""} match${matches.length === 1 ? "" : "es"}`;
  const rows = matches.slice(0, 50).map((m, k) => {
    const groups = m.match.slice(1).map((g, i) => `<span><b>$${i + 1}</b> ${escapeHtml(show(g))}</span>`);
    const named = m.groups ? Object.entries(m.groups).map(([n, v]) => `<span><b>${escapeHtml(n)}</b> ${escapeHtml(show(v))}</span>`) : [];
    return `<li><span class="idx">#${k + 1} at ${m.index}</span> <code>${escapeHtml(show(m.match[0]))}</code> ${[...groups, ...named].join(" ")}</li>`;
  });
  ui.groups.innerHTML = rows.length ? `<ol>${rows.join("")}</ol>` : "";
}

function renderRisk(analysis) {
  lastAnalysis = analysis;
  if (analysis.error) {
    ui.riskBadge.textContent = "";
    ui.risk.innerHTML = `<p class="muted">${analysis.code === "unsupported" ? "Not analysed: the pattern uses backreferences." : "Fix the syntax error to check the pattern."}</p>`;
    return;
  }
  const f = analysis.findings;
  ui.riskBadge.textContent = f.length === 0 ? "No risky shapes" : f[0].growth === "exponential" ? "Exponential risk" : "Polynomial risk";
  ui.riskBadge.className = `badge ${f.length === 0 ? "ok" : f[0].growth === "exponential" ? "bad" : "warn"}`;
  ui.risk.innerHTML = f.length === 0
    ? "<p>No shape that makes a backtracking engine slow was found. The growth test can still measure it.</p>"
    : f.map((x) => `<div class="finding"><p><b>${x.kind === "nested" ? "Nested loops" : x.kind === "overlap" ? "Overlapping alternatives" : x.kind === "adjacent" ? "Adjacent loops" : "Unanchored loop"}</b> at <code>${escapeHtml(x.where)}</code></p><p>${escapeHtml(x.explanation)}</p><p class="fix">${escapeHtml(x.fix)}</p></div>`).join("") +
      "<p class=\"muted\">Run the growth test to measure it.</p>";
}

async function update() {
  const id = ++liveId;
  const pattern = ui.pattern.value;
  const flags = ui.flags.value;
  const text = ui.text.value;
  const [syneto, native] = await Promise.all([
    new Promise((resolve) => {
      const onMessage = ({ data }) => {
        if (data.id !== id) return;
        synetoWorker.removeEventListener("message", onMessage);
        resolve(data);
      };
      synetoWorker.addEventListener("message", onMessage);
      synetoWorker.postMessage({ id, pattern, flags, text });
    }),
    liveNative({ pattern, flags, text, mode: "list" }, LIVE_LIMIT_MS),
  ]);
  if (id !== liveId) return; // a newer edit is already being processed
  renderRisk(syneto.analysis);
  if (!syneto.ok) {
    ui.error.hidden = false;
    ui.error.textContent = syneto.code === "unsupported" || syneto.code === "too-large" ? `Syneto refuses this pattern: ${syneto.error}` : syneto.error;
    ui.highlight.textContent = text;
    ui.groups.innerHTML = "";
    ui.count.textContent = "";
    ui.synetoMetric.textContent = "–";
  } else {
    ui.error.hidden = true;
    renderMatches(text, syneto.matches, syneto.capped);
    ui.synetoMetric.textContent = `${fmt(syneto.ms)} · ${syneto.steps.toLocaleString("en")} steps`;
  }
  if (native === null) ui.nativeMetric.textContent = `Stopped after ${LIVE_LIMIT_MS / 1000} s`;
  else ui.nativeMetric.textContent = native.ok ? fmt(native.ms) : "Syntax error";
  ui.agree.textContent = !syneto.ok || !native || !native.ok ? (native === null ? "The built-in engine did not finish; Syneto did." : "")
    : JSON.stringify(native.matches) === JSON.stringify(syneto.matches) ? "Identical matches and groups from both engines." : "The engines disagree. Please report this pattern.";
  ui.agree.className = `agree${native && native.ok && syneto.ok && JSON.stringify(native.matches) !== JSON.stringify(syneto.matches) ? " bad" : ""}`;
}

let timer = 0;
const schedule = () => {
  clearTimeout(timer);
  timer = setTimeout(update, 150);
};
for (const el of [ui.pattern, ui.flags, ui.text]) el.addEventListener("input", schedule);
document.querySelectorAll(".examples button").forEach((b) =>
  b.addEventListener("click", () => {
    ui.pattern.value = b.dataset.p;
    ui.flags.value = b.dataset.f;
    ui.text.value = b.dataset.t;
    update();
  }),
);

// ---- growth test ----

let lastReport = null;

async function runGrowth() {
  const pattern = ui.pattern.value;
  const flags = ui.flags.value;
  const worst = lastAnalysis?.findings?.[0];
  const sample = ui.text.value || "a";
  const attack = worst ? worst.attack : { prefix: "", pump: sample };
  const suffix = worst ? worst.attack.suffixes[0] : "";
  const sizes = worst ? SIZES[worst.growth] : sample.length > 50 ? [1, 2, 4, 8, 16, 32] : [50, 100, 200, 400, 800, 1600];
  const describe = worst
    ? `the worst case for the ${worst.kind} shape: ${attack.prefix ? JSON.stringify(attack.prefix) + " + " : ""}${JSON.stringify(attack.pump)} × n + ${JSON.stringify(suffix)}`
    : "your text repeated n times";
  ui.growthRun.disabled = true;
  ui.growthNote.textContent = `Measuring on ${describe}…`;
  ui.chart.innerHTML = "";
  ui.growthTable.innerHTML = "";
  ui.exports.hidden = true;
  const native = async (p, f, text, timeoutMs) => {
    const r = await growthNative({ pattern: p, flags: f, text, mode: "time" }, timeoutMs);
    return r && r.ok ? r.ms : null;
  };
  const report = await profile({ pattern, flags, input: attackInput(attack, suffix), describeInput: describe, sizes, native, timeoutMs: GROWTH_LIMIT_MS, enoughMs: 1500 });
  ui.growthRun.disabled = false;
  if (report.error) {
    ui.growthNote.textContent = report.error;
    return;
  }
  lastReport = report;
  ui.growthNote.textContent = `Input: ${describe}. Syneto: ${report.syneto.label}. Built-in RegExp: ${report.native.label}.`;
  drawChart(report);
  ui.growthTable.innerHTML = `<table><thead><tr><th>Length</th><th>Syneto steps</th><th>Syneto</th><th>RegExp</th></tr></thead><tbody>${report.rows
    .map((r) => `<tr><td>${r.length.toLocaleString("en")}</td><td>${r.synetoSteps.toLocaleString("en")}</td><td>${fmt(r.synetoMs)}</td><td>${r.nativeMs === undefined ? "not run" : r.nativeMs === null ? `stopped at ${GROWTH_LIMIT_MS / 1000} s` : fmt(r.nativeMs)}</td></tr>`)
    .join("")}</tbody></table>`;
  ui.exports.hidden = false;
}

/** Time against input length, log scale for time, one line per engine. */
function drawChart(report) {
  const W = 720, H = 260, L = 64, R = 20, T = 18, B = 42;
  const rows = report.rows;
  const xMax = Math.max(...rows.map((r) => r.length));
  const yMin = 0.01, yMax = report.timeoutMs;
  const x = (v) => L + (v / xMax) * (W - L - R);
  const y = (v) => T + (1 - (Math.log10(Math.max(yMin, Math.min(yMax, v))) - Math.log10(yMin)) / (Math.log10(yMax) - Math.log10(yMin))) * (H - T - B);
  const ticks = [0.01, 0.1, 1, 10, 100, 1000].filter((t) => t <= yMax);
  const grid = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 8}" y="${y(t) + 4}" class="tick" text-anchor="end">${t < 1 ? t : t.toLocaleString("en")} ms</text>`).join("");
  const series = (pts, cls) => (pts.length ? `<polyline points="${pts.map(([a, b]) => `${x(a)},${y(b)}`).join(" ")}" class="line ${cls}"/>` + pts.map(([a, b]) => `<circle cx="${x(a)}" cy="${y(b)}" r="4" class="dot ${cls}"><title>${a.toLocaleString("en")} characters: ${fmt(b)}</title></circle>`).join("") : "");
  const syneto = rows.map((r) => [r.length, r.synetoMs]);
  const native = rows.filter((r) => typeof r.nativeMs === "number").map((r) => [r.length, r.nativeMs]);
  const stopped = rows.find((r) => r.nativeMs === null);
  const stopMark = stopped ? `<g class="stopped"><line x1="${x(stopped.length) - 6}" x2="${x(stopped.length) + 6}" y1="${y(yMax) - 6}" y2="${y(yMax) + 6}"/><line x1="${x(stopped.length) - 6}" x2="${x(stopped.length) + 6}" y1="${y(yMax) + 6}" y2="${y(yMax) - 6}"/><text x="${x(stopped.length) - 10}" y="${y(yMax) + 4}" text-anchor="end">stopped</text></g>` : "";
  ui.chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Running time against input length for both engines">
    ${grid}
    <line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" class="axis"/>
    <text x="${L}" y="${H - B + 18}" class="tick">0</text><text x="${W - R}" y="${H - B + 18}" class="tick" text-anchor="end">${xMax.toLocaleString("en")} characters</text>
    ${series(native, "native")}${series(syneto, "syneto")}${stopMark}
  </svg>
  <div class="legend"><span class="key native"></span>Built-in RegExp <span class="key syneto"></span>Syneto</div>`;
}

ui.growthRun.addEventListener("click", runGrowth);
ui.exports.addEventListener("click", (e) => {
  const format = e.target.dataset?.format;
  if (!format || !lastReport) return;
  const body = format === "md" ? toMarkdown(lastReport) : format === "json" ? toJSON(lastReport) : toCSV(lastReport);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type: "text/plain" }));
  a.download = `syneto-profile.${format}`;
  a.click();
  URL.revokeObjectURL(a.href);
});

update();
