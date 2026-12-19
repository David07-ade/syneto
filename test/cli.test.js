// The syneto command-line tool, run as a real process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/syneto.js", import.meta.url));
const dates = fileURLToPath(new URL("./fixtures/dates.txt", import.meta.url));
const syneto = (args, input) => {
  const r = spawnSync(process.execPath, [bin, ...args], { input, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

test("prints matching lines with line numbers, exit 0", () => {
  assert.deepEqual(syneto(["-n", "\\d{4}-\\d\\d", dates]), {
    out: "1:alpha 2026-12-19\n3:Gamma 1999-01-02 and 2000-03-04\n", err: "", code: 0,
  });
});

test("-o prints each match, -c counts, -i ignores case, -v inverts", () => {
  assert.equal(syneto(["-o", "\\d{4}", dates]).out, "2026\n1999\n2000\n");
  assert.equal(syneto(["-c", "-i", "GAMMA", dates]).out, "1\n");
  assert.equal(syneto(["-v", "\\d", dates]).out, "beta\n");
});

test("--json gives groups and named groups", () => {
  const lines = syneto(["--json", "(?<y>\\d{4})-(\\d\\d)", dates]).out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[2], { file: dates, line: 3, index: 21, match: "2000-03", groups: ["2000", "03"], named: { y: "2000" } });
});

test("reads standard input; no match exits 1", () => {
  assert.deepEqual(syneto(["b+"], "abbbc\nxyz\n"), { out: "abbbc\n", err: "", code: 0 });
  assert.equal(syneto(["zzz"], "abc\n").code, 1);
});

test("bad pattern, unsupported feature, missing file and unknown option exit 2 with a message", () => {
  const bad = syneto(["(a", dates]);
  assert.equal(bad.code, 2);
  assert.equal(bad.err, "syneto: Invalid regular expression: /(a/: Unterminated group\n");
  assert.match(syneto(["(a)\\1", dates]).err, /linear time/);
  assert.match(syneto(["a", "no-such-file.txt"]).err, /No such file/);
  assert.equal(syneto(["-z", "a"]).code, 2);
  assert.equal(syneto([]).code, 2);
});

test("an attack line does not freeze it", () => {
  const r = syneto(["-c", "^(a+)+$"], "a".repeat(100_000) + "!\n");
  assert.deepEqual(r, { out: "0\n", err: "", code: 1 });
});
