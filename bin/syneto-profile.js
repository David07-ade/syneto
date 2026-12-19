#!/usr/bin/env node
// syneto-profile: run one pattern on inputs of growing length through Syneto and the built-in RegExp,
// and report how the work grows. Exports Markdown, JSON or CSV.
import { writeFileSync } from "node:fs";
import { profile, toMarkdown, toCSV, toJSON, attackInput, SIZES } from "../src/tools/profile.js";
import { analyze } from "../src/tools/analyze.js";
import { nodeNativeRunner } from "../src/tools/native-node.js";

const USAGE = `Usage: syneto-profile [options] PATTERN

Runs PATTERN on inputs of growing length and reports, for each length, Syneto's VM steps and time and
the built-in RegExp's time (in a worker, stopped after a time limit), then how each one grows.

The input is PREFIX + PUMP repeated n times + SUFFIX. Without --pump, the worst case found by
syneto-scan's analysis is used, so a vulnerable pattern is shown at its worst.

Options:
  --flags F        regex flags (g and y are ignored: each run is one search from the start)
  --pump S         the repeated text            --prefix S   text before it   --suffix S   text after it
  --sizes A,B,...  values of n (default: chosen from the analysis)
  --timeout MS     time limit per RegExp run (default 3000)
  --no-native      run Syneto only
  --format F       text (default), md, json or csv
  --out FILE       write the report to FILE instead of standard output
  -h, --help       show this help`;

function parseArgs(argv) {
  const o = { flags: "", pump: null, prefix: "", suffix: null, sizes: null, timeoutMs: 3000, native: true, format: "text", out: null, pattern: null };
  const value = (k) => {
    if (k >= argv.length) throw new Error(`${argv[k - 1]} needs a value`);
    return argv[k];
  };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === "-h" || a === "--help") return null;
    else if (a === "--flags") o.flags = value(++k);
    else if (a === "--pump") o.pump = value(++k);
    else if (a === "--prefix") o.prefix = value(++k);
    else if (a === "--suffix") o.suffix = value(++k);
    else if (a === "--sizes") {
      o.sizes = value(++k).split(",").map(Number);
      if (o.sizes.some((n) => !(n >= 0) || !Number.isInteger(n))) throw new Error("--sizes needs whole numbers, like 100,200,400");
    } else if (a === "--timeout") {
      o.timeoutMs = Number(value(++k));
      if (!(o.timeoutMs > 0)) throw new Error("--timeout needs a number of milliseconds");
    } else if (a === "--no-native") o.native = false;
    else if (a === "--format") {
      o.format = value(++k);
      if (!["text", "md", "json", "csv"].includes(o.format)) throw new Error("--format must be text, md, json or csv");
    } else if (a === "--out") o.out = value(++k);
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (o.pattern === null) o.pattern = a;
    else throw new Error("only one PATTERN");
  }
  if (o.pattern === null) throw new Error("no PATTERN given");
  return o;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`syneto-profile: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  if (!o) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }
  // Without an explicit pump, use the analysis's worst case, or plain "a" for a pattern with no risky shape.
  const worst = analyze(o.pattern, o.flags).findings[0];
  const attack = o.pump !== null ? { prefix: o.prefix, pump: o.pump } : worst ? worst.attack : { prefix: o.prefix, pump: "a" };
  const suffix = o.suffix ?? (o.pump === null && worst ? worst.attack.suffixes[0] : "");
  const sizes = o.sizes ?? (o.pump === null && worst ? SIZES[worst.growth] : SIZES.default);
  const describe = `${attack.prefix ? JSON.stringify(attack.prefix) + " + " : ""}${JSON.stringify(attack.pump)} × n${suffix ? " + " + JSON.stringify(suffix) : ""}` +
    (o.pump === null && worst ? ` (worst case for the ${worst.kind} shape at ${worst.where})` : "");
  const native = o.native ? nodeNativeRunner() : null;
  let report;
  try {
    report = await profile({ pattern: o.pattern, flags: o.flags, input: attackInput(attack, suffix), describeInput: describe, sizes, native: native?.run, timeoutMs: o.timeoutMs });
  } finally {
    native?.close();
  }
  if (report.error) {
    process.stderr.write(`syneto-profile: ${report.error}\n`);
    return 2;
  }
  const text = o.format === "json" ? toJSON(report) : o.format === "csv" ? toCSV(report) : toMarkdown(report);
  if (o.out) {
    writeFileSync(o.out, text);
    process.stdout.write(`Wrote ${o.out}\n`);
  } else process.stdout.write(text);
  return 0;
}

main().then(
  (code) => (process.exitCode = code),
  (e) => {
    process.stderr.write(`syneto-profile: ${e.stack ?? e}\n`);
    process.exitCode = 2;
  },
);
