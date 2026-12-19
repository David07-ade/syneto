// @ts-check
// Performance profiler: runs one pattern on inputs of growing size, through Syneto and (optionally)
// the built-in RegExp, and classifies how the work grows. Works in Node and in the browser: the
// function that times the built-in engine is passed in, because stopping a runaway RegExp needs a
// worker, and workers differ between the two (see native-node.js and the playground page).
import { SynetoRegExp } from "../index.js";

/**
 * Times RegExp.prototype.exec on one input; resolves to milliseconds, or null if it was stopped
 * after timeoutMs.
 * @typedef {(pattern: string, flags: string, text: string, timeoutMs: number) => Promise<number | null>} NativeRunner
 * @typedef {{ n: number, length: number, synetoSteps: number, synetoMs: number, nativeMs?: number | null }} Row
 *   nativeMs: undefined if the built-in engine was not run at this size, null if it was stopped.
 * @typedef {{ label: string, exponent: number | null }} Growth
 * @typedef {{
 *   pattern: string, flags: string, input: string, rows: Row[], timeoutMs: number,
 *   syneto: Growth, native: Growth | null, error?: string }} Report
 */

/**
 * @param {{
 *   pattern: string, flags?: string,
 *   input: (n: number) => string, describeInput?: string,
 *   sizes: number[],
 *   native?: NativeRunner, timeoutMs?: number,
 *   enoughMs?: number,
 * }} options
 *   input(n) builds the text for size n; describeInput says how, for the report.
 *   The built-in engine stops being run once it is stopped, or once it takes more than enoughMs.
 * @returns {Promise<Report>}
 */
export async function profile(options) {
  const { pattern, sizes, input, native } = options;
  const flags = (options.flags ?? "").replace(/[gy]/g, ""); // one search from the start, as a plain exec
  const timeoutMs = options.timeoutMs ?? 3000;
  const enoughMs = options.enoughMs ?? Infinity;
  /** @type {Report} */
  const report = {
    pattern, flags, input: options.describeInput ?? "custom", rows: [], timeoutMs,
    syneto: { label: "unknown", exponent: null }, native: native ? { label: "unknown", exponent: null } : null,
  };
  let re;
  try {
    re = new SynetoRegExp(pattern, flags);
  } catch (e) {
    report.error = /** @type {Error} */ (e).message;
    return report;
  }
  let nativeDone = !native;
  for (const n of sizes) {
    const text = input(n);
    re.stats.steps = 0;
    const t0 = performance.now();
    re.exec(text);
    /** @type {Row} */
    const row = { n, length: text.length, synetoSteps: re.stats.steps, synetoMs: performance.now() - t0 };
    if (!nativeDone && native) {
      row.nativeMs = await native(pattern, flags, text, timeoutMs);
      if (row.nativeMs === null || row.nativeMs > enoughMs) nativeDone = true;
    }
    report.rows.push(row);
  }
  report.syneto = growth(report.rows.map((r) => [r.length, r.synetoSteps]), false);
  if (report.native) {
    const timed = report.rows.filter((r) => r.nativeMs !== undefined);
    const stopped = timed.find((r) => r.nativeMs === null);
    report.native = growth(timed.filter((r) => r.nativeMs !== null).map((r) => [r.length, /** @type {number} */ (r.nativeMs)]), Boolean(stopped));
    if (stopped) report.native.label = `${report.native.label === "linear" ? "super-linear" : report.native.label}; stopped after ${timeoutMs / 1000} s at length ${stopped.length.toLocaleString("en")}`;
  }
  return report;
}

/**
 * How a measurement grows with input length: the exponent k in work ≈ length^k, from the last two
 * points that are large enough to measure (timings under 2 ms are mostly noise).
 * @param {Array<[number, number]>} points [length, work] @param {boolean} stopped
 * @returns {Growth}
 */
export function growth(points, stopped) {
  const usable = points.filter(([, v]) => v >= 2);
  if (usable.length < 2) return { label: stopped ? "exponential" : "too fast to measure", exponent: null };
  const [[n1, v1], [n2, v2]] = usable.slice(-2);
  const k = Math.log(v2 / v1) / Math.log(n2 / n1);
  const label = k < 1.4 ? "linear" : k < 2.5 ? "quadratic" : k < 3.5 ? "cubic" : "exponential";
  return { label, exponent: Math.round(k * 100) / 100 };
}

const ms = (/** @type {number | null | undefined} */ v, /** @type {number} */ timeoutMs) =>
  v === undefined ? "not run" : v === null ? `stopped at ${timeoutMs / 1000} s` : v < 0.1 ? "< 0.1 ms" : `${v.toFixed(v < 10 ? 2 : 0)} ms`;

/** @param {Report} r */
export function toMarkdown(r) {
  const lines = [
    `# Regex profile: \`/${r.pattern}/${r.flags}\``,
    "",
    `Input: ${r.input}`,
    "",
    "| Length | Syneto steps | Steps per character | Syneto time | RegExp time |",
    "|---:|---:|---:|---:|---:|",
    ...r.rows.map((x) => `| ${x.length.toLocaleString("en")} | ${x.synetoSteps.toLocaleString("en")} | ${(x.synetoSteps / Math.max(1, x.length)).toFixed(1)} | ${ms(x.synetoMs, r.timeoutMs)} | ${ms(x.nativeMs, r.timeoutMs)} |`),
    "",
    `Syneto: ${r.syneto.label}${r.syneto.exponent !== null ? ` (work grows like length^${r.syneto.exponent})` : ""}.`,
  ];
  if (r.native) lines.push(`Built-in RegExp: ${r.native.label}${r.native.exponent !== null && !r.native.label.includes("stopped") ? ` (time grows like length^${r.native.exponent})` : ""}.`);
  if (r.error) lines.push("", `Error: ${r.error}`);
  return lines.join("\n") + "\n";
}

/** @param {Report} r */
export function toCSV(r) {
  const cell = (/** @type {number | null | undefined} */ v) => (v === undefined ? "" : v === null ? "stopped" : String(v));
  return ["length,syneto_steps,syneto_ms,regexp_ms", ...r.rows.map((x) => `${x.length},${x.synetoSteps},${x.synetoMs.toFixed(3)},${cell(x.nativeMs)}`)].join("\n") + "\n";
}

/** @param {Report} r */
export function toJSON(r) {
  return JSON.stringify(r, null, 2) + "\n";
}

/**
 * The inputs that the analysis suggests for a finding: prefix + pump repeated n times + suffix.
 * @param {{ prefix: string, pump: string }} attack @param {string} suffix
 */
export function attackInput(attack, suffix) {
  return (/** @type {number} */ n) => attack.prefix + attack.pump.repeat(n) + suffix;
}

/** Sizes (pump repetitions) that show each kind of growth without taking long. */
export const SIZES = {
  exponential: [6, 10, 14, 18, 22, 26, 30],
  polynomial: [250, 500, 1000, 2000, 4000, 8000, 16000],
  default: [1000, 2000, 4000, 8000, 16000, 32000, 64000],
};
