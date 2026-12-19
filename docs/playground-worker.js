// Playground worker: runs Syneto and the ReDoS analysis off the main thread.
import { SynetoRegExp } from "../src/index.js";
import { analyze } from "../src/tools/analyze.js";

const MAX_MATCHES = 500;

self.onmessage = ({ data: { id, pattern, flags, text } }) => {
  const analysis = analyze(pattern, flags);
  try {
    // All matches, as matchAll would give them (g added for listing; the first one is what exec gives).
    const re = new SynetoRegExp(pattern, flags.includes("g") ? flags : flags + "g");
    const t0 = performance.now();
    const matches = [];
    let m;
    while ((m = re.exec(text)) && matches.length < MAX_MATCHES) {
      matches.push({ index: m.index, match: [...m], groups: m.groups ? { ...m.groups } : null });
      if (m[0] === "") re.lastIndex += re.unicode || re.unicodeSets ? (text.codePointAt(re.lastIndex) > 0xffff ? 2 : 1) : 1;
    }
    self.postMessage({ id, ok: true, ms: performance.now() - t0, steps: re.stats.steps, matches, capped: matches.length >= MAX_MATCHES, analysis });
  } catch (e) {
    self.postMessage({ id, ok: false, error: e.message, code: e.code ?? null, analysis });
  }
};
