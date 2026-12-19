// @ts-check
// Finds the regular expressions in JavaScript and TypeScript source: /literals/ and
// new RegExp("...") / RegExp('...') calls whose pattern is a plain string literal.
//
// A small lexer, not a full parser. It tracks strings, template literals (with nested ${...}),
// comments and regex literals, and decides whether a "/" starts a regex or divides by looking at the
// previous token, the same rule JavaScript tokenizers use. Known blind spots, accepted for a scanner:
// a regex right after ")" (as in `if (x) /re/.test(s)`) is read as division, and JSX text is code.

/**
 * @typedef {{ pattern: string, flags: string, line: number, column: number, kind: "literal" | "constructor", raw: string }} Found
 *   line and column are 1-based and point at the regex's first character.
 */

// After these keywords an expression starts, so "/" begins a regex.
const KEYWORDS_BEFORE_EXPRESSION = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await",
]);

/** @param {string} src @returns {Found[]} */
export function extractRegexes(src) {
  /** @type {Found[]} */
  const found = [];
  let i = 0;
  // The previous significant token, to tell regex from division:
  // "value" (identifier, number, string, ")" or "]") means "/" divides; anything else means regex.
  let prev = "start";
  /** Nesting of template literals: each entry counts open braces inside a ${...}. */
  const templates = [];
  const lineStarts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") lineStarts.push(k + 1);
  const position = (/** @type {number} */ at) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: at - lineStarts[lo] + 1 };
  };

  /** Skip a quoted string starting at i; returns its decoded value, or null if it holds a line break. */
  const readString = () => {
    const quote = src[i++];
    let raw = "";
    while (i < src.length && src[i] !== quote) {
      if (src[i] === "\\") {
        raw += src.slice(i, i + 2);
        i += 2;
      } else if (src[i] === "\n") return null;
      else raw += src[i++];
    }
    i++;
    return decodeString(raw);
  };

  /** Continue a template literal at i (after ` or a closing }); stops after ` or at ${. */
  const readTemplate = () => {
    while (i < src.length) {
      if (src[i] === "\\") i += 2;
      else if (src[i] === "`") {
        i++;
        return "end";
      } else if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        templates.push(0);
        return "expression";
      } else i++;
    }
    return "end";
  };

  while (i < src.length) {
    const c = src[i];
    if (c === "\n" || c === " " || c === "\t" || c === "\r") {
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
    } else if (c === "'" || c === '"') {
      readString();
      prev = "value";
    } else if (c === "`") {
      i++;
      prev = readTemplate() === "expression" ? "punct" : "value";
    } else if (c === "}" && templates.length && templates[templates.length - 1] === 0) {
      templates.pop();
      i++;
      prev = readTemplate() === "expression" ? "punct" : "value";
    } else if (c === "/" && prev !== "value") {
      const start = i;
      const literal = readRegexLiteral(src, i);
      if (literal) {
        found.push({ ...literal, ...position(start), kind: "literal" });
        i = literal.end;
        prev = "value";
      } else {
        i++;
        prev = "punct";
      }
    } else if (/[A-Za-z_$\u0080-\uffff]/.test(c)) {
      const start = i;
      while (i < src.length && /[\w$\u0080-\uffff]/.test(src[i])) i++;
      const word = src.slice(start, i);
      if (word === "RegExp") {
        const call = readRegExpCall(src, i);
        if (call) found.push({ ...call, ...position(start), kind: "constructor", raw: src.slice(start, call.end) });
      }
      prev = KEYWORDS_BEFORE_EXPRESSION.has(word) ? "keyword" : "value";
    } else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      while (i < src.length && /[\w.]/.test(src[i])) i++;
      prev = "value";
    } else {
      if (c === "{" && templates.length) templates[templates.length - 1]++;
      if (c === "}" && templates.length) templates[templates.length - 1]--;
      prev = c === ")" || c === "]" ? "value" : "punct";
      i++;
    }
  }
  return found;
}

/**
 * A regex literal starting at the "/" at index i, or null if there is none (an unterminated one,
 * or one broken by a line end, which means this "/" was something else).
 * @param {string} src @param {number} i
 */
function readRegexLiteral(src, i) {
  let k = i + 1;
  let inClass = false;
  if (src[k] === "/" || src[k] === "*") return null;
  for (; k < src.length; k++) {
    const c = src[k];
    if (c === "\n" || c === "\r") return null;
    if (c === "\\") k++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) break;
  }
  if (k >= src.length) return null;
  const pattern = src.slice(i + 1, k);
  let end = k + 1;
  while (end < src.length && /[a-z]/.test(src[end])) end++;
  return { pattern, flags: src.slice(k + 1, end), raw: src.slice(i, end), end };
}

/**
 * After the word RegExp at index i: `(` then a string literal, then optionally `,` and a flags
 * string literal. Anything computed (a variable, concatenation, template with ${}) is skipped,
 * since its value is not known without running the code.
 * @param {string} src @param {number} i
 */
function readRegExpCall(src, i) {
  const m = /^\s*\(\s*/.exec(src.slice(i, i + 50));
  if (!m) return null;
  let k = i + m[0].length;
  const str = readLiteralAt(src, k);
  if (!str) return null;
  k = str.end;
  let flags = "";
  const comma = /^\s*,\s*/.exec(src.slice(k, k + 50));
  if (comma) {
    const f = readLiteralAt(src, k + comma[0].length);
    if (!f) return null;
    flags = f.value;
    k = f.end;
  }
  const close = /^\s*\)/.exec(src.slice(k, k + 50));
  if (!close) return null;
  return { pattern: str.value, flags, end: k + close[0].length };
}

/** A '...', "..." or `...` (no ${}) literal at index k. @param {string} src @param {number} k */
function readLiteralAt(src, k) {
  const quote = src[k];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  let raw = "";
  let j = k + 1;
  for (; j < src.length && src[j] !== quote; j++) {
    if (src[j] === "\\") {
      raw += src.slice(j, j + 2);
      j++;
    } else if (quote === "`" && src[j] === "$" && src[j + 1] === "{") return null;
    else if (src[j] === "\n" && quote !== "`") return null;
    else raw += src[j];
  }
  if (j >= src.length) return null;
  const value = decodeString(raw);
  return value === null ? null : { value, end: j + 1 };
}

/** The value of a string literal's body: JavaScript escapes decoded. @param {string} raw */
function decodeString(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|0(?![0-9])|\r\n|[\s\S])/g, (_, e) => {
    if (e[0] === "u" && e[1] === "{") return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
    if (e[0] === "u" || e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
    const simple = /** @type {Record<string, string>} */ ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0", "\n": "", "\r\n": "" });
    return e in simple ? simple[e] : e;
  });
}
