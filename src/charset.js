// @ts-check
// Character sets and the character-level rules of JavaScript regular expressions:
// case-insensitive canonicalisation, \d \s \w, line terminators and Unicode properties.
import { FOLD_FROM, FOLD_TO } from "./casefold.js";

export const MAX_BMP = 0xffff;
export const MAX_CODE_POINT = 0x10ffff;

/**
 * An immutable set of code points, stored as sorted, non-overlapping, non-adjacent
 * inclusive ranges in one flat array: [lo0, hi0, lo1, hi1, ...].
 * Membership is a binary search, so a class like [^a-z] costs the same as [a].
 */
export class CharSet {
  /** @param {number[]} flat sorted, merged ranges */
  constructor(flat) {
    this.r = flat;
  }

  /** @param {Array<[number, number]>} ranges any order, may overlap */
  static fromRanges(ranges) {
    const sorted = ranges.filter(([lo, hi]) => lo <= hi).sort((a, b) => a[0] - b[0]);
    /** @type {number[]} */
    const flat = [];
    for (const [lo, hi] of sorted) {
      const n = flat.length;
      if (n && lo <= flat[n - 1] + 1) flat[n - 1] = Math.max(flat[n - 1], hi);
      else flat.push(lo, hi);
    }
    return new CharSet(flat);
  }

  /** @param {number[]} cps */
  static of(...cps) {
    return CharSet.fromRanges(cps.map((c) => [c, c]));
  }

  /** @param {number} c */
  has(c) {
    const r = this.r;
    let lo = 0;
    let hi = (r.length >> 1) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (c < r[2 * mid]) hi = mid - 1;
      else if (c > r[2 * mid + 1]) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /** @returns {Array<[number, number]>} */
  ranges() {
    /** @type {Array<[number, number]>} */
    const out = [];
    for (let i = 0; i < this.r.length; i += 2) out.push([this.r[i], this.r[i + 1]]);
    return out;
  }

  /** @param {CharSet} other */
  union(other) {
    return CharSet.fromRanges([...this.ranges(), ...other.ranges()]);
  }

  /** Complement within [0, max]. @param {number} max */
  negate(max) {
    /** @type {number[]} */
    const flat = [];
    let next = 0;
    for (let i = 0; i < this.r.length; i += 2) {
      if (this.r[i] > next) flat.push(next, this.r[i] - 1);
      next = this.r[i + 1] + 1;
    }
    if (next <= max) flat.push(next, max);
    return new CharSet(flat);
  }

  /** @param {CharSet} other */
  intersect(other) {
    return this.subtract(other.negate(MAX_CODE_POINT));
  }

  /** Members of this set that are not in other. @param {CharSet} other */
  subtract(other) {
    return this.negate(MAX_CODE_POINT).union(other).negate(MAX_CODE_POINT);
  }

  isEmpty() {
    return this.r.length === 0;
  }
}

/** Lazily built case-equivalence classes, one table per mode ("legacy" = no u flag). */
const equivCache = /** @type {Record<string, Map<number, number[]>>} */ ({});

/**
 * Canonicalize from the spec (22.2.2.7.3) for patterns without the `u` flag:
 * upper-case the code unit, but keep it if upper-casing yields several units
 * or maps a non-ASCII character into ASCII (so that U+017F 'ſ' never matches 's').
 * @param {number} c
 */
function canonLegacy(c) {
  const up = String.fromCharCode(c).toUpperCase();
  if (up.length !== 1) return c;
  const u = up.charCodeAt(0);
  return c >= 128 && u < 128 ? c : u;
}

/**
 * For every character that shares its canonical form with another character,
 * the list of all characters with that canonical form.
 * @param {boolean} unicode
 */
function equivalents(unicode) {
  const key = unicode ? "u" : "legacy";
  if (equivCache[key]) return equivCache[key];
  /** @type {Map<number, number[]>} canonical form -> members */
  const groups = new Map();
  const add = (/** @type {number} */ canon, /** @type {number} */ c) => {
    const g = groups.get(canon);
    if (g) g.push(c);
    else groups.set(canon, [c]);
  };
  if (unicode) {
    // With u, a character's canonical form is its simple case fold; unfolded characters fold to themselves.
    const folded = new Set();
    for (let i = 0; i < FOLD_FROM.length; i++) {
      add(FOLD_TO[i], FOLD_FROM[i]);
      folded.add(FOLD_FROM[i]);
    }
    for (const target of [...groups.keys()]) if (!folded.has(target)) add(target, target);
  } else {
    for (let c = 0; c <= MAX_BMP; c++) add(canonLegacy(c), c);
  }
  /** @type {Map<number, number[]>} */
  const map = new Map();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    for (const m of members) map.set(m, members);
  }
  equivCache[key] = map;
  return map;
}

/**
 * The set of characters that match `set` case-insensitively: every c for which some
 * member a of `set` has Canonicalize(a) == Canonicalize(c). Computed once per class at
 * compile time, so matching stays a plain lookup.
 * @param {CharSet} set
 * @param {boolean} unicode
 */
export function caseClose(set, unicode) {
  /** @type {Array<[number, number]>} */
  const extra = [];
  for (const [c, members] of equivalents(unicode)) {
    if (set.has(c)) for (const m of members) extra.push([m, m]);
  }
  return extra.length ? set.union(CharSet.fromRanges(extra)) : set;
}

export const DIGITS = CharSet.fromRanges([[0x30, 0x39]]);
export const LINE_TERMINATORS = CharSet.of(0x0a, 0x0d, 0x2028, 0x2029);
// WhiteSpace and LineTerminator from the spec (\s). U+FEFF is the BOM.
export const SPACES = CharSet.fromRanges([
  [0x09, 0x0d], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a],
  [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff],
]);
const BASIC_WORD = CharSet.fromRanges([[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]);

/**
 * WordCharacters from the spec. With both `u` and `i`, characters whose case fold is a basic
 * word character also count (U+017F ſ and U+212A Kelvin sign), which changes \w, \W, \b and \B.
 * @param {boolean} unicode @param {boolean} ignoreCase
 */
export function wordChars(unicode, ignoreCase) {
  return unicode && ignoreCase ? caseClose(BASIC_WORD, true) : BASIC_WORD;
}

const propertyCache = new Map();

/**
 * The set for a Unicode property escape body such as "L", "Script=Greek" or "ASCII".
 * The JavaScript runtime is used only as a Unicode database: each code point is tested once
 * against a single-character class, and the result is cached as a CharSet of our own.
 * Returns null if the property name is not valid in a `u` pattern.
 * @param {string} body
 */
export function propertySet(body) {
  if (propertyCache.has(body)) return propertyCache.get(body);
  let probe;
  try {
    probe = new RegExp(`^\\p{${body}}$`, "u");
  } catch {
    propertyCache.set(body, null);
    return null;
  }
  /** @type {Array<[number, number]>} */
  const ranges = [];
  let start = -1;
  for (let c = 0; c <= MAX_CODE_POINT + 1; c++) {
    const inSet = c <= MAX_CODE_POINT && probe.test(String.fromCodePoint(c));
    if (inSet && start < 0) start = c;
    else if (!inSet && start >= 0) {
      ranges.push([start, c - 1]);
      start = -1;
    }
  }
  const set = CharSet.fromRanges(ranges);
  propertyCache.set(body, set);
  return set;
}

/** Simple case folding as a function (scf in the spec): the folded form of c, or c itself. */
let foldMap = /** @type {Map<number, number> | null} */ (null);
export function simpleFold(/** @type {number} */ c) {
  if (!foldMap) foldMap = new Map(FOLD_FROM.map((from, i) => [from, FOLD_TO[i]]));
  return foldMap.get(c) ?? c;
}

/** Every character whose simple case fold is a different character. */
let unfoldedChars = /** @type {CharSet | null} */ (null);
function notCanonical() {
  return (unfoldedChars ??= CharSet.of(...FOLD_FROM));
}

/**
 * MaybeSimpleCaseFolding from the spec, for the v flag with i: every member replaced by its
 * simple case fold. Sets with v and i are kept in this folded form, so complements are taken
 * within the folded characters only, as the spec's CharacterComplement requires.
 * @param {CharSet} set
 */
export function foldSet(set) {
  /** @type {Array<[number, number]>} */
  const folded = [];
  for (const c of FOLD_FROM) if (set.has(c)) folded.push([simpleFold(c), simpleFold(c)]);
  return set.subtract(notCanonical()).union(CharSet.fromRanges(folded));
}

/** CharacterComplement for v with i: the folded characters not in the (folded) set. @param {CharSet} set */
export function complementFolded(set) {
  return set.negate(MAX_CODE_POINT).subtract(notCanonical());
}
