// Flag modifier groups, (?i:...), (?-i:...), (?m:...) and (?s:...) from ES2025.
//
// V8 cannot be the reference for (?i:) groups. It applies case-insensitive word characters to the
// whole pattern once any (?i:) appears, it drops a (?-i:) inside some alternations, and in long runs
// we saw it change its answer for the same pattern. So these tests check Syneto against itself:
// a group that switches a flag on for the whole pattern must behave exactly like the flag
// (that equivalence holds by the spec's definition of modifiers), and RegExp is still the
// reference for the flag version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SynetoRegExp } from "../src/index.js";
import { rng, randomPattern, randomText } from "./support/random.js";
import { hostMatchesInsidePair } from "./support/compare.js";

const result = (re, text) => {
  const m = re.exec(text);
  return m && { match: [...m], index: m.index };
};

test("(?i:p) behaves like p with the i flag, and (?-i:p) with i like p without it (3000 random patterns)", () => {
  const failures = [];
  for (let seed = 1; seed <= 3000; seed++) {
    const r = rng(seed * 31 + 5);
    const p = randomPattern(r);
    const base = r.pick(["", "u", "m", "s", "us", "mu"]);
    let host;
    try {
      host = { on: new RegExp(p, base + "i"), off: new RegExp(p, base) };
    } catch {
      continue; // invalid or unsupported patterns are covered by the differential test
    }
    let on, off;
    try {
      on = new SynetoRegExp(`(?i:${p})`, base);
      off = new SynetoRegExp(`(?-i:${p})`, base + "i");
    } catch (e) {
      if (e.code === "unsupported" || e.code === "too-large") continue;
      failures.push(`/${p}/${base}: ${e.message}`);
      continue;
    }
    for (let k = 0; k < 5; k++) {
      const text = randomText(r);
      // Skip the known V8 deviation (an empty match inside a surrogate pair; see v8-deviations.test.js).
      if (/u/.test(base) && (hostMatchesInsidePair(host.on, text) || hostMatchesInsidePair(host.off, text))) continue;
      const want = JSON.stringify([result(host.on, text), result(host.off, text)]);
      const got = JSON.stringify([result(on, text), result(off, text)]);
      if (want !== got) failures.push(`/${p}/${base} on ${JSON.stringify(text)}: want ${want}, got ${got}`);
    }
  }
  assert.deepEqual(failures.slice(0, 5), []);
});

test("(?m:p) and (?s:p) behave like the m and s flags", () => {
  for (const [p, text] of [["^b$", "a\nb\nc"], ["a.b", "a\nb"], ["^a.", "x\na\n"]]) {
    for (const f of ["m", "s"]) {
      assert.deepEqual(result(new SynetoRegExp(`(?${f}:${p})`), text), result(new RegExp(p, f), text), `(?${f}:${p})`);
    }
  }
});

test("a modifier applies only inside its group", () => {
  const re = new SynetoRegExp("a(?i:b)c");
  assert.equal(re.test("aBc"), true);
  assert.equal(re.test("AbC"), false);
  assert.equal(new SynetoRegExp("(?-i:a)b", "i").test("aB"), true);
  assert.equal(new SynetoRegExp("(?-i:a)b", "i").test("AB"), false);
  assert.equal(new SynetoRegExp("(?i:a(?-i:b))").test("Ab"), true);
  assert.equal(new SynetoRegExp("(?i:a(?-i:b))").test("AB"), false);
  assert.equal(new SynetoRegExp("(?m:^b)|^c").test("a\nc"), false);
  assert.equal(new SynetoRegExp("(?s:a.)b").test("a\nb"), true);
  assert.equal(new SynetoRegExp("(?s:a).b").test("a\nb"), false);
});

// The spec cases where V8 differs. Each comment gives the spec rule that decides the answer.
test("spec: \\w outside a (?i:) group keeps case-sensitive word characters, even with u", () => {
  // WordCharacters(rer) uses the record of the enclosing modifiers, so U+017F (ſ) is a word
  // character only where i and u are both on. V8 answers true here.
  assert.equal(new SynetoRegExp("(?i:)\\w", "u").test("ſ"), false);
  assert.equal(new SynetoRegExp("(?i:\\w)", "u").test("ſ"), true);
  assert.equal(new SynetoRegExp("\\w", "iu").test("ſ"), true);
});

test("spec: (?-i:) inside an alternation still turns case-insensitivity off", () => {
  // V8 matches "b" here; the class [\n-a] is case-sensitive inside (?-i:), and "b" is not in it.
  assert.equal(new SynetoRegExp("(?-i: |[\\n-a])", "i").test("b"), false);
  assert.equal(new SynetoRegExp("(?-i:[\\n-a])", "i").test("b"), false);
});

test("syntax errors in modifier groups match RegExp", () => {
  for (const p of ["(?-:a)", "(?ii:a)", "(?i-i:a)", "(?x:a)", "(?i)a", "(?i-:a", "(?:-i:a)"]) {
    let hostError = null;
    try {
      new RegExp(p);
    } catch (e) {
      hostError = e;
    }
    let ourError = null;
    try {
      new SynetoRegExp(p);
    } catch (e) {
      ourError = e;
    }
    assert.equal(Boolean(ourError), Boolean(hostError), p);
    if (ourError) assert.equal(ourError.code, "syntax", p);
  }
});
