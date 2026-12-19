# Syneto

**A JavaScript regular expression engine that cannot be frozen.**

**Try it live: https://syneto.vercel.app**: the demo runs a ReDoS attack through the built-in `RegExp` and through
Syneto side by side, each in its own worker. (Locally: serve the repository root with any static server, for example
`npx serve .`, and open `/docs/`.)

Also included: a **playground** (live matches, both engines, ReDoS check, growth chart), a **ReDoS scanner** for
JavaScript/TypeScript projects that proves each finding by timing, and a **performance profiler**. See "Developer tools".

**Discipline: Precision.**

```
npm test          # runs the full suite: 211 tests, about 25 seconds, no dependencies to install
```

Requires Node.js 22 or newer (developed and tested on Node 26). There is nothing to install: Syneto uses only
the standard library, and the tests use Node's built-in test runner.

---

## The problem

JavaScript's built-in `RegExp`, like the engines in Python, Java, Ruby and .NET, is a *backtracking* engine.
For some patterns it tries every way of splitting the text, which can take exponential time:

```js
/^(a+)+$/.test("a".repeat(40) + "!")   // V8 is still running after 5 seconds; at 50 characters, days
```

This is called ReDoS (regular expression denial of service), and it has taken down real services:

- **Stack Overflow, July 2016.** A post with 20,000 consecutive spaces hit `^[\s\u200c]+|[\s\u200c]+$`.
  The home page was down for 34 minutes.
- **Cloudflare, July 2019.** A firewall rule containing `.*(?:.*=.*)` used up the CPU on every server
  handling HTTP traffic worldwide for 27 minutes.

Any service that runs a pattern it did not write, or a fixed pattern on text it does not control,
is exposed: search boxes, log filters, form validators, routing rules.

## What Syneto does

Syneto is a drop-in replacement for `RegExp`, written from scratch in JavaScript, whose matching time
is **linear in the length of the text, for every pattern and every input**. Same answers as `RegExp`:
the match, every capture group, named groups, `index`, `lastIndex`, `indices` (`d` flag), and the
results of `replace`, `split`, `match`, `matchAll` and `search`.

It supports all of JavaScript's regex syntax except backreferences, **including lookahead and lookbehind**
with their captures, **the `v` flag** (set operations like `[\p{L}--[a-z]]`, `\q{…}` strings and emoji
properties like `\p{RGI_Emoji}`), Unicode property escapes, case-insensitive Unicode matching, named and
duplicate named groups, ES2025 flag modifiers and the web-compatibility (Annex B) syntax. Of 13,924 valid patterns from the
test generator, Syneto runs 99.4% (the rest use backreferences or exceed a size limit). V8's own experimental
linear-time engine (`node --enable-experimental-regexp-engine`, flag `l`) accepts 26.0% of them: it refuses
the `i` flag, `\p{…}`, modifiers, most lookarounds and most `v`-flag syntax.

```js
import { SynetoRegExp } from "./src/index.js";

const re = new SynetoRegExp("^(a+)+$");
re.test("a".repeat(1_000_000) + "!");               // false, in about a second

"2026-12-19".replace(new SynetoRegExp("(\\d+)-(\\d+)-(\\d+)"), "$3/$2/$1");   // "19/12/2026"
```

There is also a `grep`-style command that is safe to run on untrusted patterns and files:

```
node bin/syneto.js -n "(?<year>\d{4})-\d\d" notes.txt
node bin/syneto.js --json -i "error|warn" app.log
node bin/syneto.js --help
```

### The attacks, measured

`node bench/redos.js` (Node 26, V8 14.6; RegExp runs in a worker that is stopped after 5 seconds):

| Attack | Pattern | Text length | RegExp | Syneto |
|---|---|---|---|---|
| Nested quantifier | `^(a+)+$` | 41 | > 5 s (stopped) | 1 ms |
| Overlapping alternation | `^(a\|aa)+$` | 41 | > 5 s (stopped) | < 1 ms |
| Name validation | `^(\w+\s?)*$` | 41 | > 5 s (stopped) | < 1 ms |
| Email validation | `^([a-zA-Z0-9])(([\-.]\|[_]+)?…` | 41 | > 5 s (stopped) | < 1 ms |
| Java class name | `^(([a-z])+.)+[A-Z]([a-z])+$` | 41 | > 5 s (stopped) | < 1 ms |
| Stack Overflow outage, 2016 | `^[\s\u200c]+\|[\s\u200c]+$` | 100,002 | > 5 s (stopped) | 57 ms |
| Cloudflare outage, 2019 | `.*(?:.*=.*)` | 100,000 | > 5 s (stopped) | 42 ms |
| Trailing whitespace | `\s+$` | 100,001 | > 5 s (stopped) | 45 ms |

## Developer tools

Three tools are built on Syneto's public API, without changes to the engine. All are covered by
`test/tools.test.js`.

### Playground: https://syneto.vercel.app/docs/playground.html

Type a pattern and text. Matches and every group are highlighted as you type, both engines run side by side
in workers (the built-in one is stopped if it hangs), and the page says whether their results are identical.
The ReDoS check explains any risky shape in the pattern, and the growth test runs the pattern on longer and longer
inputs, plots both engines' time against input length, and exports the report as Markdown, JSON or CSV.

### ReDoS scanner: `node bin/syneto-scan.js [PATH...]`

Finds every regex in JavaScript and TypeScript files (`/literals/` and `RegExp("...")` calls), looks for the
shapes that make backtracking engines slow, and then **proves** each risk: it times the built-in `RegExp` on a
generated attack input of growing length, in a worker that is stopped at a time limit. Only a measured slowdown
is reported as confirmed. Each finding gives the file, line and column, why it is slow, the attack that proved it,
a suggested fix, and whether Syneto runs the pattern unchanged. It exits with status 1 when anything is confirmed,
so it can run in CI. Options: `--all` (also unconfirmed shapes), `--no-confirm` (fast, no timing), `--json`.

```
test/fixtures/scan/app.js:3:10  /^(\w+\s?)*$/  EXPONENTIAL (confirmed)
  The loop (\w+\s?)* contains the loop \w+, and both can match the same run of \w. ...
  Proof: on "a" × 26 + "!" (27 characters), RegExp took 585 ms; growth: exponential. Syneto: 453 steps.
  Fix: Remove the nesting so each character can be matched only one way, ... or run the pattern with Syneto.
  Syneto runs this pattern unchanged: new SynetoRegExp("^(\\w+\\s?)*$")
```

The four shapes it looks for (after Weideman et al., CIAA 2016): **nested** loops that can match the same text
(`(a+)+`, exponential), **overlapping** alternatives in a loop (`(a|aa)+`, exponential), **adjacent** loops that
can trade characters (`\d+\d+`, polynomial), and an **unanchored** leading loop followed by something that can
fail (`\s+$`, quadratic). The shape rules over-approximate on purpose; timing decides. Run on a real 85-file
TypeScript project, it checked 378 regexes in 3.5 seconds and confirmed 5 quadratic ones, such as `/(\d+)$/`
(181 ms on 16,000 digits followed by a non-digit), while three suspected shapes did not slow down and were left out.

### Performance profiler: `node bin/syneto-profile.js PATTERN`

Runs one pattern on inputs of growing length and reports, per length, Syneto's VM steps and time and the
built-in `RegExp`'s time, then how each grows (the exponent k in time ≈ length^k). Without `--pump`, the input is
the worst case found by the scanner's analysis. `--format md|json|csv` and `--out FILE` export the report.

```
node bin/syneto-profile.js "\s+$"
| Length | Syneto steps | Steps per character | Syneto time | RegExp time |
| 16,001 | 127,999 | 8.0 | 7.47 ms | 188 ms |
Syneto: linear (work grows like length^1).
Built-in RegExp: quadratic (time grows like length^1.99).
```

One thing the tools showed: in Chrome, V8 sometimes switches to an experimental linear-time engine after too much
backtracking, so `\s+$` runs fast there while it is quadratic in Node. That fallback only covers patterns its
engine supports; the name check `^(\w+\s?)*$`, with a group in a loop, still hangs Chrome.

## How correctness is checked

"Linear time" is easy to claim and "same results as RegExp" is easy to get almost right, so both are tested
far beyond hand-written examples.

| Test file | What it proves |
|---|---|
| `test/differential.test.js` | 4,000 grammar-generated patterns × 6 texts × several `lastIndex` values, plus 4,000 patterns of random token soup. Every observable result must equal the built-in `RegExp`'s: syntax error or not, match, groups, index, indices, lastIndex, and replace/split/match/matchAll/search output. Seeded, so any failure replays exactly. Long runs: `DIFF_SEEDS=200000 npm test`. |
| `test/redos.test.js` | Each attack above on 100,000 characters stays under the proven step bound; doubling the attack exactly doubles the work; a megabyte against `^(a+)+$` finishes; the bound holds for 2,000 random patterns. Work is counted in VM steps, not milliseconds, so these tests cannot flake on a slow machine. |
| `test/semantics.test.js` | 106 hand-written cases for the rules that are easy to get wrong, each with its expected value written out (not computed) and also checked against RegExp. |
| `test/hostile.test.js` | Empty and 5-million-character texts, 5,000-way alternations, nesting 100,000 deep, huge repetition counts, every limit, odd-typed inputs (`null`, numbers, objects, Symbols), lone surrogates, NUL, and 20,000 patterns of random UTF-16 soup that must never crash. |
| `test/modifiers.test.js` | ES2025 flag modifiers `(?i:…)`, `(?-i:…)`, `(?m:…)`, `(?s:…)`. |
| `test/v8-deviations.test.js` | Four places where V8 disagrees with the ECMAScript specification (below). |
| `test/cli.test.js` | The command-line tool, run as a real process. |
| `test/tools.test.js` | Regex extraction from JS/TS source (strings, comments, templates, division), the ReDoS shape analysis on vulnerable and safe look-alike patterns, growth classification, report formats, the scanner on fixture files against the real `RegExp`, and both tools' command lines. |

During development the differential test also ran on **1,120,000 random patterns**: the last 620,000 with
lookarounds, the last 300,000 also with the `v` flag. The final runs found no difference except the V8 bugs below. Along the way it found two real bugs in Syneto, both fixed and
now covered by tests (see "Decisions"), and the four V8 bugs below.

### Edge cases covered

Each line has tests behind it.

- **Capture semantics:** a group inside a loop reports its last iteration and is cleared at each new one
  (`/(?:(a)|b)+/` on `"ab"` gives `undefined` for group 1); leftmost-first, not leftmost-longest (`/a|ab/` on `"ab"` is `"a"`).
- **The empty-iteration rule:** a loop pass that matches nothing fails, so `/(a*)*/` on `"b"` gives group 1
  `undefined` but `/(a*)+/` gives `""`; and lazy bodies inside loops (`/(?:a*?)*/` on `"aa"` is `"aa"`).
- **Unicode:** with `u`, the text is code points, `.` matches a whole emoji, `\u{…}` and `\p{…}`/`\P{…}` work,
  a `lastIndex` that falls inside a surrogate pair starts at the pair. Without `u`, an emoji is two code units.
- **Case-insensitive matching** follows the spec exactly: without `u`, upper-case canonical forms that never
  map non-ASCII to ASCII (`/s/i` does not match `ſ`); with `u`, Unicode 17 simple case folding from
  `CaseFolding.txt` (`/s/iu` matches `ſ`, `/k/iu` matches the Kelvin sign, `/\w/iu` matches `ſ`).
- **Annex B web syntax** (without `u`): `]`, `{` and `}` as literals, `\c` without a letter, legacy octal
  `\101`, `\8`, `[\d-z]`, `\k` with no named groups, `\u{2}` meaning `uu`.
- **ES2025 features:** duplicate named groups in different alternatives, flag modifier groups.
- **The `v` flag:** nested classes, `&&` and `--` (which cannot be mixed, or applied to a bare range),
  `\q{…}` strings matched longest first, the reserved double punctuators (`[a!!b]` is an error),
  `[^…]` refused when it may contain strings, and properties of strings (`\p{RGI_Emoji}`, flags, keycaps,
  ZWJ sequences) generated from Unicode 17's emoji data files and checked against V8: all 2,760 sequences
  and every single code point agree. With `v` and `i`, complements are taken among case-folded characters,
  so `/\P{Ll}/vi` does not match `"a"` while `/\P{Ll}/ui` does.
- **`lastIndex`** is converted like the spec's ToLength (`-5`, `NaN`, `"1"`, `1.9`, `Infinity`, objects).
- **Lookarounds:** a lookahead's groups come from its first match and are never backtracked into; lookbehind
  matches right to left, so in `/(?<=(\d+)(\d+))$/` on `"1053"` the second group is greedy first
  (`"1"`, `"053"`); groups in a negative lookaround are always `undefined`; Annex B quantified lookaheads
  (`(?=(a))*`); lookarounds nested in lookarounds and inside loops.
- **Syntax errors:** everything `RegExp` rejects, Syneto rejects, as a `SyntaxError` with a RegExp-style message.

### What Syneto does not handle

These are refused with a clear `SyntaxError` whose `code` says why. Nothing else is refused.

| Not supported | `code` | Why |
|---|---|---|
| Backreferences `\1`, `\k<name>` | `"unsupported"` | Matching with backreferences is NP-hard; no linear-time engine supports them. |
| Repetition counts above 1,000 (`a{1001}`) | `"too-large"` | Each repetition is a copy in the compiled program. RE2 uses the same limit. |
| Groups nested more than 500 deep | `"too-large"` | Keeps the parser's recursion bounded. |
| Programs over 50,000 instructions or 200,000 matcher states | `"too-large"` | Bounds memory and the constant in the linear time. |

Speed is the other honest limit. Syneto is an interpreter written in JavaScript, and V8's `RegExp` compiles
to machine code, so on ordinary, non-hostile work Syneto is 40 to 60 times slower
(`node bench/speed.js`: 1 MB of text in 30 to 400 ms, depending on the pattern). Syneto's guarantee is that it is
never *catastrophically* slow, not that it is the fastest.

## Where V8 disagrees with the specification

The differential tests compare Syneto with V8, so every disagreement was investigated by hand against the
ECMAScript 2025 specification. Four turned out to be V8 bugs. `test/v8-deviations.test.js` pins Syneto to the
spec's answer for each, and prints what V8 currently returns.

1. **A negated class before `$` misses an emoji at the end of the text (`u` flag).** `/[^a]$/u.exec("😀")`
   returns `null` in Node 26. The same for `[\W]$`, `[^\w]$` and `[\D]$`. So a check like `/[^.!?]$/u`
   ("does this message end without punctuation?") silently fails on any message that ends with an emoji.
2. **Empty matches inside an emoji (`u` flag).** `/\B/u.exec("K😀").index` is 2, between the two halves of the
   surrogate pair. With `u` the spec has no such position; the answer is 3.
3. **`(?i:)` leaks into `\w` outside the group (`u` flag).** `/(?i:)\w/u.test("ſ")` is `true`; outside the group
   the pattern is case-sensitive, so it should be `false`.
4. **`(?-i:)` is ignored in some alternations.** `/(?-i: |[\n-a])/i.test("b")` is `true`, though `"b"` is
   outside the case-sensitive range `\n`–`a`.

We also saw V8 give a different answer for the same `(?i:)` pattern late in a long test run than in a fresh process.
We could not reduce that one to a reproducible case, so it is not listed as a finding. As a precaution, V8 is
not used as the reference for `(?i:)` groups: `test/modifiers.test.js` instead checks that `(?i:p)` behaves
exactly like `p` with the `i` flag, which the spec guarantees.

## How it works

```
pattern ──parse.js──▶ syntax tree ──compile.js──▶ program ──vm.js──▶ match
           (ES2025 grammar + Annex B)    (split/jmp/save…)   (Pike VM)
```

- **`src/parse.js`** is a recursive-descent parser for the full ECMAScript 2025 grammar, with and without `u`.
  It resolves every character class, including case folding, into a set of code-point ranges at compile time,
  so matching never thinks about case.
- **`src/compile.js`** turns the tree into a small instruction set: `set` (test one character), `split`
  (try two paths, in priority order), `jmp`, `save` (record a capture position), `reset` (clear the
  captures of a loop body), `mark`/`check` (the empty-iteration rule), `assert` (`^ $ \b \B`), `look`
  (a lookaround, answered from a table) and `match`.
- **Lookarounds** follow Barrière and Pit-Claudel, *Linear Matching of JavaScript Regular Expressions*
  (PLDI 2024). Before matching, each lookaround gets one pass over the whole text that records, for every
  position, whether it holds there: a lookahead's body is compiled *backwards* and run from the end of the
  text, so "a match of the body starts here" becomes "the reversed body ends here"; a lookbehind runs forwards.
  Nested lookarounds are computed innermost first. During matching a lookaround is then a table lookup.
  Groups inside a positive lookaround are filled in after the match: the body is run once more, anchored where
  the winning path tested it (backwards for a lookbehind, which is how the spec defines lookbehind matching).
  The tables are cached per text, so a global loop, `split` or `matchAll` over the same text builds them once.
- **`src/vm.js`** is a Pike VM, the technique behind RE2 and Rust's `regex`. A backtracking engine follows one
  path at a time and may revisit the same (instruction, position) pair exponentially often. The Pike VM moves
  all paths forward together, one character at a time, keeping at most one thread per state, so each character
  costs at most one visit per state. Threads stay in the order a backtracking engine would try them, and the
  higher-priority thread wins when two meet, so captures come out exactly as in `RegExp`.
- **`src/charset.js`** holds character sets (sorted ranges, binary search), the spec's two case-canonicalisation
  algorithms, and `\d \s \w`. `src/casefold.js` is generated from Unicode's `CaseFolding.txt` by
  `scripts/gen-casefold.mjs`, and `src/emoji.js` from the emoji data files by `scripts/gen-emoji.mjs`.

### Why the answers match a backtracking engine

The spec defines matching as a backtracking search: at each choice (an alternative, one more loop pass or not)
it tries the options in a fixed order and returns the first complete path that succeeds. Order those paths
by priority; the spec's answer is the highest-priority successful path. The Pike VM finds the same path:

1. **Priority order is kept.** Following empty moves depth-first, the preferred side of each `split` first,
   lists the threads at a position in exactly the order backtracking would try them. Stepping over a
   character keeps the relative order. So the threads at every position are always sorted by priority.
2. **Merging loses nothing.** When two threads reach the same *state* at the same position, everything either
   can do from there is identical: same instructions, same remaining text, same lookaround answers. Only the
   captures differ, and the higher-priority thread's captures are the ones backtracking would report.
   Dropping the lower one never changes the answer. This is why the state must include *k* (see Decisions):
   without it, two threads that behave differently would be merged.
3. **The first match wins.** When the highest-priority live thread reaches `match`, every thread behind it
   has lower priority and is dropped, and the threads ahead of it continue, because they may still find a
   higher-priority match.

The linear bound follows from point 2: at each position each state is entered at most once, so the work is at
most (text length + 2) × (states + program size). `test/redos.test.js` checks that bound on every attack
and on 2,000 random patterns, and the differential tests check that the answers are identical.

## Decisions

- **JavaScript semantics, not RE2's.** Existing linear-time engines (RE2, re2js, Rust `regex`) have their own
  semantics: different capture rules in loops, no Annex B syntax, different case folding. A replacement for
  `RegExp` is only safe to drop in if every answer is the same, so the target is the ECMAScript spec, checked
  against V8.
- **The hard part: the empty-iteration rule in a Pike VM.** JavaScript fails any loop pass that consumes
  nothing. That makes the same instruction mean two different things: inside a pass that already consumed a
  character, or inside a pass that just started here. Treating them as one state (the classic Pike VM) gave
  wrong answers for patterns like `/(?:a*?)*/`; the 200,000-pattern run found 12. Syneto's state is
  (instruction, *k*), where *k* counts the enclosing loops whose pass started before the current position. A fresh
  outer pass implies fresh inner passes, so *k* is one number from 0 to the loop depth, and work per character
  stays bounded by program size × (loop depth + 1). *k* is carried along the thread, not recomputed, so each
  step costs O(1).
- **Refuse before pretending.** A pattern that is valid but unsupported is parsed in full first, so a real
  syntax error always reports the syntax error, and unsupported features are named in the message.
- **Measure work in steps.** The linear-time tests count VM steps against the bound
  `(n + 2) × (states + program size)`, which the VM guarantees, instead of timing anything.
- **The String methods come from the spec, not from us.** `replace`, `split` and the rest call the built-in
  generic algorithms on `RegExp.prototype`, which use only this object's `exec`, `flags` and `lastIndex`.
  That gives exact `$1`, `$<name>` and empty-match behaviour without writing it twice; no built-in regex
  matching runs.
- **Skip what cannot match.** When no attempt is alive, the VM jumps to the next place a match could start:
  `indexOf` for a literal prefix, or a first-character set. That made common searches 5 times faster.
- **Unicode properties.** `\p{…}` sets are built by testing every code point once against a one-character
  class with the runtime's own Unicode tables, then cached as Syneto's own range set. This uses the runtime as
  a Unicode database only: each test is a single fixed-size character check.

## How AI tools were used

This project was built with Claude Code (Anthropic's Claude) as a pair programmer. The human author chose the
idea and the Precision lane, and set the bar of exact JavaScript semantics. Claude wrote most of the code and
tests in conversation, ran the experiments and proposed the designs. The investigation of every differential-test
failure against the spec (which ones were Syneto's bugs and which were V8's) was done together, case by case.
Every part of the code is explained in comments and in this README, and the author can walk through any of it.

## Project layout

```
src/index.js         SynetoRegExp: the public API (RegExp-compatible)
src/parse.js         parser: pattern -> syntax tree
src/compile.js       compiler: syntax tree -> VM program, start hints, limits
src/vm.js            Pike VM matcher
src/charset.js       character sets, case folding, \d \s \w, Unicode properties
src/casefold.js      generated from Unicode 17 CaseFolding.txt
src/emoji.js         generated from Unicode 17 emoji sequence files (properties of strings for v)
src/errors.js        RegexError (a SyntaxError with a code)
bin/syneto.js        grep-style command-line tool
src/tools/           scanner, analyzer, profiler (built on the public API only)
bin/syneto-scan.js   ReDoS scanner for JS/TS projects
bin/syneto-profile.js  growth profiler with Markdown/JSON/CSV reports
docs/                attack demo and playground (the live site)
examples/attacks.js  the ReDoS patterns used by tests, benchmark and demo
bench/               redos.js (vs RegExp), speed.js (ordinary throughput)
test/                the suite; test/support has the random generators and the comparison harness
```

## What's next

- **Speed:** a lazily built DFA for the common case of "does it match, and where", with the Pike VM only for captures.
