// Throughput on ordinary (non-attack) work: one megabyte of text, a few common patterns.
// Run: node bench/speed.js
import { SynetoRegExp } from "../src/index.js";

const text = ("The quick brown fox jumps over the lazy dog. Contact: someone@example.com, 2026-12-19. ").repeat(12_000);
const cases = [
  ["literal word", "lazy", "g"],
  ["email", "[\\w.+-]+@[\\w-]+\\.[\\w.]+", "g"],
  ["date with groups", "(\\d{4})-(\\d\\d)-(\\d\\d)", "g"],
  ["case-insensitive", "QUICK\\s+BROWN", "gi"],
  ["no match", "zebra\\d", "g"],
  ["anchored", "^The", ""],
];
console.log(`text: ${(text.length / 1e6).toFixed(2)} MB`);
for (const [name, pattern, flags] of cases) {
  const ours = new SynetoRegExp(pattern, flags);
  const host = new RegExp(pattern, flags);
  const time = (re) => {
    const t0 = performance.now();
    const n = (text.match(re) ?? []).length;
    return [performance.now() - t0, n];
  };
  const [ms, n] = time(ours);
  const [hms, hn] = time(host);
  console.log(`${name.padEnd(18)} syneto ${ms.toFixed(0).padStart(6)} ms  RegExp ${hms.toFixed(1).padStart(6)} ms  matches ${n}${n === hn ? "" : " MISMATCH " + hn}`);
}
