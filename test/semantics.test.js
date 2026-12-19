// Hand-written cases for the rules that are easy to get wrong. Each expected value is written out,
// not computed, and each one is also checked against the built-in RegExp.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SynetoRegExp } from "../src/index.js";

/**
 * [pattern, flags, text, expected match array or null, expected index]
 * undefined in an expected array means the group did not take part.
 */
const CASES = [
  // Leftmost-first, not leftmost-longest: the first alternative that works wins.
  ["a|ab", "", "ab", ["a"], 0],
  ["(a|ab)(c|bcd)", "", "abcd", ["abcd", "a", "bcd"], 0],
  ["a*?b", "", "aaab", ["aaab"], 0],
  ["a+?", "", "aaa", ["a"], 0],
  ["(a+)(a*)", "", "aaa", ["aaa", "aaa", ""], 0],
  ["(a+?)(a*)", "", "aaa", ["aaa", "a", "aa"], 0],
  // A group inside a loop reports its last iteration, and is reset at each new iteration.
  ["(a|b)*", "", "abab", ["abab", "b"], 0],
  ["(?:(a)|b)+", "", "ab", ["ab", undefined], 0],
  ["(?:(a)|(b))+", "", "aba", ["aba", "a", undefined], 0],
  ["(z)((a+)?(b+)?(c))*", "", "zaacbbbcac", ["zaacbbbcac", "z", "ac", "a", undefined, "c"], 0],
  // An optional loop iteration that matches nothing fails (the spec's empty check).
  ["(a*)*", "", "b", ["", undefined], 0],
  ["(a*)+", "", "b", ["", ""], 0],
  ["(|a)*", "", "a", ["a", "a"], 0],
  ["(a|)+b", "", "aab", ["aab", "a"], 0],
  ["(?:a?)*?b", "", "ab", ["ab"], 0],
  ["(a?){2,3}", "", "a", ["a", ""], 0],
  ["(a*?){2}", "", "aa", ["", ""], 0],
  // A lazy body inside a greedy loop: each pass must take at least one character, so it keeps going.
  ["(?:a*?)*", "", "aa", ["aa"], 0],
  ["(.*?)*", "", "ab", ["ab", "b"], 0],
  ["(?:.*?)+", "", "ab", ["ab"], 0],
  ["(?:(a*?)*?b*?)*c", "", "aabbc", ["aabbc", undefined], 0],
  // Counted repetition.
  ["a{2}", "", "aaa", ["aa"], 0],
  ["a{2,}", "", "aaaa", ["aaaa"], 0],
  ["a{1,2}?", "", "aa", ["a"], 0],
  ["a{0}b", "", "ab", ["b"], 1],
  // Anchors and multiline.
  ["^b", "", "a\nb", null],
  ["^b", "m", "a\nb", ["b"], 2],
  ["a$", "m", "a\r\nb", ["a"], 0],
  ["a$", "", "a\n", null],
  ["$", "", "abc", [""], 3],
  ["^", "m", "\u2028x", [""], 0],
  // Word boundaries.
  ["\\bb", "", "ab b", ["b"], 3],
  ["\\B", "", "ab", [""], 1],
  ["\\b", "", "", null],
  ["\\B", "", "", [""], 0],
  // Dot and dotAll.
  [".", "", "\n\r\u2028\u2029a", ["a"], 4],
  [".", "s", "\n", ["\n"], 0],
  ["[^]", "", "\n", ["\n"], 0],
  ["[]", "", "abc", null],
  // Case-insensitive matching without u: upper-case canonical form, never mapping non-ASCII to ASCII.
  ["k", "i", "K", ["K"], 0],
  ["s", "i", "ſ", null],
  ["\\u212a", "i", "k", null],
  ["é", "i", "É", ["É"], 0],
  ["ß", "i", "ẞ", null],
  // With u: simple case folding, so ſ is s and the Kelvin sign is k.
  ["s", "iu", "ſ", ["ſ"], 0],
  ["k", "iu", "\u212a", ["\u212a"], 0],
  ["ß", "iu", "ẞ", ["ẞ"], 0],
  ["[^k]", "iu", "\u212a", null],
  ["\\w", "iu", "ſ", ["ſ"], 0],
  ["\\W", "iu", "ſ", null],
  ["\\w", "i", "ſ", null],
  ["[a-z]", "i", "K", ["K"], 0],
  // Unicode mode reads code points; without it, an emoji is two code units.
  [".", "u", "😀", ["😀"], 0],
  [".", "", "😀", ["\ud83d"], 0],
  ["^.$", "u", "😀", ["😀"], 0],
  ["^.$", "", "😀", null],
  ["😀+", "u", "😀😀", ["😀😀"], 0],
  ["\\u{1F600}", "u", "😀", ["😀"], 0],
  ["\\uD83D\\uDE00", "u", "😀", ["😀"], 0],
  ["\\uD83D", "u", "😀", null],
  ["\\uD83D", "", "😀", ["\ud83d"], 0],
  ["[😀]", "u", "😀", ["😀"], 0],
  ["\\p{Lu}+", "u", "abCDé", ["CD"], 2],
  ["\\P{L}", "u", "ab1", ["1"], 2],
  ["\\p{Script=Greek}", "u", "aβ", ["β"], 1],
  // Annex B (web compatibility) syntax, without u.
  ["]", "", "]", ["]"], 0],
  ["{", "", "{", ["{"], 0],
  ["a{,2}", "", "a{,2}", ["a{,2}"], 0],
  ["\\c", "", "\\c", ["\\c"], 0],
  ["[\\c_]", "", "\u001f", ["\u001f"], 0],
  ["\\8", "", "8", ["8"], 0],
  ["\\101", "", "A", ["A"], 0],
  ["(a)\\2", "", "a\u0002", ["a\u0002", "a"], 0],
  ["\\x4", "", "x4", ["x4"], 0],
  ["\\u12", "", "u12", ["u12"], 0],
  ["\\u{2}", "", "uu", ["uu"], 0],
  ["\\k", "", "k", ["k"], 0],
  ["[\\d-z]", "", "-", ["-"], 0],
  ["[\\b]", "", "\b", ["\b"], 0],
  ["\\0", "", "\0", ["\0"], 0],
  // Lookahead and lookbehind.
  ["a(?=b)", "", "ab", ["a"], 0],
  ["a(?!b)", "", "abac", ["a"], 2],
  ["(?<=\\$)\\d+", "", "cost $42", ["42"], 6],
  ["(?<!\\$)\\b\\d+", "", "$42 and 17", ["17"], 8],
  ["^(?=.*\\d)(?=.*[a-z]).{8,}$", "", "password1", ["password1"], 0],
  ["^(?=.*\\d)(?=.*[a-z]).{8,}$", "", "password", null],
  // A lookahead's groups come from its first match, and it never backtracks into them.
  ["(?=(\\d+))\\d", "", "x123", ["1", "123"], 1],
  ["(?=(a+))a*b\\b", "", "aaab", ["aaab", "aaa"], 0],
  // Lookbehind matches right to left, so the rightmost group is greedy first.
  ["(?<=(\\d+)(\\d+))$", "", "1053", ["", "1", "053"], 4],
  ["(?<=(\\d+?)(\\d+))$", "", "1053", ["", "1", "053"], 4],
  ["(?<=([ab])+)c", "", "abc", ["c", "a"], 2],
  // Groups in a negative lookaround are always undefined.
  ["(?!(b))a", "", "a", ["a", undefined], 0],
  // Annex B: a quantified lookahead. With * it runs zero times, so its group stays undefined.
  ["(?=(a))*b", "", "ab", ["b", undefined], 1],
  ["(?=(a))+", "", "ab", ["", "a"], 0],
  // Nested lookarounds, and lookarounds inside loops reset with the loop.
  ["(?<=(?<!b)a)c", "", "bacac", ["c"], 4],
  ["(?:(?=(\\w))\\w)+", "", "ab", ["ab", "b"], 0],
  ["(?:(?=(a))a|b)+", "", "ab", ["ab", undefined], 0],
  ["(?<=\\u{1F600})x", "u", "😀x", ["x"], 2],
  ["(?<=.)x", "u", "😀x", ["x"], 2],
  ["(?<=^.)x", "u", "😀x", ["x"], 2],
  ["(?<=^.)x", "", "😀x", null],
  // The v flag: set operations, nested classes, strings, properties of strings.
  ["[\\p{L}--[a-z]]+", "v", "abcÉΩdef", ["ÉΩ"], 3],
  ["[\\w&&\\d]+", "v", "ab123", ["123"], 2],
  ["[[a-z]--[aeiou]]+", "v", "education", ["d"], 1],
  ["[\\q{abc|d}x]+", "v", "zabcdxabc", ["abcdxabc"], 1],
  ["[\\q{}a]+?", "v", "aa", ["a"], 0],
  ["[\\q{ab|c}]", "vi", "AB", ["AB"], 0],
  ["(?<=[\\q{ab}])c", "v", "abc", ["c"], 2],
  ["\\p{RGI_Emoji}", "v", "hi 👨‍👩‍👧 x", ["👨‍👩‍👧"], 3],
  ["\\p{RGI_Emoji_Flag_Sequence}", "v", "go 🇳🇬!", ["🇳🇬"], 3],
  ["[\\p{RGI_Emoji}--\\q{👍}]+", "v", "👍🇳🇬1️⃣", ["🇳🇬1️⃣"], 2],
  // With v and i, complements are taken among case-folded characters, so these differ from u.
  ["\\P{Ll}", "vi", "a", null],
  ["\\P{Ll}", "ui", "a", ["a"], 0],
  ["[^a]", "vi", "A", null],
  ["\\W", "vi", "ſ", null],
  // Escapes.
  ["\\cJ", "", "\n", ["\n"], 0],
  ["\\x41\\u0042", "", "AB", ["AB"], 0],
  ["[\\s]", "", "\ufeff", ["\ufeff"], 0],
  ["\\s", "", "\u180e", null],
  ["\\/", "", "/", ["/"], 0],
];

for (const [pattern, flags, text, expected, index] of CASES) {
  test(`/${pattern}/${flags} on ${JSON.stringify(text)}`, () => {
    const m = new SynetoRegExp(pattern, flags).exec(text);
    const host = new RegExp(pattern, flags).exec(text);
    if (expected === null) {
      assert.equal(m, null);
      assert.equal(host, null, "RegExp disagrees with the expected value");
      return;
    }
    assert.ok(m, "expected a match");
    assert.deepEqual([...m], expected);
    assert.equal(m.index, index);
    assert.deepEqual([...host], expected, "RegExp disagrees with the expected value");
  });
}

test("named groups: null-prototype object, in order, undefined when not taking part", () => {
  const m = new SynetoRegExp("(?<year>\\d{4})-(?<month>\\d\\d)(?:-(?<day>\\d\\d))?").exec("2026-12");
  assert.equal(Object.getPrototypeOf(m.groups), null);
  assert.deepEqual(Object.keys(m.groups), ["year", "month", "day"]);
  assert.deepEqual({ ...m.groups }, { year: "2026", month: "12", day: undefined });
  assert.equal(new SynetoRegExp("(a)").exec("a").groups, undefined);
});

test("duplicate named groups in different alternatives (ES2025)", () => {
  const re = new SynetoRegExp("(?<n>a)|(?<n>b)");
  assert.equal(re.exec("b").groups.n, "b");
  assert.equal(re.exec("a").groups.n, "a");
  assert.throws(() => new SynetoRegExp("(?<n>a)(?<n>b)"), { code: "syntax" });
  assert.throws(() => new SynetoRegExp("(?<n>a)|(?:x|(?<n>b))(?<n>c)"), { code: "syntax" });
});

test("group names: Unicode identifiers and escapes", () => {
  assert.equal(new SynetoRegExp("(?<π>x)").exec("x").groups.π, "x");
  assert.equal(new SynetoRegExp("(?<\\u{3c0}>x)").exec("x").groups.π, "x");
  assert.equal(new SynetoRegExp("(?<$_1>x)").exec("x").groups.$_1, "x");
  assert.throws(() => new SynetoRegExp("(?<1a>x)"), { code: "syntax" });
  assert.throws(() => new SynetoRegExp("(?<>x)"), { code: "syntax" });
});

test("d flag: indices for the match, each group and named groups", () => {
  const m = new SynetoRegExp("a(?<x>b)?(c)", "d").exec("zac");
  assert.deepEqual([...m.indices], [[1, 3], undefined, [2, 3]]);
  assert.deepEqual({ ...m.indices.groups }, { x: undefined });
});

test("g flag: lastIndex advances and resets after the last match", () => {
  const re = new SynetoRegExp("a", "g");
  assert.equal(re.exec("aba").index, 0);
  assert.equal(re.lastIndex, 1);
  assert.equal(re.exec("aba").index, 2);
  assert.equal(re.exec("aba"), null);
  assert.equal(re.lastIndex, 0);
});

test("y flag: matches only at lastIndex", () => {
  const re = new SynetoRegExp("b", "y");
  assert.equal(re.exec("ab"), null);
  re.lastIndex = 1;
  assert.equal(re.exec("ab").index, 1);
  assert.equal(re.lastIndex, 2);
});

test("lastIndex is converted like the spec's ToLength", () => {
  const re = new SynetoRegExp("a", "g");
  for (const [value, expected] of [[-5, 0], [NaN, 0], ["1", 1], [1.9, 1], [Infinity, null], [{ valueOf: () => 2 }, 2]]) {
    re.lastIndex = value;
    const m = re.exec("aaaa");
    assert.equal(m === null ? null : m.index, expected, String(value));
  }
  const plain = new SynetoRegExp("a");
  plain.lastIndex = 3;
  assert.equal(plain.exec("aaaa").index, 0, "without g or y, lastIndex is ignored");
  assert.equal(plain.lastIndex, 3, "and left unchanged");
});

test("String methods work through Symbol.replace, split, match, matchAll and search", () => {
  const re = (p, f) => new SynetoRegExp(p, f);
  assert.equal("2026-12-19".replace(re("(\\d+)-(\\d+)-(\\d+)"), "$3/$2/$1"), "19/12/2026");
  assert.equal("a-b".replace(re("(?<x>\\w)", "g"), "[$<x>]"), "[a]-[b]");
  assert.equal("abc".replace(re("b"), (m, i) => `${m.toUpperCase()}${i}`), "aB1c");
  assert.equal("aaa".replaceAll(re("a", "g"), "$$"), "$$$");
  assert.deepEqual("a1b22c".split(re("\\d+")), ["a", "b", "c"]);
  assert.deepEqual("a1b".split(re("(\\d)")), ["a", "1", "b"]);
  assert.deepEqual("abc".split(re("")), ["a", "b", "c"]);
  assert.deepEqual("x😀y".split(re("", "u")), ["x", "😀", "y"]);
  assert.deepEqual("a1b2".match(re("\\d", "g")), ["1", "2"]);
  assert.deepEqual([..."a1b2".matchAll(re("[a-z](\\d)", "g"))].map((m) => m[1]), ["1", "2"]);
  assert.equal("abc".search(re("c")), 2);
  assert.throws(() => "a".matchAll(re("a")), TypeError, "matchAll needs the g flag, as with RegExp");
});

test("source, flags and toString match RegExp", () => {
  for (const [p, f] of [["", ""], ["a/b", "g"], ["[/]", ""], ["\\/", ""], ["a\nb", "m"], ["x", "yusmigd"]]) {
    const ours = new SynetoRegExp(p, f);
    const host = new RegExp(p, f);
    assert.equal(ours.source, host.source, `source of ${JSON.stringify(p)}`);
    assert.equal(ours.flags, host.flags);
    assert.equal(String(ours), String(host));
  }
});

test("constructing from a RegExp or a SynetoRegExp copies the pattern, and flags can be replaced", () => {
  const a = new SynetoRegExp(/a\/b/gi);
  assert.equal(a.source, "a\\/b");
  assert.equal(a.flags, "gi");
  assert.equal(new SynetoRegExp(a, "y").flags, "y");
  assert.equal(new SynetoRegExp(new SynetoRegExp("")).source, "(?:)");
  assert.equal(new SynetoRegExp().test(""), true);
});
