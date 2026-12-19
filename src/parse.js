// @ts-check
// Parser: pattern source -> syntax tree, following ECMAScript 2025 section 22.2.1 and the web
// compatibility grammar of Annex B.1.2 (which applies when the `u` flag is off).
//
// Every syntax error the built-in RegExp would raise is raised here too. Backreferences, which are
// valid but cannot be matched in linear time, are parsed in full first and rejected only at the end,
// so a pattern with a real syntax error always reports the syntax error.
import { RegexError } from "./errors.js";
import {
  CharSet, caseClose, DIGITS, SPACES, LINE_TERMINATORS, MAX_BMP, MAX_CODE_POINT, wordChars, propertySet,
  foldSet, complementFolded, simpleFold,
} from "./charset.js";
import { STRING_PROPERTY_DATA } from "./emoji.js";

/** With the v flag, these pairs are reserved inside a class (ES2024 ClassSetReservedDoublePunctuator). */
const DOUBLE_PUNCTUATORS = ["&&", "!!", "##", "$$", "%%", "**", "++", ",,", "..", "::", ";;", "<<", "==", ">>", "??", "@@", "^^", "``", "~~"];
/** Characters that must be escaped inside a v-mode class, and punctuators that may be escaped there. */
const CLASS_SET_SYNTAX = "()[]{}/-\\|";
const CLASS_SET_RESERVED = "&-!#%,:;<=>@`~";
/** Unicode properties of strings (only valid with v), from Unicode's emoji data (src/emoji.js). */
const STRING_PROPERTIES = new Set([
  "Basic_Emoji", "Emoji_Keycap_Sequence", "RGI_Emoji_Modifier_Sequence", "RGI_Emoji_Flag_Sequence",
  "RGI_Emoji_Tag_Sequence", "RGI_Emoji_ZWJ_Sequence", "RGI_Emoji",
]);

/**
 * A v-mode class value: single characters plus strings (from \q{...}). With the i flag both are
 * kept in simple-case-folded form, as the spec's MaybeSimpleCaseFolding requires.
 * mayContainStrings is the spec's syntactic MayContainStrings, which decides whether [^...] is allowed.
 * @typedef {{ chars: CharSet, strings: Set<string>, mayContainStrings: boolean }} ClassSet
 */

/** Largest {n,m} bound we accept: each repetition is a copy of the body in the compiled program. */
export const MAX_REPEAT = 1000;
/** Deepest group nesting we accept, so hostile patterns cannot overflow the call stack. */
export const MAX_DEPTH = 500;

/**
 * @typedef {{ type: "set", set: CharSet }
 *   | { type: "empty" }
 *   | { type: "seq", items: Node[] }
 *   | { type: "alt", alts: Node[] }
 *   | { type: "group", index: number | null, body: Node }
 *   | { type: "repeat", min: number, max: number, greedy: boolean, body: Node,
 *       firstGroup: number, lastGroup: number, firstLook: number, lastLook: number }
 *   | { type: "assert", kind: "start" | "end", multiline: boolean }
 *   | { type: "assert", kind: "word" | "notword", word: CharSet }
 *   | { type: "look", id: number, ahead: boolean, negative: boolean, body: Node,
 *       firstGroup: number, lastGroup: number, firstLook: number, lastLook: number }} Node
 *   firstGroup..lastGroup and firstLook..lastLook: the capture groups and lookarounds inside the body
 *   (empty ranges when last < first). Lookaround ids count from 0 in pattern order, like groups.
 * @typedef {{ i: boolean, m: boolean, s: boolean, path: Array<[number, number]> }} Ctx
 *   i/m/s can change inside a modifier group such as (?i:...); path locates the current alternative.
 */

const ch = (/** @type {string} */ s) => s.charCodeAt(0);
const isDigit = (/** @type {number} */ c) => c >= 0x30 && c <= 0x39;
const isOctal = (/** @type {number} */ c) => c >= 0x30 && c <= 0x37;
const isHex = (/** @type {number} */ c) => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const isAsciiLetter = (/** @type {number} */ c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const SYNTAX_CHARS = new Set([..."^$\\.*+?()[]{}|/"].map(ch));
const CONTROL_ESCAPES = /** @type {Record<string, number>} */ ({ f: 12, n: 10, r: 13, t: 9, v: 11 });
const ID_START = /^[\p{ID_Start}$_]$/u;
const ID_CONTINUE = /^[\p{ID_Continue}$\u200c\u200d]$/u;

/**
 * Quick lexical pass: how many capturing groups the whole pattern has, and whether any is named.
 * Both are needed before parsing, because \1 and \k mean different things depending on them
 * (Annex B: \5 is an octal escape if there are fewer than 5 groups, \k is a plain "k" if no group is named).
 * @param {string} src
 */
function scanGroups(src) {
  let count = 0;
  let named = false;
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") i++;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(") {
      if (src[i + 1] !== "?") count++;
      else if (src[i + 2] === "<" && src[i + 3] !== "=" && src[i + 3] !== "!") {
        count++;
        named = true;
      }
    }
  }
  return { count, named };
}

/**
 * @param {string} source
 * @param {{ i: boolean, m: boolean, s: boolean, u: boolean, v?: boolean }} flags
 * @param {string} flagText the flags as written, for error messages
 */
export function parse(source, flags, flagText) {
  return new Parser(source, flags, flagText).run();
}

class Parser {
  /** @param {string} src @param {{ i: boolean, m: boolean, s: boolean, u: boolean, v?: boolean }} flags @param {string} flagText */
  constructor(src, flags, flagText) {
    this.src = src;
    this.flags = flags;
    this.flagText = flagText;
    this.u = flags.u || Boolean(flags.v); // v is unicode mode plus the class set syntax
    this.v = Boolean(flags.v);
    this.max = this.u ? MAX_CODE_POINT : MAX_BMP;
    this.pos = 0;
    const scan = scanGroups(src);
    this.totalGroups = scan.count;
    // With u, \k is always a named reference; without u, only if some group is named.
    this.namedRefs = flags.u || scan.named;
    this.groupCount = 0;
    this.lookCount = 0;
    /** @type {Array<{ name: string, index: number, path: Array<[number, number]> }>} */
    this.names = [];
    /** @type {string[]} names used by \k<name>, checked once all groups are known */
    this.references = [];
    /** @type {{ reason: string, code: "unsupported" | "too-large" } | null} first valid pattern feature we refuse */
    this.refused = null;
    this.depth = 0;
    this.disjunctions = 0;
  }

  run() {
    const ast = this.disjunction({ i: this.flags.i, m: this.flags.m, s: this.flags.s, path: [] });
    if (this.pos < this.src.length) this.fail("Unmatched ')'"); // the only way a top-level disjunction stops early
    for (const ref of this.references) {
      if (!this.names.some((n) => n.name === ref)) this.fail("Invalid named capture referenced");
    }
    if (this.refused) throw new RegexError(this.src, this.flagText, this.refused.reason, this.refused.code);
    return { ast, groupCount: this.groupCount, lookCount: this.lookCount, names: this.names.map(({ name, index }) => ({ name, index })) };
  }

  /** @param {string} reason @returns {never} */
  fail(reason) {
    throw new RegexError(this.src, this.flagText, reason, "syntax");
  }

  /** @param {string} feature */
  reject(feature) {
    this.refused ??= { reason: `${feature} cannot be matched in linear time, so Syneto does not support them`, code: "unsupported" };
  }

  /** Code point (u) or code unit at pos, or -1 at the end. */
  peek(offset = 0) {
    const p = this.pos + offset;
    if (p >= this.src.length) return -1;
    return this.u ? /** @type {number} */ (this.src.codePointAt(p)) : this.src.charCodeAt(p);
  }

  /** Consume one character and return it. */
  next() {
    const c = this.peek();
    this.pos += c > 0xffff ? 2 : 1;
    return c;
  }

  /** @param {string} s */
  eat(s) {
    if (!this.src.startsWith(s, this.pos)) return false;
    this.pos += s.length;
    return true;
  }

  /** @param {CharSet} set @param {Ctx} ctx @returns {Node} */
  setNode(set, ctx) {
    return { type: "set", set: ctx.i ? caseClose(set, this.u) : set };
  }

  /** @param {Ctx} ctx @returns {Node} */
  disjunction(ctx) {
    const id = this.disjunctions++;
    const alts = [this.alternative({ ...ctx, path: [...ctx.path, [id, 0]] })];
    while (this.eat("|")) alts.push(this.alternative({ ...ctx, path: [...ctx.path, [id, alts.length]] }));
    return alts.length === 1 ? alts[0] : { type: "alt", alts };
  }

  /** @param {Ctx} ctx @returns {Node} */
  alternative(ctx) {
    /** @type {Node[]} */
    const items = [];
    while (this.pos < this.src.length && this.peek() !== ch("|") && this.peek() !== ch(")")) items.push(this.term(ctx));
    return items.length === 1 ? items[0] : { type: "seq", items };
  }

  /** @param {Ctx} ctx @returns {Node} */
  term(ctx) {
    if (this.eat("^")) return this.noQuantifier({ type: "assert", kind: "start", multiline: ctx.m });
    if (this.eat("$")) return this.noQuantifier({ type: "assert", kind: "end", multiline: ctx.m });
    if (this.eat("\\b")) return this.noQuantifier({ type: "assert", kind: "word", word: wordChars(this.u, ctx.i) });
    if (this.eat("\\B")) return this.noQuantifier({ type: "assert", kind: "notword", word: wordChars(this.u, ctx.i) });
    const groupsBefore = this.groupCount;
    const looksBefore = this.lookCount;
    const look = ["(?=", "(?!", "(?<=", "(?<!"].find((s) => this.src.startsWith(s, this.pos));
    if (look) {
      this.pos += look.length;
      this.enter();
      const id = this.lookCount++;
      const body = this.disjunction(ctx);
      if (!this.eat(")")) this.fail("Unterminated group");
      this.depth--;
      /** @type {Node} */
      const node = {
        type: "look", id, ahead: look.length === 3, negative: look.endsWith("!"), body,
        firstGroup: groupsBefore + 1, lastGroup: this.groupCount, firstLook: id + 1, lastLook: this.lookCount - 1,
      };
      // Annex B lets a lookahead (not a lookbehind) take a quantifier when u is off.
      if (this.u || look.length === 4) return this.noQuantifier(node);
      return this.quantifier(node, groupsBefore + 1, this.groupCount, looksBefore, this.lookCount - 1);
    }
    const atom = this.atom(ctx);
    return this.quantifier(atom, groupsBefore + 1, this.groupCount, looksBefore, this.lookCount - 1);
  }

  /** An assertion: a quantifier right after it is an error. @param {Node} node */
  noQuantifier(node) {
    const c = this.peek();
    if (c === ch("*") || c === ch("+") || c === ch("?")) this.fail("Nothing to repeat");
    if (c === ch("{") && (this.u || this.braces())) this.fail("Nothing to repeat");
    return node;
  }

  /** Parses {n}, {n,} or {n,m} at pos without consuming it. */
  braces() {
    const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(this.src.slice(this.pos, this.pos + 40));
    if (!m) {
      // Digits longer than our window still form a valid quantifier; check the long way.
      const long = /^\{(\d+)(?:(,)(\d*))?\}/.exec(this.src.slice(this.pos));
      if (!long) return null;
      return this.bounds(long);
    }
    return this.bounds(m);
  }

  /** @param {RegExpExecArray} m */
  bounds(m) {
    const min = Number(m[1]);
    const max = m[2] ? (m[3] ? Number(m[3]) : Infinity) : min;
    return { min, max, length: m[0].length };
  }

  /**
   * @param {Node} atom
   * @param {number} firstGroup @param {number} lastGroup groups inside the atom
   * @param {number} firstLook @param {number} lastLook lookarounds inside the atom
   * @returns {Node}
   */
  quantifier(atom, firstGroup, lastGroup, firstLook, lastLook) {
    const c = this.peek();
    let min;
    let max;
    if (c === ch("*")) [min, max] = [0, Infinity];
    else if (c === ch("+")) [min, max] = [1, Infinity];
    else if (c === ch("?")) [min, max] = [0, 1];
    else if (c === ch("{")) {
      const b = this.braces();
      if (!b) {
        if (this.u) this.fail("Incomplete quantifier");
        return atom; // Annex B: a "{" that does not start a quantifier is a literal, parsed as the next term
      }
      [min, max] = [b.min, b.max];
      this.pos += b.length - 1;
    } else return atom;
    this.pos++;
    const greedy = !this.eat("?");
    if (min > max) this.fail("numbers out of order in {} quantifier");
    if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) {
      this.refused ??= { reason: `repetition counts above ${MAX_REPEAT} are over Syneto's size limit`, code: "too-large" };
    }
    return { type: "repeat", min, max, greedy, body: atom, firstGroup, lastGroup, firstLook, lastLook };
  }

  enter() {
    if (++this.depth > MAX_DEPTH) {
      throw new RegexError(this.src, this.flagText, `groups nested deeper than ${MAX_DEPTH}`, "too-large");
    }
  }

  /** @param {Ctx} ctx @returns {Node} */
  atom(ctx) {
    const c = this.peek();
    if (c === ch(".")) {
      this.pos++;
      return { type: "set", set: ctx.s ? new CharSet([0, this.max]) : LINE_TERMINATORS.negate(this.max) };
    }
    if (c === ch("(")) return this.group(ctx);
    if (c === ch("[")) {
      return this.v ? this.classSetNode(this.nestedClass(ctx), ctx) : this.setNode(this.characterClass(ctx), { ...ctx, i: false });
    }
    if (c === ch("\\")) return this.atomEscape(ctx);
    if (c === ch("*") || c === ch("+") || c === ch("?")) this.fail("Nothing to repeat");
    if (c === ch("{") && (this.u || this.braces())) this.fail(this.u ? "Lone quantifier brackets" : "Nothing to repeat");
    if ((c === ch("}") || c === ch("]")) && this.u) this.fail("Lone quantifier brackets");
    return this.setNode(CharSet.of(this.next()), ctx);
  }

  /** @param {Ctx} ctx @returns {Node} */
  group(ctx) {
    this.pos++; // (
    this.enter();
    /** @type {number | null} */
    let index = null;
    let inner = ctx;
    if (this.eat("?")) {
      if (this.eat(":")) {
        // non-capturing
      } else if (this.peek() === ch("<")) {
        this.pos++;
        const name = this.groupName();
        index = ++this.groupCount;
        for (const other of this.names) {
          if (other.name === name && mightBothParticipate(other.path, ctx.path)) this.fail("Duplicate capture group name");
        }
        this.names.push({ name, index, path: ctx.path });
      } else inner = this.modifiers(ctx);
    } else index = ++this.groupCount;
    const body = this.disjunction(inner);
    if (!this.eat(")")) this.fail("Unterminated group");
    this.depth--;
    return { type: "group", index, body };
  }

  /** (?ims-ims:...) flag modifiers (ES2025). @param {Ctx} ctx @returns {Ctx} */
  modifiers(ctx) {
    const read = () => {
      let s = "";
      while ("ims".includes(String.fromCharCode(this.peek())) && this.peek() >= 0) s += String.fromCharCode(this.next());
      return s;
    };
    const add = read();
    const hasDash = this.eat("-");
    const remove = hasDash ? read() : "";
    if (!this.eat(":")) this.fail("Invalid group");
    const all = add + remove;
    if (new Set(all).size !== all.length) this.fail("Repeated flag in flag group");
    if (hasDash && all.length === 0) this.fail("Invalid flag group");
    const pick = (/** @type {string} */ f, /** @type {boolean} */ current) =>
      add.includes(f) ? true : remove.includes(f) ? false : current;
    return { ...ctx, i: pick("i", ctx.i), m: pick("m", ctx.m), s: pick("s", ctx.s) };
  }

  /** Reads `name>` after "(?<" or "\k<". Names are read by code point even without u. */
  groupName() {
    let name = "";
    for (;;) {
      if (this.pos >= this.src.length) this.fail("Invalid capture group name");
      let c = /** @type {number} */ (this.src.codePointAt(this.pos));
      if (c === ch(">")) break;
      if (c === ch("\\")) {
        this.pos++;
        if (this.peek() !== ch("u")) this.fail("Invalid capture group name");
        c = this.unicodeEscape(true);
        if (c < 0) this.fail("Invalid Unicode escape");
      } else this.pos += c > 0xffff ? 2 : 1;
      const s = String.fromCodePoint(c);
      if (!(name === "" ? ID_START : ID_CONTINUE).test(s)) this.fail("Invalid capture group name");
      name += s;
    }
    this.pos++; // >
    if (name === "") this.fail("Invalid capture group name");
    return name;
  }

  /**
   * At "u" after a backslash. Returns the code point, or -1 if this is not a valid escape
   * (the caller decides whether that is an error). Surrogate pairs written as two escapes join only
   * in unicode mode, which also allows \u{...}.
   * @param {boolean} unicodeMode
   */
  unicodeEscape(unicodeMode) {
    const s = this.src;
    const p = this.pos;
    if (unicodeMode && s[p + 1] === "{") {
      const m = /^\{([0-9a-fA-F]+)\}/.exec(s.slice(p + 1, p + 1 + 16)) ?? /^\{([0-9a-fA-F]+)\}/.exec(s.slice(p + 1));
      if (!m) return -1;
      const digits = m[1].replace(/^0+(?=.)/, "");
      if (digits.length > 6 || parseInt(digits, 16) > MAX_CODE_POINT) return -1;
      this.pos = p + 1 + m[0].length;
      return parseInt(digits, 16);
    }
    const hex4 = (/** @type {number} */ at) => {
      const h = s.slice(at, at + 4);
      return h.length === 4 && [...h].every((x) => isHex(ch(x))) ? parseInt(h, 16) : -1;
    };
    const v = hex4(p + 1);
    if (v < 0) return -1;
    this.pos = p + 5;
    if (unicodeMode && v >= 0xd800 && v <= 0xdbff && s.startsWith("\\u", this.pos)) {
      const t = hex4(this.pos + 2);
      if (t >= 0xdc00 && t <= 0xdfff) {
        this.pos += 6;
        return 0x10000 + ((v - 0xd800) << 10) + (t - 0xdc00);
      }
    }
    return v;
  }

  /** Annex B legacy octal escape (\0 to \377), at its first digit. */
  legacyOctal() {
    const first = this.next() - 0x30;
    let v = first;
    const maxDigits = first <= 3 ? 3 : 2;
    for (let n = 1; n < maxDigits && isOctal(this.peek()); n++) v = v * 8 + (this.next() - 0x30);
    return v;
  }

  /**
   * Escapes that are the same inside and outside a class: \f \n \r \t \v \xHH \uHHHH and identity
   * escapes. Called with pos just after the backslash.
   */
  characterEscape() {
    const c = this.peek();
    const k = String.fromCharCode(c);
    if (c < 0x80 && k in CONTROL_ESCAPES) {
      this.pos++;
      return CONTROL_ESCAPES[k];
    }
    if (c === ch("x")) {
      if (isHex(this.peek(1)) && isHex(this.peek(2))) {
        this.pos += 3;
        return parseInt(this.src.slice(this.pos - 2, this.pos), 16);
      }
      if (this.u) this.fail("Invalid escape");
      this.pos++;
      return c;
    }
    if (c === ch("u")) {
      const v = this.unicodeEscape(this.u);
      if (v >= 0) return v;
      if (this.u) this.fail("Invalid Unicode escape");
      this.pos++;
      return c;
    }
    if (this.u && !SYNTAX_CHARS.has(c)) this.fail("Invalid escape");
    return this.next();
  }

  /** \d \D \s \S \w \W, or null if the next character is not one of them. @param {Ctx} ctx */
  classEscape(ctx) {
    const k = String.fromCharCode(this.peek());
    /** @type {CharSet | null} */
    let set = null;
    if (k === "d" || k === "D") set = DIGITS;
    else if (k === "s" || k === "S") set = SPACES;
    else if (k === "w" || k === "W") set = wordChars(this.u, ctx.i);
    else return null;
    this.pos++;
    const negated = k === k.toUpperCase();
    // With v and i, the complement is taken among case-folded characters (CharacterComplement).
    if (this.v && ctx.i) return negated ? complementFolded(foldSet(set)) : foldSet(set);
    return negated ? set.negate(this.max) : set;
  }

  /** \p{...} or \P{...} in unicode mode, with pos at the p. @param {Ctx} [ctx] */
  property(ctx) {
    const negated = this.next() === ch("P");
    const m = /^\{([A-Za-z0-9_=]+)\}/.exec(this.src.slice(this.pos, this.pos + 80));
    if (!m) this.fail("Invalid property name");
    this.pos += m[0].length;
    if (this.v && STRING_PROPERTIES.has(m[1])) this.fail("Invalid property name"); // \P of a string property
    const set = propertySet(m[1]);
    if (!set) this.fail("Invalid property name");
    if (this.v && ctx?.i) return negated ? complementFolded(foldSet(set)) : foldSet(set);
    return negated ? set.negate(MAX_CODE_POINT) : set;
  }

  // ---- v flag (ES2024 unicodeSets): nested classes, && and --, \q{strings} ----

  /**
   * If pos is at \p{Name} for a property of strings (v flag only), parse it and return its set of
   * code points and sequences; otherwise return null and consume nothing. Pos is at the backslash.
   * @param {Ctx} ctx @returns {ClassSet | null}
   */
  stringProperty(ctx) {
    if (!this.v) return null;
    const m = /^\\p\{([A-Za-z_]+)\}/.exec(this.src.slice(this.pos, this.pos + 40));
    if (!m || !STRING_PROPERTIES.has(m[1])) return null;
    this.pos += m[0].length;
    const data = STRING_PROPERTY_DATA[m[1]];
    const ranges = CharSet.fromRanges(/** @type {Array<[number, number]>} */ (data.ranges));
    const fold = (/** @type {string} */ x) => (ctx.i ? [...x].map((c) => String.fromCodePoint(simpleFold(/** @type {number} */ (c.codePointAt(0))))).join("") : x);
    return { chars: ctx.i ? foldSet(ranges) : ranges, strings: new Set(data.strings.map(fold)), mayContainStrings: true };
  }

  /** A nested class with pos at "[": [...] or [^...]. @param {Ctx} ctx @returns {ClassSet} */
  nestedClass(ctx) {
    this.pos++;
    this.enter();
    const negated = this.eat("^");
    const cs = this.classSetExpression(ctx);
    this.depth--;
    if (!negated) return cs;
    if (cs.mayContainStrings) this.fail("Negated character class may contain strings");
    const chars = ctx.i ? complementFolded(cs.chars) : cs.chars.negate(MAX_CODE_POINT);
    return { chars, strings: new Set(), mayContainStrings: false };
  }

  /** The contents of a v-mode class up to and including its "]". @param {Ctx} ctx @returns {ClassSet} */
  classSetExpression(ctx) {
    if (this.eat("]")) return { chars: new CharSet([]), strings: new Set(), mayContainStrings: false };
    const first = this.classSetUnionItem(ctx);
    let acc = first.cs;
    const op = this.src.startsWith("&&", this.pos) ? "&&" : this.src.startsWith("--", this.pos) ? "--" : null;
    if (op) {
      // Intersection and subtraction take single operands (a range must be wrapped in [...]),
      // and one class cannot mix them with each other or with union.
      if (first.isRange) this.fail("Invalid set operation in character class");
      while (this.eat(op)) {
        if (op === "&&" && this.peek() === ch("&")) this.fail("Invalid character in character class");
        const b = this.classSetOperand(ctx).cs;
        acc = op === "&&"
          ? { chars: acc.chars.intersect(b.chars), strings: new Set([...acc.strings].filter((x) => b.strings.has(x))),
              mayContainStrings: acc.mayContainStrings && b.mayContainStrings }
          : { chars: acc.chars.subtract(b.chars), strings: new Set([...acc.strings].filter((x) => !b.strings.has(x))),
              mayContainStrings: acc.mayContainStrings };
      }
      if (!this.eat("]")) this.fail(this.pos >= this.src.length ? "Unterminated character class" : "Invalid set operation in character class");
      return acc;
    }
    while (!this.eat("]")) {
      if (this.src.startsWith("&&", this.pos) || this.src.startsWith("--", this.pos)) this.fail("Invalid set operation in character class");
      const b = this.classSetUnionItem(ctx).cs;
      acc = { chars: acc.chars.union(b.chars), strings: new Set([...acc.strings, ...b.strings]),
        mayContainStrings: acc.mayContainStrings || b.mayContainStrings };
    }
    return acc;
  }

  /** An operand, or a range a-z. @param {Ctx} ctx */
  classSetUnionItem(ctx) {
    const op = this.classSetOperand(ctx);
    if (op.single !== undefined && this.peek() === ch("-") && !this.src.startsWith("--", this.pos)) {
      this.pos++;
      const hi = this.classSetCharacter();
      if (op.single > hi) this.fail("Range out of order in character class");
      const range = CharSet.fromRanges([[op.single, hi]]);
      return { cs: { chars: ctx.i ? foldSet(range) : range, strings: new Set(), mayContainStrings: false }, isRange: true };
    }
    return { cs: op.cs, isRange: false };
  }

  /**
   * A nested class, \q{...}, a class escape or one character. `single` is the raw character, so the
   * caller can tell whether a range may follow.
   * @param {Ctx} ctx @returns {{ cs: ClassSet, single?: number }}
   */
  classSetOperand(ctx) {
    if (this.pos >= this.src.length) this.fail("Unterminated character class");
    if (this.peek() === ch("[")) return { cs: this.nestedClass(ctx) };
    const plain = (/** @type {CharSet} */ chars) => ({ chars, strings: new Set(), mayContainStrings: false });
    if (this.src.startsWith("\\q{", this.pos)) {
      this.pos += 3;
      /** @type {string[]} */
      const strings = [];
      let current = "";
      for (;;) {
        if (this.eat("}")) break;
        if (this.eat("|")) {
          strings.push(current);
          current = "";
          continue;
        }
        const c = this.classSetCharacter();
        current += String.fromCodePoint(ctx.i ? simpleFold(c) : c);
      }
      strings.push(current);
      /** @type {Array<[number, number]>} */
      const singles = [];
      const multi = new Set();
      for (const x of strings) {
        const cps = [...x];
        if (cps.length === 1) singles.push([/** @type {number} */ (x.codePointAt(0)), /** @type {number} */ (x.codePointAt(0))]);
        else multi.add(x);
      }
      return { cs: { chars: CharSet.fromRanges(singles), strings: multi, mayContainStrings: multi.size > 0 } };
    }
    if (this.peek() === ch("\\")) {
      const k = this.src[this.pos + 1];
      if (k && "dDsSwW".includes(k)) {
        this.pos++;
        return { cs: plain(/** @type {CharSet} */ (this.classEscape(ctx))) };
      }
      if (k === "p" || k === "P") {
        const strings = this.stringProperty(ctx);
        if (strings) return { cs: strings };
        this.pos++;
        return { cs: plain(this.property(ctx)) };
      }
    }
    const c = this.classSetCharacter();
    return { cs: plain(ctx.i ? foldSet(CharSet.of(c)) : CharSet.of(c)), single: c };
  }

  /** One ClassSetCharacter: a literal (not a syntax character or reserved pair) or an escape. */
  classSetCharacter() {
    if (this.pos >= this.src.length) this.fail("Unterminated character class");
    if (DOUBLE_PUNCTUATORS.includes(this.src.slice(this.pos, this.pos + 2))) this.fail("Invalid set operation in character class");
    const c = this.peek();
    if (c === ch("\\")) {
      this.pos++;
      const e = this.peek();
      if (e < 0) this.fail("\\ at end of pattern");
      if (e === ch("b")) {
        this.pos++;
        return 8;
      }
      if (CLASS_SET_RESERVED.includes(String.fromCharCode(e))) {
        this.pos++;
        return e;
      }
      if (isDigit(e)) {
        if (e === ch("0") && !isDigit(this.peek(1))) {
          this.pos++;
          return 0;
        }
        this.fail("Invalid class escape");
      }
      if (e === ch("c")) {
        const x = this.peek(1);
        if (!isAsciiLetter(x)) this.fail("Invalid class escape");
        this.pos += 2;
        return x % 32;
      }
      return this.characterEscape();
    }
    if (CLASS_SET_SYNTAX.includes(String.fromCharCode(c))) this.fail("Invalid character in character class");
    return this.next();
  }

  /**
   * A v-mode class as a syntax tree node: a plain set, or, when it holds strings, an alternation that
   * tries the longest strings first, then single characters, then the empty string, as the spec does.
   * @param {ClassSet} cs @param {Ctx} ctx @returns {Node}
   */
  classSetNode(cs, ctx) {
    const charsNode = /** @type {Node} */ ({ type: "set", set: ctx.i ? caseClose(cs.chars, true) : cs.chars });
    if (cs.strings.size === 0) return charsNode;
    const strings = [...cs.strings].sort((a, b) => [...b].length - [...a].length);
    /** @type {Node[]} */
    const alts = [];
    for (const x of strings) {
      if (x === "") continue;
      alts.push({ type: "seq", items: [...x].map((cp) => this.setNode(CharSet.of(/** @type {number} */ (cp.codePointAt(0))), ctx)) });
    }
    if (!cs.chars.isEmpty()) alts.push(charsNode);
    if (cs.strings.has("")) alts.push({ type: "empty" });
    return alts.length === 1 ? alts[0] : { type: "alt", alts };
  }

  /** After a backslash outside a class. @param {Ctx} ctx @returns {Node} */
  atomEscape(ctx) {
    this.pos++;
    const c = this.peek();
    if (c < 0) this.fail("\\ at end of pattern");
    if (c >= ch("1") && c <= ch("9")) {
      const digits = /^\d+/.exec(this.src.slice(this.pos))?.[0] ?? "";
      if (Number(digits) <= this.totalGroups) {
        this.pos += digits.length;
        this.reject("Backreferences");
        return { type: "empty" };
      }
      if (this.u) this.fail("Invalid escape");
      // Annex B: not a backreference after all, so an octal escape, or \8 \9 meaning "8" "9".
      return this.setNode(CharSet.of(c >= ch("8") ? this.next() : this.legacyOctal()), ctx);
    }
    if (c === ch("0")) {
      if (isDigit(this.peek(1))) {
        if (this.u) this.fail("Invalid decimal escape");
        return this.setNode(CharSet.of(this.legacyOctal()), ctx);
      }
      this.pos++;
      return this.setNode(CharSet.of(0), ctx);
    }
    if (c === ch("k") && this.namedRefs) {
      this.pos++;
      if (!this.eat("<")) this.fail("Invalid named reference");
      this.references.push(this.groupName());
      this.reject("Backreferences");
      return { type: "empty" };
    }
    const cls = this.classEscape(ctx);
    if (cls) return this.setNode(cls, ctx);
    if ((c === ch("p") || c === ch("P")) && this.u) {
      this.pos--;
      const strings = this.stringProperty(ctx);
      if (strings) return this.classSetNode(strings, ctx);
      this.pos++;
      return this.setNode(this.property(ctx), ctx);
    }
    if (c === ch("c")) {
      const letter = this.peek(1);
      if (isAsciiLetter(letter)) {
        this.pos += 2;
        return this.setNode(CharSet.of(letter % 32), ctx);
      }
      if (this.u) this.fail("Invalid unicode escape");
      // Annex B: "\c" not followed by a letter is a literal backslash; the "c" is read next.
      return this.setNode(CharSet.of(ch("\\")), ctx);
    }
    return this.setNode(CharSet.of(this.characterEscape()), ctx);
  }

  /** [...] with pos at the "[". Returns the set before case folding. @param {Ctx} ctx */
  characterClass(ctx) {
    this.pos++;
    const negated = this.eat("^");
    /** @type {CharSet[]} */
    const parts = [];
    /** @type {Array<[number, number]>} */
    const ranges = [];
    for (;;) {
      if (this.pos >= this.src.length) this.fail("Unterminated character class");
      if (this.eat("]")) break;
      const a = this.classAtom(ctx);
      if (this.peek() === ch("-") && this.pos + 1 < this.src.length && this.src[this.pos + 1] !== "]") {
        this.pos++;
        const b = this.classAtom(ctx);
        if (typeof a === "number" && typeof b === "number") {
          if (a > b) this.fail("Range out of order in character class");
          ranges.push([a, b]);
        } else {
          if (this.u) this.fail("Invalid character class");
          // Annex B: [\d-z] is \d, "-" and "z".
          for (const x of [a, ch("-"), b]) typeof x === "number" ? ranges.push([x, x]) : parts.push(x);
        }
      } else if (typeof a === "number") ranges.push([a, a]);
      else parts.push(a);
    }
    let set = parts.reduce((acc, p) => acc.union(p), CharSet.fromRanges(ranges));
    if (ctx.i) set = caseClose(set, this.u);
    return negated ? set.negate(this.max) : set;
  }

  /** One class member: a code point, or a set for \d-style escapes. @param {Ctx} ctx @returns {number | CharSet} */
  classAtom(ctx) {
    if (this.pos >= this.src.length) this.fail("Unterminated character class");
    if (this.peek() !== ch("\\")) return this.next();
    this.pos++;
    const c = this.peek();
    if (c < 0) this.fail("\\ at end of pattern");
    if (c === ch("b")) {
      this.pos++;
      return 8; // backspace inside a class
    }
    if (c === ch("-") && this.u) {
      this.pos++;
      return c;
    }
    const cls = this.classEscape(ctx);
    if (cls) return cls;
    if ((c === ch("p") || c === ch("P")) && this.u) return this.property();
    if (c === ch("c")) {
      const x = this.peek(1);
      if (isAsciiLetter(x) || (!this.u && (isDigit(x) || x === ch("_")))) {
        this.pos += 2;
        return x % 32;
      }
      if (this.u) this.fail("Invalid class escape");
      return ch("\\"); // the "c" is read as the next class atom
    }
    if (isDigit(c)) {
      if (this.u) {
        if (c === ch("0") && !isDigit(this.peek(1))) {
          this.pos++;
          return 0;
        }
        this.fail("Invalid class escape");
      }
      return c >= ch("8") ? this.next() : this.legacyOctal();
    }
    if (c === ch("k") && this.namedRefs) this.fail("Invalid escape");
    return this.characterEscape();
  }
}

/**
 * Two groups with the same name are allowed only if no match can use both, which is the case
 * exactly when they sit in different alternatives of some disjunction (ES2025 duplicate named groups).
 * @param {Array<[number, number]>} a @param {Array<[number, number]>} b
 */
function mightBothParticipate(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i][0] !== b[i][0]) return true;
    if (a[i][1] !== b[i][1]) return false;
  }
  return true;
}
