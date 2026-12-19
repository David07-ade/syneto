// Places where V8 (the engine in Node.js and Chrome) gives a different answer from the ECMAScript
// specification, found by the differential tests. For each one, Steady gives the spec's answer.
// The V8 answer is recorded for the README but not asserted, so a V8 fix cannot break the suite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SteadyRegExp } from "../src/index.js";

const v8 = (pattern, flags, text) => {
  const m = new RegExp(pattern, flags).exec(text);
  return m && [m.index, m[0]];
};
const steady = (pattern, flags, text) => {
  const m = new SteadyRegExp(pattern, flags).exec(text);
  return m && [m.index, m[0]];
};

test("1. A negated class before $ misses an astral character at the end of the text (u flag)", (t) => {
  // [^a] with u matches any code point except "a", 😀 included; $ then matches at the end.
  for (const p of ["[^a]$", "[\\W]$", "[^\\w]$", "[\\D]$"]) {
    assert.deepEqual(steady(p, "u", "😀"), [0, "😀"], p);
    t.diagnostic(`/${p}/u on "😀": V8 gives ${JSON.stringify(v8(p, "u", "😀"))}, spec [0,"😀"]`);
  }
  assert.deepEqual(steady("[^.!?]$", "u", "See you 👋"), [8, "👋"]);
});

test("2. Empty matches between the two halves of a surrogate pair (u flag)", (t) => {
  // With u the input is a list of code points, so no position lies inside 😀.
  // \B at the end of "K😀": the previous code point and the end are both non-word.
  assert.deepEqual(steady("\\B", "u", "K😀"), [3, ""]);
  t.diagnostic(`/\\B/u on "K😀": V8 gives ${JSON.stringify(v8("\\B", "u", "K😀"))}, spec [3,""]`);
});

test("3. \\w and \\b outside a (?i:) group become case-insensitive (u flag)", (t) => {
  // WordCharacters uses the flags in force where \w appears; ſ (U+017F) is a word character only with i and u.
  assert.equal(steady("(?i:)\\w", "u", "ſ"), null);
  t.diagnostic(`/(?i:)\\w/u on "ſ": V8 gives ${JSON.stringify(v8("(?i:)\\w", "u", "ſ"))}, spec null`);
});

test("4. (?-i:) is ignored for a class inside an alternation", (t) => {
  // Inside (?-i:), [\n-a] is case-sensitive: "b" (U+0062) is outside the range U+000A to U+0061.
  assert.equal(steady("(?-i: |[\\n-a])", "i", "b"), null);
  t.diagnostic(`/(?-i: |[\\n-a])/i on "b": V8 gives ${JSON.stringify(v8("(?-i: |[\\n-a])", "i", "b"))}, spec null`);
});
