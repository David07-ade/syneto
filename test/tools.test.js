// The developer tools built on the engine: regex extraction, ReDoS analysis, the profiler and the
// scanner, plus their command-line programs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractRegexes } from "../src/tools/extract.js";
import { analyze } from "../src/tools/analyze.js";
import { profile, growth, toMarkdown, toCSV, toJSON, attackInput, SIZES } from "../src/tools/profile.js";
import { scanSource } from "../src/tools/scan.js";
import { nodeNativeRunner } from "../src/tools/native-node.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// ---- extraction ----

test("extract: literals and RegExp calls, not strings, comments, division or computed patterns", () => {
  const src = [
    "const a = /^(a+)+$/i; // comment /not/",
    "const b = x / 2 / y;",
    "const c = \"a /string/ here\" + '/x/';",
    "const d = `tpl /no/ ${ /yes\\//g.test(z) ? 1 : {k:2} } /no/ ${`in ${/deep/}`}`;",
    'const e = new RegExp("\\\\d+\\\\s*$", "m");',
    'const f = RegExp(name + "x");',
    "/* /no/ */ if (q) return /[/]x/.test(s);",
    "const g = arr[0] / 4, h = (z) / 2;",
    "const i = typeof /re/;",
    "}",
    "/after-brace/u.exec(t)",
  ].join("\n");
  assert.deepEqual(
    extractRegexes(src).map((f) => [f.line, f.column, f.kind, f.pattern, f.flags]),
    [
      [1, 11, "literal", "^(a+)+$", "i"],
      [4, 24, "literal", "yes\\/", "g"],
      [4, 68, "literal", "deep", ""],
      [5, 15, "constructor", "\\d+\\s*$", "m"],
      [7, 26, "literal", "[/]x", ""],
      [9, 18, "literal", "re", ""],
      [11, 1, "literal", "after-brace", "u"],
    ],
  );
});

test("extract: string escapes in RegExp calls are decoded like JavaScript does", () => {
  const [r] = extractRegexes(String.raw`RegExp('\x41\u0042\u{43}\t\'', "g")`);
  assert.equal(r.pattern, "ABC\t'");
  assert.equal(r.flags, "g");
  assert.deepEqual(extractRegexes("RegExp(`a${b}`)"), [], "a template with ${} is computed, so skipped");
});

test("extract: unterminated or broken input does not throw", () => {
  for (const src of ["/unterminated", "`never closed ${ /x/", "'open string", "/* open comment", "RegExp(", "a /\n/ b", ""]) {
    assert.doesNotThrow(() => extractRegexes(src), src);
  }
});

// ---- analysis ----

const kinds = (p, f) => analyze(p, f).findings.map((x) => x.kind).sort();

test("analyze: the known ReDoS shapes are found", () => {
  assert.deepEqual(kinds("^(a+)+$"), ["nested"]);
  assert.deepEqual(kinds("^(a|aa)+$"), ["overlap"]);
  assert.deepEqual(kinds("^(\\w+\\s?)*$"), ["nested"]);
  assert.deepEqual(kinds("^((ab)+)+$"), ["nested"]);
  assert.deepEqual(kinds("^\\d+\\d+$"), ["adjacent"]);
  assert.deepEqual(kinds(".*(?:.*=.*)"), ["adjacent", "search"]);
  assert.deepEqual(kinds("\\s+$"), ["search"]);
});

test("analyze: safe look-alikes are not reported", () => {
  for (const p of ["^(?:a+b)*$", "^(a|ab)*$", "(\\d{4})-(\\d\\d)", "^\\d+\\.\\d+$", "\\s+", "^\\s+$", "^[a-z]+$", "abc", "^(a+)$"]) {
    assert.deepEqual(kinds(p), [], p);
  }
  assert.deepEqual(kinds("\\s+$", "y"), [], "sticky is anchored");
});

test("analyze: every finding explains itself and builds an attack", () => {
  const [f] = analyze("^([a-z]+\\.?)+@", "i").findings;
  assert.equal(f.growth, "exponential");
  assert.match(f.explanation, /2\^n/);
  assert.match(f.fix, /Syneto/);
  assert.equal(f.attack.pump, "a");
  assert.ok(f.attack.suffixes.length > 0 && !f.attack.suffixes.includes("a"));
  assert.equal(analyze("x(a+)+$").findings[0].attack.prefix, "x", "the text before the loop is part of the attack");
});

test("analyze: errors are reported, not thrown", () => {
  assert.equal(analyze("(a").code, "syntax");
  assert.equal(analyze("(a)\\1").code, "unsupported");
  assert.equal(analyze("a", "uv").code, "syntax");
});

// ---- profiler ----

test("growth: exponents from the last two measurable points", () => {
  assert.deepEqual(growth([[1000, 5], [2000, 10]], false), { label: "linear", exponent: 1 });
  assert.deepEqual(growth([[1000, 5], [2000, 20]], false), { label: "quadratic", exponent: 2 });
  assert.deepEqual(growth([[1000, 5], [2000, 40]], false), { label: "cubic", exponent: 3 });
  assert.equal(growth([[20, 3], [24, 50]], false).label, "exponential");
  assert.equal(growth([[10, 0.1], [20, 0.2]], false).label, "too fast to measure");
  assert.equal(growth([], true).label, "exponential");
});

test("profile: Syneto's steps grow linearly on an exponential attack; a fake RegExp timing is classified", async () => {
  const fakeNative = async (_p, _f, text) => (text.length > 25 ? null : 2 ** (text.length - 15));
  const report = await profile({
    pattern: "^(a+)+$", input: attackInput({ prefix: "", pump: "a" }, "!"), sizes: SIZES.exponential, native: fakeNative, timeoutMs: 1000,
  });
  assert.equal(report.syneto.label, "linear");
  assert.match(report.native.label, /stopped after 1 s/);
  const stoppedAt = report.rows.findIndex((r) => r.nativeMs === null);
  assert.ok(report.rows.slice(stoppedAt + 1).every((r) => r.nativeMs === undefined), "RegExp is not run again after it is stopped");
});

test("profile: reports in Markdown, CSV and JSON", async () => {
  const report = await profile({ pattern: "a+b", input: (n) => "a".repeat(n), sizes: [10, 20] });
  assert.match(toMarkdown(report), /^# Regex profile: `\/a\+b\/`/);
  assert.match(toMarkdown(report), /\| 20 \| \d+ \|/);
  assert.equal(toCSV(report).split("\n")[0], "length,syneto_steps,syneto_ms,regexp_ms");
  assert.equal(JSON.parse(toJSON(report)).rows.length, 2);
  assert.equal(report.native, null);
});

test("profile: a bad pattern gives an error, not an exception", async () => {
  const report = await profile({ pattern: "(a", input: (n) => "a".repeat(n), sizes: [1] });
  assert.match(report.error, /Unterminated group/);
});

// ---- scanner (times the real RegExp, in a worker) ----

test("scan: confirms the vulnerable regexes in the fixtures and only those", async () => {
  const native = nodeNativeRunner();
  try {
    const app = await scanSource(readFileSync(here("./fixtures/scan/app.js"), "utf8"), "app.js", { native: native.run });
    const ts = await scanSource(readFileSync(here("./fixtures/scan/types.ts"), "utf8"), "types.ts", { native: native.run });
    const confirmed = [...app, ...ts]
      .filter((r) => r.findings.some((f) => f.status === "confirmed"))
      .map((r) => `${r.file}:${r.line} ${r.findings.find((f) => f.status === "confirmed").finding.growth}`);
    assert.deepEqual(confirmed, ["app.js:3 exponential", "app.js:5 polynomial", "app.js:10 exponential", "types.ts:3 exponential", "types.ts:6 exponential"]);
    const proof = app[0].findings[0].proof;
    assert.ok(proof.nativeMs === null || proof.nativeMs >= 10);
    assert.equal(app[0].synetoSupported, true);
  } finally {
    native.close();
  }
});

test("scan: without timing, risky shapes are listed as possible", async () => {
  const results = await scanSource("const r = /^(a+)+$/; const s = /^ok$/;", "x.js", { confirm: false });
  assert.equal(results.length, 1);
  assert.equal(results[0].findings[0].status, "possible");
});

// ---- command-line programs ----

const run = (bin, args) => {
  const r = spawnSync(process.execPath, [here(`../bin/${bin}`), ...args], { encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

test("syneto-scan: JSON output and exit codes", () => {
  const r = run("syneto-scan.js", ["--json", here("./fixtures/scan")]);
  assert.equal(r.code, 1, "confirmed findings exit 1, for CI");
  const json = JSON.parse(r.out);
  assert.equal(json.files, 2);
  assert.equal(json.results.length, 5);
  assert.equal(run("syneto-scan.js", [here("./fixtures/dates.txt")]).code, 0, "nothing to scan exits 0");
  assert.equal(run("syneto-scan.js", ["--bogus"]).code, 2);
});

test("syneto-profile: formats, explicit inputs and errors", () => {
  const md = run("syneto-profile.js", ["--no-native", "--sizes", "5,10", "^(a+)+$"]);
  assert.equal(md.code, 0);
  assert.match(md.out, /worst case for the nested shape/);
  assert.match(md.out, /Syneto: /);
  const csv = run("syneto-profile.js", ["--no-native", "--format", "csv", "--pump", "ab", "--sizes", "1,2", "(ab)+c"]);
  assert.equal(csv.out, csv.out.split("\n")[0] === "length,syneto_steps,syneto_ms,regexp_ms" ? csv.out : "bad header");
  assert.match(csv.out, /\n2,\d+,/);
  assert.equal(run("syneto-profile.js", ["(a"]).code, 2);
  assert.equal(run("syneto-profile.js", ["--sizes", "x", "a"]).code, 2);
  assert.equal(run("syneto-profile.js", []).code, 2);
});
