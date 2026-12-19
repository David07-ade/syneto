// @ts-check
// Static ReDoS analysis: finds the shapes in a pattern that make a backtracking engine (like V8's
// RegExp) slow, and builds an input that should trigger each one. It reads Syneto's syntax tree and
// changes nothing in the engine.
//
// A finding is only a suspicion. The scanner and profiler confirm it by timing the built-in RegExp
// on the generated input (see profile.js), because these rules over-approximate on purpose: missing
// a real vulnerability is worse than reporting one that timing then clears.
//
// The three shapes, after the classification by Weideman et al. ("Analyzing matching time behavior of
// backtracking regular expression matchers by using ambiguity of NFA", CIAA 2016):
//   nested      an unbounded loop containing another unbounded loop that can match the same text
//               in more than one way: (a+)+, (\w+\s?)*. Exponential.
//   overlap     an unbounded loop over alternatives that can match the same text: (a|aa)+, (\w|\d)*.
//               Exponential.
//   adjacent    two unbounded loops in a row that can trade characters: \d+\d+, .*.*=. Polynomial.
//   search      an unanchored pattern starting with an unbounded loop followed by something that can
//               fail: \s+$. Each start position rescans the run, so quadratic.
import { parse } from "../parse.js";
import { CharSet, DIGITS, SPACES, LINE_TERMINATORS, MAX_BMP, MAX_CODE_POINT, wordChars } from "../charset.js";

/**
 * @typedef {import("../parse.js").Node} Node
 * @typedef {{
 *   kind: "nested" | "overlap" | "adjacent" | "search",
 *   growth: "exponential" | "polynomial",
 *   where: string,
 *   explanation: string,
 *   fix: string,
 *   attack: { prefix: string, pump: string, suffixes: string[] },
 * }} Finding
 * @typedef {{ findings: Finding[], error?: string, code?: string }} Analysis
 */

const EMPTY = new CharSet([]);

/**
 * Analyse a pattern. Never throws: a pattern that does not parse comes back with `error` set
 * (and `code` "syntax", or "unsupported" for backreferences, which the analysis cannot read).
 * @param {string} pattern @param {string} [flags]
 * @returns {Analysis}
 */
export function analyze(pattern, flags = "") {
  if (!/^(?!.*(.).*\1)[dgimsuvy]*$/.test(flags) || (flags.includes("u") && flags.includes("v"))) {
    return { findings: [], error: "Invalid flags", code: "syntax" };
  }
  let ast;
  try {
    const has = (/** @type {string} */ f) => flags.includes(f);
    ast = parse(pattern, { i: has("i"), m: has("m"), s: has("s"), u: has("u"), v: has("v") }, flags).ast;
  } catch (e) {
    const err = /** @type {any} */ (e);
    return { findings: [], error: err.reason ?? err.message, code: err.code ?? "syntax" };
  }
  /** @type {Finding[]} */
  const findings = [];
  const seen = new Set();
  const add = (/** @type {Finding} */ f) => {
    const key = f.kind + f.where;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push(f);
    }
  };
  const anchored = flags.includes("y") || startsAnchored(ast);
  walk(ast, [], add);
  if (!anchored) searchRisk(ast, add);
  // Most severe first: exponential before polynomial.
  findings.sort((a, b) => (a.growth === b.growth ? 0 : a.growth === "exponential" ? -1 : 1));
  return { findings };
}

/**
 * Visit every node with its path from the root (the ancestors, outermost first), so an attack
 * can be built from what has to be matched before the risky part.
 * @param {Node} node @param {Node[]} path @param {(f: Finding) => void} add
 */
function walk(node, path, add) {
  const here = [...path, node];
  if (node.type === "repeat" && node.max === Infinity) {
    const prefix = prefixBefore(here);
    // nested: an unbounded loop inside this one, whose text this loop's body can repeat.
    for (const inner of innerLoops(node.body)) {
      const chars = charsOf(inner.body);
      if (chars.intersect(first(node.body)).isEmpty() || !canMatchWith(node.body, chars)) continue;
      add({
        kind: "nested",
        growth: "exponential",
        where: print(node),
        explanation: `The loop ${print(node)} contains the loop ${print(inner)}, and both can match the same run of ${describe(chars)}. ` +
          "On a long run that is not followed by a match, a backtracking engine tries every way of splitting the run between them: 2^n ways for n characters.",
        fix: `Remove the nesting so each character can be matched only one way, for example ${print(inner)} on its own instead of ${print(node)}, or run the pattern with Syneto.`,
        attack: { prefix, pump: sample(inner.body) || sample(node.body), suffixes: killers(chars) },
      });
    }
    // overlap: alternatives inside the loop that can match the same text.
    const alts = alternativesOf(node.body);
    for (let i = 0; i < alts.length; i++) {
      for (let j = i + 1; j < alts.length; j++) {
        const shared = first(alts[i]).intersect(first(alts[j]));
        if (shared.isEmpty() || !canMatchWith(alts[i], shared) || !canMatchWith(alts[j], shared)) continue;
        const pump = shortest(sampleWith(alts[i], shared), sampleWith(alts[j], shared));
        add({
          kind: "overlap",
          growth: "exponential",
          where: print(node),
          explanation: `Inside the loop ${print(node)}, the alternatives ${print(alts[i])} and ${print(alts[j])} can both match ${describe(shared)}. ` +
            "A run of such text can be split between them in exponentially many ways, and a backtracking engine tries them all before failing.",
          fix: "Make the alternatives match different text (for example merge them into one character class), or run the pattern with Syneto.",
          attack: { prefix, pump, suffixes: killers(shared) },
        });
      }
    }
  }
  if (node.type === "seq") adjacentRisk(node, here, add);
  for (const child of children(node)) walk(child, here, add);
}

/**
 * adjacent: in a sequence, two unbounded loops that can trade characters, with only text between
 * them that those characters can also match (or nothing). Each split point is tried: polynomial.
 * @param {Extract<Node, { type: "seq" }>} seq @param {Node[]} here @param {(f: Finding) => void} add
 */
function adjacentRisk(seq, here, add) {
  const items = seq.items;
  for (let i = 0; i < items.length; i++) {
    const x = unboundedLoop(items[i]);
    if (!x) continue;
    for (let j = i + 1; j < items.length; j++) {
      const y = unboundedLoop(items[j]);
      const shared = charsOf(x.body).intersect(y ? charsOf(y.body) : EMPTY);
      if (y && !shared.isEmpty() && items.slice(i + 1, j).every((m) => canMatchWith(m, shared))) {
        add({
          kind: "adjacent",
          growth: "polynomial",
          where: `${print(items[i])}…${print(items[j])}`,
          explanation: `${print(items[i])} and ${print(items[j])} can both match ${describe(shared)}, so a run of it can be divided between them at any point. ` +
            "When the rest of the pattern fails, a backtracking engine tries every division: quadratic time or worse.",
          fix: "Make the two parts match different characters, or merge them into one loop, or run the pattern with Syneto.",
          attack: { prefix: prefixBefore([...here, items[i]]), pump: pick(shared), suffixes: killers(shared) },
        });
        break;
      }
      if (!canMatchWith(items[j], charsOf(x.body))) break; // something in between breaks the run
    }
  }
}

/**
 * search: without ^ or the y flag, the engine retries the pattern at every position. If the pattern
 * starts with an unbounded loop and then needs something that may be missing, each retry rescans
 * the rest of the run: quadratic in the run's length.
 * @param {Node} ast @param {(f: Finding) => void} add
 */
function searchRisk(ast, add) {
  for (const alt of alternativesOf(ast)) {
    const items = alt.type === "seq" ? alt.items : [alt];
    const loop = items.length ? unboundedLoop(items[0]) : null;
    if (!loop || items.length < 2) continue; // a lone loop succeeds at the first match: no retries
    const chars = charsOf(loop.body);
    add({
      kind: "search",
      growth: "polynomial",
      where: print(items[0]),
      explanation: `The pattern starts with ${print(items[0])} and is not anchored, so on a long run of ${describe(chars)} that ends without a match, ` +
        "the engine starts again at every position of the run and rescans the rest of it: quadratic time.",
      fix: "Anchor the pattern (^ or the y flag) if it should only match at the start, use a string method such as trimEnd() for trimming, or run the pattern with Syneto.",
      attack: { prefix: "", pump: sample(loop.body), suffixes: killers(chars) },
    });
  }
}

// ---- tree helpers ----

/** @param {Node} n @returns {Node[]} */
function children(n) {
  switch (n.type) {
    case "seq": return n.items;
    case "alt": return n.alts;
    case "group": case "repeat": case "look": return [n.body];
    default: return [];
  }
}

/** The node as an unbounded loop (looking through groups), or null. @param {Node} n */
function unboundedLoop(n) {
  while (n.type === "group") n = n.body;
  return n.type === "repeat" && n.max === Infinity ? n : null;
}

/** Unbounded loops inside n, at any depth. @param {Node} n @returns {Array<Extract<Node, { type: "repeat" }>>} */
function innerLoops(n) {
  const found = [];
  const visit = (/** @type {Node} */ m) => {
    if (m.type === "repeat" && m.max === Infinity) found.push(m);
    if (m.type !== "look") children(m).forEach(visit);
  };
  visit(n);
  return found;
}

/** The top-level alternatives of n, looking through groups. @param {Node} n @returns {Node[]} */
function alternativesOf(n) {
  while (n.type === "group") n = n.body;
  return n.type === "alt" ? n.alts : [n];
}

/** Does every match start with ^ (without the m flag)? @param {Node} n @returns {boolean} */
function startsAnchored(n) {
  switch (n.type) {
    case "assert": return n.kind === "start" && !n.multiline;
    case "seq": return n.items.length > 0 && startsAnchored(n.items[0]);
    case "alt": return n.alts.every(startsAnchored);
    case "group": return startsAnchored(n.body);
    default: return false;
  }
}

/** @param {Node} n @returns {boolean} */
function nullable(n) {
  switch (n.type) {
    case "set": return false;
    case "seq": return n.items.every(nullable);
    case "alt": return n.alts.some(nullable);
    case "group": return nullable(n.body);
    case "repeat": return n.min === 0 || nullable(n.body);
    default: return true;
  }
}

/** Every character n can start with. @param {Node} n @returns {CharSet} */
function first(n) {
  switch (n.type) {
    case "set": return n.set;
    case "alt": return n.alts.reduce((a, m) => a.union(first(m)), EMPTY);
    case "group": case "repeat": return first(n.body);
    case "seq": {
      let acc = EMPTY;
      for (const m of n.items) {
        acc = acc.union(first(m));
        if (!nullable(m)) break;
      }
      return acc;
    }
    default: return EMPTY;
  }
}

/** Every character n can consume anywhere. @param {Node} n @returns {CharSet} */
function charsOf(n) {
  if (n.type === "set") return n.set;
  if (n.type === "look") return EMPTY;
  return children(n).reduce((a, m) => a.union(charsOf(m)), EMPTY);
}

/** Can n match some string (maybe empty) made only of characters in `chars`? @param {Node} n @param {CharSet} chars @returns {boolean} */
function canMatchWith(n, chars) {
  switch (n.type) {
    case "set": return !n.set.intersect(chars).isEmpty();
    case "seq": return n.items.every((m) => canMatchWith(m, chars));
    case "alt": return n.alts.some((m) => canMatchWith(m, chars));
    case "group": return canMatchWith(n.body, chars);
    case "repeat": return n.min === 0 || canMatchWith(n.body, chars);
    default: return true;
  }
}

// ---- building attack strings ----

/** A readable character from the set. @param {CharSet} set */
function pick(set) {
  for (const c of "a0 xA_-.!") if (set.has(/** @type {number} */ (c.codePointAt(0)))) return c;
  const r = set.ranges()[0];
  return r ? String.fromCodePoint(r[0]) : "";
}

/** A short string n matches. @param {Node} n @returns {string} */
function sample(n) {
  switch (n.type) {
    case "set": return pick(n.set);
    case "seq": return n.items.map(sample).join("");
    case "alt": return shortest(...n.alts.map(sample));
    case "group": return sample(n.body);
    case "repeat": return sample(n.body).repeat(Math.min(n.min, 50));
    default: return "";
  }
}

/** Like sample, but using characters from `chars` where it can. @param {Node} n @param {CharSet} chars @returns {string} */
function sampleWith(n, chars) {
  switch (n.type) {
    case "set": return pick(n.set.intersect(chars)) || pick(n.set);
    case "seq": return n.items.map((m) => sampleWith(m, chars)).join("");
    case "alt": return shortest(...n.alts.filter((m) => canMatchWith(m, chars)).map((m) => sampleWith(m, chars)));
    case "group": return sampleWith(n.body, chars);
    case "repeat": return sampleWith(n.body, chars).repeat(Math.max(1, Math.min(n.min, 50)));
    default: return "";
  }
}

/** @param {string[]} xs */
function shortest(...xs) {
  return xs.reduce((a, b) => (b.length < a.length ? b : a), xs[0] ?? "");
}

/** What has to be matched before the last node of `path`: the items before it in each enclosing sequence. @param {Node[]} path */
function prefixBefore(path) {
  let out = "";
  for (let k = 0; k < path.length - 1; k++) {
    const parent = path[k];
    if (parent.type === "seq") {
      const idx = parent.items.indexOf(path[k + 1]);
      out += parent.items.slice(0, idx).map(sample).join("");
    }
  }
  return out;
}

/** Characters to end an attack with: ones the pumped run cannot continue with, so the match fails late. @param {CharSet} chars */
function killers(chars) {
  const out = [];
  for (const c of ["!", "\u0000", "\n", " ", "x", "A", "0", "-", "_", "a"]) {
    if (!chars.has(/** @type {number} */ (c.codePointAt(0)))) out.push(c);
    if (out.length === 4) break;
  }
  return out.length ? out : ["\u{10FFFF}"];
}

// ---- printing ----

const WORD = wordChars(false, false);
const same = (/** @type {CharSet} */ a, /** @type {CharSet} */ b) => a.r.length === b.r.length && a.r.every((v, i) => v === b.r[i]);
const esc = (/** @type {number} */ c) => {
  const s = String.fromCodePoint(c);
  if (c < 0x20 || c === 0x7f) return `\\x${c.toString(16).padStart(2, "0")}`;
  return /[\\^$.*+?()[\]{}|/-]/.test(s) ? `\\${s}` : s;
};

/** A set as regex text: \d, \w, \s, ., a literal, or a short class. @param {CharSet} set */
function printSet(set) {
  if (same(set, DIGITS)) return "\\d";
  if (same(set, WORD)) return "\\w";
  if (same(set, SPACES)) return "\\s";
  const r = set.ranges();
  if (r.length === 1 && r[0][0] === r[0][1]) return esc(r[0][0]);
  for (const max of [MAX_BMP, MAX_CODE_POINT]) {
    if (same(set, LINE_TERMINATORS.negate(max))) return ".";
    if (same(set, new CharSet([0, max]))) return "[^]";
  }
  const parts = r.slice(0, 4).map(([lo, hi]) => (lo === hi ? esc(lo) : `${esc(lo)}-${esc(hi)}`));
  return `[${parts.join("")}${r.length > 4 ? "…" : ""}]`;
}

/** A node as (approximate) regex text, for messages. @param {Node} n @returns {string} */
export function print(n) {
  switch (n.type) {
    case "set": return printSet(n.set);
    case "seq": return n.items.map(print).join("");
    case "alt": return n.alts.map(print).join("|");
    case "group": return `(${n.index === null ? "?:" : ""}${print(n.body)})`;
    case "repeat": {
      const body = n.body.type === "set" || n.body.type === "group" ? print(n.body) : `(?:${print(n.body)})`;
      const q = n.min === 0 && n.max === Infinity ? "*" : n.min === 1 && n.max === Infinity ? "+" : n.min === 0 && n.max === 1 ? "?"
        : n.max === Infinity ? `{${n.min},}` : n.min === n.max ? `{${n.min}}` : `{${n.min},${n.max}}`;
      return body + q + (n.greedy ? "" : "?");
    }
    case "assert": return n.kind === "start" ? "^" : n.kind === "end" ? "$" : n.kind === "word" ? "\\b" : "\\B";
    case "look": return `(?${n.ahead ? "" : "<"}${n.negative ? "!" : "="}${print(n.body)})`;
    default: return "";
  }
}

/** A set in words, for explanations. @param {CharSet} set */
function describe(set) {
  if (set.r.length === 2 && set.r[0] === set.r[1]) return JSON.stringify(String.fromCodePoint(set.r[0]));
  const p = printSet(set);
  return p === "." || p === "[^]" ? "any character" : p;
}
