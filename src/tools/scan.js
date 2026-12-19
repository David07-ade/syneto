// @ts-check
// ReDoS scanner: finds the regexes in JavaScript and TypeScript files (extract.js), looks for risky
// shapes in each (analyze.js), and then tries to prove each risk by timing the built-in RegExp on the
// generated attack input as it grows (profile.js). Only a measured slowdown counts as confirmed.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { extractRegexes } from "./extract.js";
import { analyze } from "./analyze.js";
import { profile, attackInput, SIZES } from "./profile.js";
import { SynetoRegExp } from "../index.js";

/**
 * @typedef {import("./analyze.js").Finding} Finding
 * @typedef {{
 *   finding: Finding,
 *   status: "confirmed" | "possible" | "not checked",
 *   proof?: { input: string, length: number, nativeMs: number | null, growth: string, synetoSteps: number },
 * }} CheckedFinding
 *   proof.input describes the attack text; nativeMs null means RegExp was stopped at the time limit.
 * @typedef {{
 *   file: string, line: number, column: number, pattern: string, flags: string, kind: "literal" | "constructor",
 *   findings: CheckedFinding[], synetoSupported: boolean, error?: string }} Result
 * @typedef {{ native?: import("./profile.js").NativeRunner, confirm?: boolean, timeoutMs?: number }} Options
 */

export const EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "out", "vendor"]);
const MAX_FILE_BYTES = 2_000_000;

/**
 * Scan one file's text. Returns only the regexes with at least one finding (or a parse error the
 * caller may want to show).
 * @param {string} src @param {string} file @param {Options} [options] @returns {Promise<Result[]>}
 */
export async function scanSource(src, file, options = {}) {
  /** @type {Result[]} */
  const results = [];
  for (const rx of extractRegexes(src)) {
    const analysis = analyze(rx.pattern, rx.flags);
    if (analysis.error && analysis.code === "syntax") continue; // not a valid regex: not our concern here
    let synetoSupported = true;
    try {
      new SynetoRegExp(rx.pattern, rx.flags);
    } catch {
      synetoSupported = false;
    }
    if (analysis.findings.length === 0) continue;
    /** @type {CheckedFinding[]} */
    const findings = analysis.findings.map((finding) => ({ finding, status: "not checked" }));
    if (options.confirm !== false && options.native) {
      for (const f of findings) {
        await confirm(f, rx.pattern, rx.flags, options.native, options.timeoutMs ?? 1500);
        if (f.status === "confirmed") break; // one proof per regex is enough
      }
    } else for (const f of findings) f.status = "possible";
    results.push({ file, line: rx.line, column: rx.column, pattern: rx.pattern, flags: rx.flags, kind: rx.kind, findings, synetoSupported });
  }
  return results;
}

/**
 * Time the built-in RegExp on the finding's attack input at growing sizes, trying each suggested
 * ending. Confirmed if RegExp is stopped at the time limit, or its time grows faster than linearly
 * and reaches at least 10 ms.
 * @param {CheckedFinding} f @param {string} pattern @param {string} flags
 * @param {import("./profile.js").NativeRunner} native @param {number} timeoutMs
 */
async function confirm(f, pattern, flags, native, timeoutMs) {
  const { attack, growth } = f.finding;
  f.status = "possible";
  for (const suffix of attack.suffixes.slice(0, 3)) {
    const report = await profile({
      pattern, flags, input: attackInput(attack, suffix), sizes: SIZES[growth], native, timeoutMs, enoughMs: 300,
    });
    const timed = report.rows.filter((r) => r.nativeMs !== undefined);
    const last = timed[timed.length - 1];
    if (!last || !report.native) continue;
    const stopped = last.nativeMs === null;
    const slow = !stopped && report.native.label !== "linear" && report.native.label !== "too fast to measure" && /** @type {number} */ (last.nativeMs) >= 10;
    if (stopped || slow) {
      f.status = "confirmed";
      f.proof = {
        input: describeInput(attack.prefix, attack.pump, last.n, suffix),
        length: last.length,
        nativeMs: last.nativeMs ?? null,
        growth: report.native.label,
        synetoSteps: last.synetoSteps,
      };
      return;
    }
  }
}

/** @param {string} prefix @param {string} pump @param {number} n @param {string} suffix */
function describeInput(prefix, pump, n, suffix) {
  const parts = [];
  if (prefix) parts.push(JSON.stringify(prefix));
  parts.push(`${JSON.stringify(pump)} × ${n.toLocaleString("en")}`);
  parts.push(JSON.stringify(suffix));
  return parts.join(" + ");
}

/**
 * Every JavaScript/TypeScript file under the given paths (files or directories), skipping
 * dependency and build folders and minified files.
 * @param {string[]} paths @returns {string[]}
 */
export function listFiles(paths) {
  /** @type {string[]} */
  const out = [];
  const visit = (/** @type {string} */ p) => {
    let st;
    try {
      st = statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(p).sort()) if (!SKIP_DIRS.has(name)) visit(join(p, name));
    } else if (EXTENSIONS.has(extname(p)) && !p.endsWith(".min.js") && st.size <= MAX_FILE_BYTES) out.push(p);
  };
  paths.forEach(visit);
  return out;
}

/**
 * Scan files and directories. Paths in results are relative to `base`.
 * @param {string[]} paths @param {Options & { base?: string }} [options]
 */
export async function scanPaths(paths, options = {}) {
  const files = listFiles(paths);
  /** @type {Result[]} */
  const results = [];
  let regexes = 0;
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    regexes += extractRegexes(src).length;
    results.push(...(await scanSource(src, (relative(options.base ?? process.cwd(), file) || file).split(sep).join("/"), options)));
  }
  return { files: files.length, regexes, results };
}
