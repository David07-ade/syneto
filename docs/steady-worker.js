// Runs Steady off the main thread, so the page stays responsive whatever the input.
import { SteadyRegExp } from "../src/index.js";

self.onmessage = ({ data: { pattern, flags, text } }) => {
  try {
    const re = new SteadyRegExp(pattern, flags);
    const t0 = performance.now();
    const m = re.exec(text);
    const ms = performance.now() - t0;
    self.postMessage({ ok: true, ms, steps: re.stats.steps, result: m && { match: [...m], index: m.index, groups: m.groups ? { ...m.groups } : null } });
  } catch (e) {
    self.postMessage({ ok: false, error: e.message, code: e.code ?? null });
  }
};
