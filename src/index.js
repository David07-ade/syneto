// @ts-check
// Public API: SynetoRegExp, a drop-in replacement for RegExp whose matching time is linear in the
// length of the text. Results (match, groups, index, lastIndex, indices) follow the built-in RegExp.
import { parse } from "./parse.js";
import { compile } from "./compile.js";
import { run } from "./vm.js";
import { RegexError } from "./errors.js";

export { RegexError };
export { MAX_REPEAT, MAX_DEPTH } from "./parse.js";
export { MAX_PROGRAM, MAX_STATES } from "./compile.js";

const FLAG_ORDER = "dgimsuvy";
const isLead = (/** @type {number} */ c) => c >= 0xd800 && c <= 0xdbff;
const isTrail = (/** @type {number} */ c) => c >= 0xdc00 && c <= 0xdfff;

/** ToLength from the spec: lastIndex can be any value, so clamp it to an integer in [0, 2^53 - 1]. */
function toLength(/** @type {unknown} */ v) {
  const n = Math.trunc(Number(v));
  if (!(n > 0)) return 0;
  return Math.min(n, Number.MAX_SAFE_INTEGER);
}

export class SynetoRegExp {
  /**
   * @param {string | RegExp | SynetoRegExp} [pattern]
   * @param {string} [flags]
   */
  constructor(pattern, flags) {
    let source;
    if (pattern instanceof SynetoRegExp || pattern instanceof RegExp) {
      source = pattern.source === "(?:)" ? "" : rawSource(pattern);
      if (flags === undefined) flags = pattern.flags;
    } else source = pattern === undefined ? "" : `${pattern}`; // a template literal applies ToString: Symbols throw TypeError
    flags = flags === undefined ? "" : `${flags}`;

    for (const f of flags) {
      if (!FLAG_ORDER.includes(f) || flags.indexOf(f) !== flags.lastIndexOf(f)) {
        throw new RegexError(source, flags, "Invalid flags", "syntax");
      }
    }
    if (flags.includes("v") && flags.includes("u")) throw new RegexError(source, flags, "Invalid flags", "syntax");
    /** The pattern as written (internal: read by rawSource below). */ this._source = source;
    /** @private */ this._flags = [...FLAG_ORDER].filter((f) => flags.includes(f)).join("");
    const has = (/** @type {string} */ f) => this._flags.includes(f);
    const parsed = parse(source, { i: has("i"), m: has("m"), s: has("s"), u: has("u"), v: has("v") }, flags);
    /** @private */ this._compiled = compile(parsed.ast, parsed.groupCount, parsed.lookCount, source, flags);
    /** @private Lookaround tables for the last text seen: reused by split, matchAll and global loops. */
    this._tableCache = { input: /** @type {string | null} */ (null), tables: /** @type {Uint8Array[]} */ ([]) };
    /** @private */ this._groupCount = parsed.groupCount;
    /** @private */ this._names = parsed.names;
    /** Writable, like RegExp's. Used by exec when the g or y flag is set. */
    this.lastIndex = 0;
    /** Instruction visits by every exec so far: the engine's unit of work, used by the linear-time tests. */
    this.stats = { steps: 0 };
  }

  static get [Symbol.species]() {
    return SynetoRegExp;
  }

  get source() {
    return escapeSource(this._source);
  }
  get flags() { return this._flags; }
  get hasIndices() { return this._flags.includes("d"); }
  get global() { return this._flags.includes("g"); }
  get ignoreCase() { return this._flags.includes("i"); }
  get multiline() { return this._flags.includes("m"); }
  get dotAll() { return this._flags.includes("s"); }
  get unicode() { return this._flags.includes("u"); }
  get unicodeSets() { return this._flags.includes("v"); }
  /** @private With u or v, the text is read as code points. */
  get _codePoints() { return this.unicode || this.unicodeSets; }
  get sticky() { return this._flags.includes("y"); }

  /** Size of the compiled program. Matching costs at most a few visits per instruction per character. */
  get programSize() {
    return this._programs().reduce((n, p) => n + p.prog.length, 0);
  }

  /** Distinct VM states over all programs: the bound on work per character (see vm.js). At least programSize. */
  get stateCount() {
    return this._programs().reduce((n, p) => n + p.offset[p.prog.length], 0);
  }

  /** @private The main program and every lookaround program. */
  _programs() {
    const { main, looks } = this._compiled;
    return [main, ...looks.flatMap((l) => (l.capture ? [l.exist, l.capture] : [l.exist]))];
  }

  /**
   * @private For each lookaround, whether it holds at each position of the text: one scan per
   * lookaround over the whole text, innermost first (a body may use the tables of lookarounds inside it).
   * @param {string} input
   */
  _tables(input) {
    const { looks, slots } = this._compiled;
    if (looks.length === 0) return [];
    const cache = this._tableCache;
    if (cache.input === input) return cache.tables;
    /** @type {Uint8Array[]} */
    const tables = [];
    for (let id = looks.length - 1; id >= 0; id--) {
      const look = looks[id];
      const table = new Uint8Array(input.length + 1);
      run(look.exist, input, look.ahead ? input.length : 0, {
        slotCount: slots, unicode: this._codePoints, backward: look.ahead, tables, scan: table, stats: this.stats,
      });
      tables[id] = table;
    }
    cache.input = input;
    cache.tables = tables;
    return tables;
  }

  /**
   * @private Fill in the groups inside positive lookarounds on the winning path. Each such lookaround
   * recorded where it held; running its body there (backwards for a lookbehind) gives the groups,
   * exactly as the spec's own lookaround matching would. Outer lookarounds come first, so the
   * positions they record for lookarounds nested inside them are in place when those are reached.
   * @param {Int32Array} slots @param {string} input @param {Uint8Array[]} tables
   */
  _fillLookarounds(slots, input, tables) {
    const { looks, slots: slotCount, lookBase } = this._compiled;
    for (const look of looks) {
      if (!look.capture || slots[look.slot] < 0) continue;
      const inner = run(look.capture, input, slots[look.slot], {
        slotCount, unicode: this._codePoints, sticky: true, backward: !look.ahead, tables, stats: this.stats,
      });
      if (!inner) continue; // cannot happen: the table said the body matches here
      for (let s = 2 * look.firstGroup; s <= 2 * look.lastGroup + 1; s++) slots[s] = inner[s];
      for (let id = look.firstLook; id <= look.lastLook; id++) slots[lookBase + id] = inner[lookBase + id];
    }
  }

  toString() {
    return `/${this.source}/${this.flags}`;
  }

  /**
   * Same contract as RegExp.prototype.exec (RegExpBuiltinExec in the spec).
   * @param {unknown} string
   * @returns {RegExpExecArray | null}
   */
  exec(string) {
    const input = `${string}`; // ToString, as RegExp does: a Symbol throws TypeError
    const globalOrSticky = this.global || this.sticky;
    let lastIndex = toLength(this.lastIndex);
    if (!globalOrSticky) lastIndex = 0;
    if (lastIndex > input.length) {
      if (globalOrSticky) this.lastIndex = 0;
      return null;
    }
    // With u the text is a list of code points, and a lastIndex that falls inside a surrogate pair
    // refers to the code point that pair forms, so the search starts at the pair's first half.
    if (this._codePoints && lastIndex > 0 && isTrail(input.charCodeAt(lastIndex)) && isLead(input.charCodeAt(lastIndex - 1))) {
      lastIndex--;
    }
    const tables = this._tables(input);
    const found = run(this._compiled.main, input, lastIndex, {
      slotCount: this._compiled.slots, unicode: this._codePoints, sticky: this.sticky, tables, stats: this.stats,
    });
    const slots = found && Int32Array.from(found);
    if (slots) this._fillLookarounds(slots, input, tables);
    if (!slots) {
      if (globalOrSticky) this.lastIndex = 0;
      return null;
    }
    if (globalOrSticky) this.lastIndex = slots[1];
    return this._result(input, slots);
  }

  /** @param {string} input @param {Int32Array} slots */
  _result(input, slots) {
    const span = (/** @type {number} */ k) => (slots[2 * k] >= 0 && slots[2 * k + 1] >= 0 ? [slots[2 * k], slots[2 * k + 1]] : undefined);
    /** @type {any} */
    const result = [];
    for (let k = 0; k <= this._groupCount; k++) {
      const s = span(k);
      result.push(s ? input.slice(s[0], s[1]) : undefined);
    }
    result.index = slots[0];
    result.input = input;
    result.groups = this._groupsOf((k) => result[k]);
    if (this.hasIndices) {
      /** @type {any} */
      const indices = [];
      for (let k = 0; k <= this._groupCount; k++) indices.push(span(k));
      indices.groups = this._groupsOf((k) => indices[k]);
      result.indices = indices;
    }
    return /** @type {RegExpExecArray} */ (result);
  }

  /**
   * The groups object: null prototype, names in order of first appearance. With duplicate names
   * (allowed in different alternatives), the value comes from whichever group took part.
   * @param {(k: number) => unknown} value
   */
  _groupsOf(value) {
    if (this._names.length === 0) return undefined;
    const groups = Object.create(null);
    for (const { name, index } of this._names) {
      if (!(name in groups) || groups[name] === undefined) groups[name] = value(index);
    }
    return groups;
  }

  /** @param {unknown} string */
  test(string) {
    return this.exec(string) !== null;
  }

  // The String methods (replace, split, match, matchAll, search) use the built-in, generic algorithms
  // from RegExp.prototype. Those only call this object's exec, flags and lastIndex; no built-in
  // regex matching runs. That gives exact RegExp behaviour for "$1"-style replacements, split limits
  // and empty matches without writing them twice.
  /** @param {string} s */
  [Symbol.match](s) {
    return RegExp.prototype[Symbol.match].call(this, s);
  }
  /** @param {string} s */
  [Symbol.matchAll](s) {
    return RegExp.prototype[Symbol.matchAll].call(this, s);
  }
  /** @param {string} s @param {string | ((substring: string, ...args: any[]) => string)} r */
  [Symbol.replace](s, r) {
    return RegExp.prototype[Symbol.replace].call(this, s, /** @type {any} */ (r));
  }
  /** @param {string} s */
  [Symbol.search](s) {
    return RegExp.prototype[Symbol.search].call(this, s);
  }
  /** @param {string} s @param {number} [limit] */
  [Symbol.split](s, limit) {
    return RegExp.prototype[Symbol.split].call(this, s, limit);
  }
}

/** The pattern as the user wrote it, recovered from RegExp's escaped `source`. @param {RegExp | SynetoRegExp} re */
function rawSource(re) {
  return re instanceof SynetoRegExp ? re._source : re.source;
}

/**
 * EscapePattern from the spec, as the built-in RegExp does it: a source that can be pasted between
 * slashes. "/" and line terminators are escaped; the empty pattern becomes "(?:)".
 * @param {string} src
 */
function escapeSource(src) {
  if (src === "") return "(?:)";
  let out = "";
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      out += c + (src[i + 1] ?? "");
      i++;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    if (c === "/" && !inClass) out += "\\/";
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\u2028") out += "\\u2028";
    else if (c === "\u2029") out += "\\u2029";
    else out += c;
  }
  return out;
}
