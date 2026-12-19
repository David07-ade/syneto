// Hostile input: empty, huge, malformed and odd-typed. Nothing may crash, hang or throw anything
// other than the documented errors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SynetoRegExp, MAX_REPEAT, MAX_DEPTH, MAX_PROGRAM } from "../src/index.js";

const code = (fn) => {
  try {
    fn();
    return "ok";
  } catch (e) {
    return e instanceof SyntaxError ? e.code : `${e.name}: ${e.message}`;
  }
};

test("empty pattern and empty text", () => {
  assert.deepEqual([...new SynetoRegExp("").exec("")], [""]);
  assert.deepEqual([...new SynetoRegExp("").exec("abc")], [""]);
  assert.equal(new SynetoRegExp("a").exec(""), null);
  assert.deepEqual([...new SynetoRegExp("a*").exec("")], [""]);
});

test("a 5-million-character text", () => {
  const text = "ab".repeat(2_500_000) + "c";
  const m = new SynetoRegExp("b(c)").exec(text);
  assert.equal(m.index, 5_000_000 - 1);
  assert.equal(m[1], "c");
});

test("a 4,000-character literal pattern", () => {
  const word = "xy".repeat(2_000);
  assert.equal(new SynetoRegExp(word).test("a" + word), true);
});

test("a pattern of 5,000 alternatives", () => {
  const words = Array.from({ length: 5000 }, (_, i) => `w${i}x`);
  const re = new SynetoRegExp(`\\b(?:${words.join("|")})\\b`);
  assert.equal(re.exec("say w4999x now")[0], "w4999x");
  assert.equal(re.test("w5000x"), false);
});

test("group nesting deeper than the limit is refused cleanly, not a stack overflow", () => {
  const deep = (n) => "(".repeat(n) + "a" + ")".repeat(n);
  assert.equal(code(() => new SynetoRegExp(deep(MAX_DEPTH))), "ok");
  assert.equal(code(() => new SynetoRegExp(deep(MAX_DEPTH + 1))), "too-large");
  assert.equal(code(() => new SynetoRegExp(deep(100_000))), "too-large");
  assert.equal(code(() => new SynetoRegExp("(?:".repeat(100_000))), "too-large");
  assert.equal(code(() => new SynetoRegExp("[".repeat(100_000))), "syntax");
});

test("loops nested 100 deep still match in bounded work; much deeper is refused", () => {
  assert.equal(code(() => new SynetoRegExp("(?:".repeat(400) + "a*" + ")*".repeat(400) + "b")), "too-large");
  const re = new SynetoRegExp("(?:".repeat(100) + "a*" + ")*".repeat(100) + "b");
  const text = "a".repeat(2000);
  assert.equal(re.test(text), false);
  assert.ok(re.stats.steps <= (text.length + 2) * (re.stateCount + re.programSize));
});

test("repetition counts: up to the limit works, above it is refused, huge numbers do not overflow", () => {
  assert.equal(new SynetoRegExp(`^a{${MAX_REPEAT}}$`).test("a".repeat(MAX_REPEAT)), true);
  assert.equal(new SynetoRegExp(`^a{${MAX_REPEAT}}$`).test("a".repeat(MAX_REPEAT - 1)), false);
  assert.equal(code(() => new SynetoRegExp(`a{${MAX_REPEAT + 1}}`)), "too-large");
  assert.equal(code(() => new SynetoRegExp("a{0,99999999999999999999}")), "too-large");
  assert.equal(code(() => new SynetoRegExp("a{99999999999999999999,1}")), "syntax", "out of order is a syntax error first");
  assert.equal(code(() => new SynetoRegExp("a{2,}")), "ok");
});

test("a pattern that would compile past the program limit is refused", () => {
  assert.equal(code(() => new SynetoRegExp("(?:a{1000}){1000}")), "too-large");
  assert.equal(code(() => new SynetoRegExp("x".repeat(MAX_PROGRAM + 1))), "too-large");
});

test("backreferences are refused with a reason, and only once the whole pattern is valid", () => {
  for (const p of ["(a)\\1", "(?<n>a)\\k<n>", "\\k<n>(?<n>a)", "(?=(a))\\1"]) {
    let error;
    try {
      new SynetoRegExp(p);
    } catch (e) {
      error = e;
    }
    assert.equal(error?.code, "unsupported", p);
    assert.match(error.message, /linear time/);
  }
  assert.equal(code(() => new SynetoRegExp("(a)\\1(")), "syntax");
  assert.equal(code(() => new SynetoRegExp("(?=a)*", "u")), "syntax");
  assert.equal(code(() => new SynetoRegExp("\\k<missing>(?<n>a)")), "syntax");
});

test("errors are SyntaxErrors with RegExp-style messages", () => {
  let error;
  try {
    new SynetoRegExp("a(b", "g");
  } catch (e) {
    error = e;
  }
  assert.ok(error instanceof SyntaxError);
  assert.equal(error.message, "Invalid regular expression: /a(b/g: Unterminated group");
});

test("flags: unknown, repeated, and u with v", () => {
  for (const f of ["x", "gg", "G", " ", "ii"]) assert.equal(code(() => new SynetoRegExp("a", f)), "syntax", f);
  assert.equal(code(() => new SynetoRegExp("a", "uv")), "syntax");
  assert.equal(code(() => new SynetoRegExp("a", "v")), "ok");
});

test("non-string text is converted like RegExp converts it", () => {
  const re = new SynetoRegExp("^(\\w+)$");
  assert.equal(re.exec(undefined)[1], "undefined");
  assert.equal(re.exec(null)[1], "null");
  assert.equal(re.exec(12345)[1], "12345");
  assert.equal(re.exec({ toString: () => "obj", valueOf: () => "wrong" })[1], "obj");
  assert.throws(() => re.exec(Symbol("s")), TypeError);
  assert.throws(() => new SynetoRegExp(Symbol("s")), TypeError);
  assert.equal(new SynetoRegExp(123).test("x123"), true);
  assert.equal(new SynetoRegExp(null).test("null"), true);
});

test("lone surrogates, NUL and line terminators in patterns and text", () => {
  assert.equal(new SynetoRegExp("\ud800").test("a\ud800b"), true);
  assert.equal(new SynetoRegExp("\ud800", "u").test("\ud800\udc00"), false);
  assert.equal(new SynetoRegExp("^.$", "u").test("\udc00"), true);
  assert.equal(new SynetoRegExp("a\0b").test("a\0b"), true);
  assert.equal(new SynetoRegExp("a\nb").source, "a\\nb");
  assert.equal(new SynetoRegExp("[\u2028]").test("\u2028"), true);
});

test("random code-unit soup never crashes: 20,000 patterns from the whole UTF-16 range", () => {
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) >>> 0);
  const syntax = "()[]{}|*+?^$\\.-,:=!<>/0123456789abcdefkpuxcDdSsWwBb";
  const counts = {};
  for (let i = 0; i < 20_000; i++) {
    let p = "";
    const n = next() % 12;
    for (let j = 0; j < n; j++) p += next() % 3 ? syntax[next() % syntax.length] : String.fromCharCode(next() % 0x10000);
    const flags = ["", "u", "i", "iu", "gmsy", "dv", "q"][next() % 7];
    const result = code(() => {
      const re = new SynetoRegExp(p, flags);
      re.exec(p + "a\ud83d😀");
    });
    counts[result] = (counts[result] ?? 0) + 1;
    assert.ok(["ok", "syntax", "unsupported", "too-large"].includes(result), `/${p}/${flags}: ${result}`);
  }
  assert.ok(counts.ok > 1000 && counts.syntax > 1000, JSON.stringify(counts));
});

test("lookarounds on hostile inputs stay linear: one table pass per lookaround", () => {
  // Backtracking engines are as exposed inside a lookaround as outside it.
  for (const [pattern, text] of [
    ["^(?=(a+)+$)", "a".repeat(50_000) + "!"],
    ["(?<=(a+)+)b", "a".repeat(50_000) + "c"],
    ["^(?:(?!ab).)*$", "a".repeat(50_000) + "b"],
    ["(?=(?=(?=a*b)a*)a*)x", "a".repeat(50_000)],
  ]) {
    const re = new SynetoRegExp(pattern);
    re.test(text);
    assert.ok(re.stats.steps <= (text.length + 2) * (re.stateCount + re.programSize), pattern);
  }
});

test("lookaround tables are reused across a global loop over the same text", () => {
  const re = new SynetoRegExp("(?<=\\$)\\d+(?=\\.)", "g");
  const text = "$1. ".repeat(20_000);
  const all = text.match(re);
  assert.equal(all.length, 20_000);
  assert.ok(re.stats.steps < 60 * text.length, `${re.stats.steps} steps: tables were rebuilt per match`);
});

test("v-flag syntax errors match RegExp", () => {
  for (const p of ["[a&&&b]", "[a-]", "[^\\q{ab}]", "[a&&b--c]", "[(]", "[a-z&&q]", "[^\\p{RGI_Emoji}]", "\\P{RGI_Emoji}", "[a!!b]", "[&&a]", "[a&&]", "[\\q{a]", "\\q{a}"]) {
    let host = "ok";
    try {
      new RegExp(p, "v");
    } catch {
      host = "syntax";
    }
    assert.equal(host, "syntax", `RegExp accepts /${p}/v`);
    assert.equal(code(() => new SynetoRegExp(p, "v")), "syntax", p);
  }
});
