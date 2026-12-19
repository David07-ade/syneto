#!/usr/bin/env node
// syneto-scan: find regexes in JavaScript/TypeScript code that can freeze the built-in RegExp (ReDoS),
// prove each one by timing it on a generated attack input, and suggest a fix.
import { scanPaths } from "../src/tools/scan.js";
import { nodeNativeRunner } from "../src/tools/native-node.js";

const USAGE = `Usage: syneto-scan [options] [PATH...]

Scans .js .mjs .cjs .jsx .ts .mts .cts .tsx files under each PATH (default: the current folder),
skipping node_modules, .git, dist, build, coverage and minified files.

For every regex with a risky shape, it times the built-in RegExp on a generated attack input of growing
length, in a worker that is stopped after a time limit. Findings are "confirmed" only when the measured
time grows faster than the input.

Options:
  --all           also list findings that timing did not confirm ("possible")
  --no-confirm    skip timing; list every risky shape as "possible" (fast)
  --timeout MS    time limit per RegExp run while confirming (default 1500)
  --json          print the results as JSON
  -h, --help      show this help

Exit status: 1 if any finding is confirmed (for CI), 0 if none, 2 on an error.`;

function parseArgs(argv) {
  const opts = { all: false, confirm: true, timeoutMs: 1500, json: false, paths: [] };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === "-h" || a === "--help") return null;
    if (a === "--all") opts.all = true;
    else if (a === "--no-confirm") opts.confirm = false;
    else if (a === "--json") opts.json = true;
    else if (a === "--timeout") {
      opts.timeoutMs = Number(argv[++k]);
      if (!(opts.timeoutMs > 0)) throw new Error("--timeout needs a number of milliseconds");
    } else if (a.startsWith("-")) throw new Error(`unknown option ${a}`);
    else opts.paths.push(a);
  }
  if (opts.paths.length === 0) opts.paths.push(".");
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`syneto-scan: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  if (!opts) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }
  const native = opts.confirm ? nodeNativeRunner() : null;
  let scan;
  try {
    scan = await scanPaths(opts.paths, { native: native?.run, confirm: opts.confirm, timeoutMs: opts.timeoutMs });
  } finally {
    native?.close();
  }
  const shown = scan.results
    .map((r) => ({ ...r, findings: r.findings.filter((f) => opts.all || !opts.confirm || f.status === "confirmed") }))
    .filter((r) => r.findings.length > 0);
  const confirmed = shown.filter((r) => r.findings.some((f) => f.status === "confirmed"));

  if (opts.json) {
    process.stdout.write(JSON.stringify({ files: scan.files, regexes: scan.regexes, results: shown }, null, 2) + "\n");
    return confirmed.length ? 1 : 0;
  }
  const out = [];
  for (const r of shown) {
    for (const { finding, status, proof } of r.findings) {
      const label = `${finding.growth.toUpperCase()}${status === "confirmed" ? " (confirmed)" : ` (${status})`}`;
      out.push(`${r.file}:${r.line}:${r.column}  /${r.pattern}/${r.flags}  ${label}`);
      out.push(`  ${finding.explanation}`);
      if (proof) {
        const time = proof.nativeMs === null ? "was still running when stopped" : `took ${Math.round(proof.nativeMs).toLocaleString("en")} ms`;
        out.push(`  Proof: on ${proof.input} (${proof.length.toLocaleString("en")} characters), RegExp ${time}; growth: ${proof.growth}. Syneto: ${proof.synetoSteps.toLocaleString("en")} steps.`);
      }
      out.push(`  Fix: ${finding.fix}`);
      if (r.synetoSupported) out.push(`  Syneto runs this pattern unchanged: new SynetoRegExp(${JSON.stringify(r.pattern)}${r.flags ? `, ${JSON.stringify(r.flags)}` : ""})`);
      out.push("");
    }
  }
  const counts = (/** @type {string} */ g) => confirmed.filter((r) => r.findings.some((f) => f.status === "confirmed" && f.finding.growth === g)).length;
  const possible = shown.length - confirmed.length;
  out.push(
    `Scanned ${scan.files.toLocaleString("en")} files, ${scan.regexes.toLocaleString("en")} regexes: ` +
      (opts.confirm
        ? `${confirmed.length} confirmed (${counts("exponential")} exponential, ${counts("polynomial")} polynomial)${opts.all ? `, ${possible} possible` : ""}.`
        : `${shown.length} with risky shapes (not timed).`),
  );
  process.stdout.write(out.join("\n") + "\n");
  return confirmed.length ? 1 : 0;
}

main().then(
  (code) => (process.exitCode = code),
  (e) => {
    process.stderr.write(`syneto-scan: ${e.stack ?? e}\n`);
    process.exitCode = 2;
  },
);
