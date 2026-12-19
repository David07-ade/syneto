// The main claim: no pattern and no text can make Syneto hang. The work is measured in
// instruction visits ("steps"), which is deterministic, so these tests never flake on a slow machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SynetoRegExp } from "../src/index.js";
import { ATTACKS } from "../examples/attacks.js";
import { rng, randomPattern, randomText } from "./support/random.js";

/** Steps for one exec of `re` on `text`. */
function steps(re, text) {
  re.stats.steps = 0;
  re.lastIndex = 0;
  re.exec(text);
  return re.stats.steps;
}

/**
 * The bound the VM guarantees (see vm.js): at each of the n+1 positions, plus the start, each state is
 * entered at most once while following empty moves, plus one visit per live thread (at most one
 * per instruction). So steps <= (n + 2) x (stateCount + programSize).
 */
const bound = (re, n) => (n + 2) * (re.stateCount + re.programSize);

for (const a of ATTACKS) {
  test(`${a.name}: /${a.pattern}/ on a 100,000-character attack stays within the linear bound`, () => {
    const re = new SynetoRegExp(a.pattern, a.flags);
    const text = a.attack(100_000);
    const s = steps(re, text);
    assert.ok(s <= bound(re, text.length), `${s} steps > bound ${bound(re, text.length)}`);
  });

  test(`${a.name}: doubling the attack at most doubles the work`, () => {
    const re = new SynetoRegExp(a.pattern, a.flags);
    const small = steps(re, a.attack(20_000));
    const large = steps(re, a.attack(40_000));
    assert.ok(large <= 2.01 * small, `20k: ${small} steps, 40k: ${large} steps`);
  });

  test(`${a.name}: same answer as RegExp on attack sizes RegExp can still finish`, () => {
    const re = new SynetoRegExp(a.pattern, a.flags);
    const host = new RegExp(a.pattern, a.flags);
    for (const n of [0, 1, 2, 5, 12]) {
      const text = a.attack(n);
      assert.deepEqual(re.exec(text), host.exec(text), `n = ${n}`);
      assert.deepEqual(re.exec(text + "aa"), host.exec(text + "aa"), `n = ${n}, extended`);
    }
  });
}

test("the step bound holds for 2,000 random patterns on random texts", () => {
  let checked = 0;
  for (let seed = 1; seed <= 2000; seed++) {
    const r = rng(seed * 13 + 3);
    let re;
    try {
      re = new SynetoRegExp(randomPattern(r), r.pick(["", "i", "u", "gimsu", "y"]));
    } catch {
      continue;
    }
    const text = randomText(r, 40).repeat(1 + r.int(20));
    const s = steps(re, text);
    assert.ok(s <= bound(re, text.length), `/${re.source}/${re.flags}: ${s} > ${bound(re, text.length)}`);
    checked++;
  }
  assert.ok(checked > 1200);
});

test("an exponential pattern on a megabyte of text finishes", () => {
  const re = new SynetoRegExp("^(a+)+$");
  const text = "a".repeat(1_000_000) + "!";
  assert.equal(re.test(text), false);
  assert.ok(re.stats.steps <= bound(re, text.length));
});

test("nested quantifiers inside counted repetition: ((a*)*b?){10} on 50,000 characters", () => {
  const re = new SynetoRegExp("^((a*)*b?){10}$");
  const text = "a".repeat(50_000) + "c";
  assert.equal(re.test(text), false);
  assert.ok(re.stats.steps <= bound(re, text.length));
});
