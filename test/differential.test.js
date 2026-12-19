// Differential testing: thousands of generated patterns, flags and texts, each run through both
// the built-in RegExp and Steady. Every observable result must agree: whether the pattern is
// accepted, the match, every group, index, indices (d flag), lastIndex, and replace/split/match/
// matchAll/search output.
//
// Defaults keep `npm test` quick. For a long run: DIFF_SEEDS=200000 node --test test/differential.test.js
// A failure prints its seed; replay one with DIFF_FROM=<seed> DIFF_SEEDS=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rng, randomPattern, junkPattern, randomFlags, randomText } from "./support/random.js";
import { compare } from "./support/compare.js";

const SEEDS = Number(process.env.DIFF_SEEDS ?? 4000);
const FROM = Number(process.env.DIFF_FROM ?? 1);

/** @param {(r: ReturnType<typeof rng>) => string} makePattern */
function sweep(makePattern, salt) {
  const failures = [];
  const counts = { match: 0, syntax: 0, unsupported: 0, hostDeviation: 0 };
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    const r = rng(seed * 7919 + salt);
    const pattern = makePattern(r);
    const flags = randomFlags(r);
    const texts = Array.from({ length: 6 }, () => randomText(r));
    const outcome = {};
    let diff;
    try {
      diff = compare(pattern, flags, texts, outcome);
    } catch (error) {
      diff = `/${pattern}/${flags} crashed the harness: ${error.stack}`;
    }
    counts[outcome.kind] = (counts[outcome.kind] ?? 0) + 1;
    counts.hostDeviation += outcome.hostDeviation ?? 0;
    if (diff) failures.push(`seed ${seed}: ${diff}`);
  }
  return { failures, counts };
}

test(`grammar-generated patterns agree with RegExp (${SEEDS} patterns x 6 texts)`, (t) => {
  const { failures, counts } = sweep((r) => randomPattern(r), 1);
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.match > SEEDS * 0.6, "most generated patterns should be valid and supported");
  assert.deepEqual(failures.slice(0, 5), []);
});

test(`token-soup patterns: Steady rejects exactly what RegExp rejects (${SEEDS} patterns)`, (t) => {
  const { failures, counts } = sweep((r) => junkPattern(r), 2);
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.syntax > SEEDS * 0.4, "most token soup should be a syntax error");
  assert.deepEqual(failures.slice(0, 5), []);
});
