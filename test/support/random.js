// Seeded random generators for differential testing. The same seed always gives the same
// patterns, so any failure can be replayed exactly: `SEED=123 node --test test/differential.test.js`.

/** mulberry32: small, fast, good enough for test generation. */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (arr) => arr[int(arr.length)];
  const chance = (p) => next() < p;
  return { next, int, pick, chance };
}

// Characters chosen to hit the interesting cases: case pairs, word/non-word, line terminators,
// characters with unusual case folding (ſ U+017F, K U+212A, ß, İ), astral and lone surrogates.
export const TEXT_CHARS = [
  "a", "a", "b", "b", "c", "A", "B", "0", "1", "_", " ", "-", ".", "\n", "\r", "\u2028",
  "é", "É", "ſ", "s", "S", "K", "k", "\u212a", "ß", "ẞ", "İ", "i", "😀", "\ud83d", "\ude00", "\t", "/", "x", "y",
  "👨‍👩‍👧", "🇳🇬", "1️⃣", "👋🏽", "&", "q",
];

/** A random text of 0 to maxLen characters. */
export function randomText(r, maxLen = 10) {
  let s = "";
  const n = r.int(maxLen + 1);
  for (let i = 0; i < n; i++) s += r.pick(TEXT_CHARS);
  return s;
}

const LITERALS = ["a", "b", "c", "A", "B", "0", "1", "_", " ", "-", "é", "ſ", "k", "K", "s", "ß", "x", "😀", "\\/", "\\.", "\\-"];
const ESCAPES = ["\\d", "\\D", "\\w", "\\W", "\\s", "\\S", "\\n", "\\t", "\\x41", "\\u0061", "\\0", "\\cJ", "\\u{1F600}", "\\uD83D\\uDE00", "\\uD83D"];
const RARE = [
  "{", "}", "]", "\\c", "\\c1", "\\1", "\\2", "\\8", "\\12", "\\101", "\\x4", "\\u12", "\\k", "\\k<n1>", "\\p{L}", "\\P{Lu}",
  "\\p{Script=Greek}", "\\a", "\\-", "\\_", "\\u{41}", "[\\d-z]", "[a-\\w]", "[\\b]", "[\\c_]", "[\\8]", "(?=a)", "(?<!b)", "a{,2}", "x{2,1}",
];
const CLASS_ITEMS = ["a", "b", "z", "A", "0", "9", "_", "-", "ſ", "k", "é", "\\d", "\\w", "\\s", "\\W", "\\D", "\\n", "\\]", "\\\\", "^", ".", "😀", "\\b", "\\-"];

/** A random pattern that is usually valid, built from the regex grammar. */
export function randomPattern(r, depth = 0) {
  const parts = [];
  const n = 1 + r.int(depth === 0 ? 4 : 3);
  for (let i = 0; i < n; i++) parts.push(term(r, depth));
  let p = parts.join("");
  if (depth < 2 && r.chance(0.2)) p += "|" + randomPattern(r, depth + 1);
  return p;
}

function term(r, depth) {
  const roll = r.next();
  let atom;
  if (roll < 0.3) atom = r.pick(LITERALS);
  else if (roll < 0.4) atom = ".";
  else if (roll < 0.5) atom = r.pick(ESCAPES);
  else if (roll < 0.6) atom = charClass(r);
  else if (roll < 0.66) return r.pick(["^", "$", "\\b", "\\B"]);
  else if (roll < 0.7) atom = r.pick(RARE);
  else if (depth < 3) {
    // No (?i:) groups here: V8 handles them inconsistently (see README), so they get a metamorphic test instead.
    const open = r.pick(["(", "(", "(?:", "(?<n1>", "(?<n2>", "(?m:", "(?s:", "(?-s:", "(?m-s:", "(?=", "(?!", "(?<=", "(?<!"]);
    atom = open + randomPattern(r, depth + 1) + ")";
  } else atom = r.pick(LITERALS);
  if (r.chance(0.35)) {
    atom += r.pick(["*", "+", "?", "{2}", "{0,2}", "{1,}", "{0}", "{2,3}"]);
    if (r.chance(0.3)) atom += "?";
  }
  return atom;
}

// v-flag class pieces: nested classes, set operations, string disjunctions, properties of strings.
const V_ITEMS = ["[a-c]", "[^a]", "\\q{ab|c}", "\\q{}", "\\q{👨‍👩‍👧|x}", "\\p{RGI_Emoji}", "\\p{RGI_Emoji_Flag_Sequence}", "\\p{L}", "\\w", "\\d", "[\\q{ab}]", "\\&", "\\-", "&", "&&", "--", "[[a-z]--[aeiou]]"];

function charClass(r) {
  if (r.chance(0.35)) {
    // Only meaningful with v (without it, mostly a different literal class), which tests both readings.
    let s = "[" + (r.chance(0.2) ? "^" : "");
    const n = r.int(4);
    const op = r.pick(["", "", "&&", "--"]);
    for (let i = 0; i < n; i++) s += (i && op ? op : "") + r.pick(V_ITEMS);
    return s + "]";
  }
  let s = "[" + (r.chance(0.3) ? "^" : "");
  const n = r.int(4);
  for (let i = 0; i < n; i++) {
    s += r.pick(CLASS_ITEMS);
    if (r.chance(0.25)) s += "-" + r.pick(CLASS_ITEMS);
  }
  return s + "]";
}

const JUNK = ["(", ")", "[", "]", "{", "}", "|", "*", "+", "?", "^", "$", ".", "\\", "-", ",", "<", ">", "=", "!", ":", "a", "1", "2", "k", "u", "x", "c", "p", "{1}", "{1,", "(?", "(?<", "\\u{", "\\p{"];

/** Random token soup: mostly invalid, to check that syntax errors agree with the built-in RegExp. */
export function junkPattern(r) {
  let s = "";
  const n = 1 + r.int(8);
  for (let i = 0; i < n; i++) s += r.pick(JUNK);
  return s;
}

export function randomFlags(r) {
  let f = "";
  for (const c of "dgimsuy") if (r.chance(0.3)) f += c;
  // v replaces u a third of the time (u and v together is a syntax error, also worth testing now and then).
  if (r.chance(0.33)) f = f.includes("u") || r.chance(0.5) ? f.replace("u", "") + "v" : f;
  else if (r.chance(0.01)) f += f.includes("u") ? "v" : "uv";
  return f;
}
