// Runs one pattern through both the built-in RegExp and Syneto and describes any difference.
import { SynetoRegExp } from "../../src/index.js";

/** Everything observable about an exec result, as JSON. */
function describe(m, re) {
  if (m === null) return JSON.stringify({ null: true, lastIndex: re.lastIndex });
  return JSON.stringify({
    match: [...m],
    index: m.index,
    groups: m.groups === undefined ? "none" : { ...m.groups },
    indices: m.indices ? { list: [...m.indices], groups: m.indices.groups ? { ...m.indices.groups } : "none" } : "none",
    lastIndex: re.lastIndex,
  });
}

function attempt(fn) {
  try {
    return { value: fn() };
  } catch (error) {
    return { error };
  }
}

/**
 * Compares construction, exec (from several lastIndex values) and the String methods.
 * Returns null when everything agrees, or a string describing the first difference.
 * `outcome` is set to "match", "syntax" or "unsupported" for coverage counting.
 */
export function compare(pattern, flags, texts, outcome = {}) {
  const host = attempt(() => new RegExp(pattern, flags));
  const ours = attempt(() => new SynetoRegExp(pattern, flags));
  const where = `/${pattern}/${flags}`;
  if (host.error) {
    outcome.kind = "syntax";
    if (!ours.error) return `${where}: RegExp throws "${host.error.message}" but Syneto accepts it`;
    if (!(ours.error instanceof SyntaxError) || ours.error.code !== "syntax") {
      return `${where}: RegExp throws a syntax error but Syneto says "${ours.error.message}"`;
    }
    return null;
  }
  if (ours.error) {
    outcome.kind = "unsupported";
    if (ours.error.code === "unsupported" || ours.error.code === "too-large") return null;
    return `${where}: RegExp accepts it but Syneto throws "${ours.error.message}"`;
  }
  outcome.kind = "match";
  const h = host.value;
  const s = ours.value;
  if (h.source !== s.source) return `${where}: source ${JSON.stringify(h.source)} vs ${JSON.stringify(s.source)}`;
  if (h.flags !== s.flags) return `${where}: flags ${h.flags} vs ${s.flags}`;
  for (const text of texts) {
    if (/[uv]/.test(flags) && hostMatchesInsidePair(h, text)) {
      // V8 deviation: with u, the spec only has positions between code points, but V8 can report an
      // empty match between the two halves of a surrogate pair. Syneto must never do that.
      outcome.hostDeviation = (outcome.hostDeviation ?? 0) + 1;
      if (synetoMatchesInsidePair(s, text)) return `${where} on ${JSON.stringify(text)}: Syneto matched inside a surrogate pair`;
      continue;
    }
    const starts = h.global || h.sticky ? [0, 1, 3, text.length] : [0];
    for (const start of starts) {
      h.lastIndex = s.lastIndex = start;
      const a = describe(h.exec(text), h);
      const b = describe(s.exec(text), s);
      if (a !== b) return `${where} on ${JSON.stringify(text)} from lastIndex ${start}:\n  RegExp ${a}\n  Syneto ${b}`;
    }
    const methods = [
      ["replace", (re) => text.replace(re, "<$&|$1|$<n1>|$`>")],
      ["split", (re) => JSON.stringify(text.split(re, 5))],
      ["match", (re) => JSON.stringify(text.match(re))],
      ["search", (re) => text.search(re)],
    ];
    if (h.global) methods.push(["matchAll", (re) => JSON.stringify([...text.matchAll(re)].map((m) => [...m, m.index]))]);
    for (const [name, fn] of methods) {
      h.lastIndex = s.lastIndex = 0;
      const a = attempt(() => fn(h));
      const b = attempt(() => fn(s));
      const show = (x) => (x.error ? `throws ${x.error.message}` : String(x.value));
      if (show(a) !== show(b)) return `${where} ${name} on ${JSON.stringify(text)}:\n  RegExp ${show(a)}\n  Syneto ${show(b)}`;
    }
  }
  return null;
}

const insidePair = (text, i) => i > 0 && i < text.length && /[\ud800-\udbff]/.test(text[i - 1]) && /[\udc00-\udfff]/.test(text[i]);

/** Does any match (or the lastIndex after it) land between the halves of a surrogate pair? */
function matchesInsidePair(re, text, flagsWithG) {
  const g = new re.constructor(re, flagsWithG);
  for (let start = 0; start <= text.length; start++) {
    g.lastIndex = start;
    const m = g.exec(text);
    if (m && (insidePair(text, m.index) || insidePair(text, g.lastIndex))) return true;
  }
  return false;
}
export function hostMatchesInsidePair(re, text) {
  return matchesInsidePair(re, text, re.flags.replace("y", "").replace("g", "") + "g");
}
function synetoMatchesInsidePair(re, text) {
  return matchesInsidePair(re, text, re.flags.replace("y", "").replace("g", "") + "g");
}
