// How long the built-in RegExp and Syneto take on each attack in examples/attacks.js.
// RegExp runs in a worker thread that is stopped after a time limit, because on these inputs it
// can run for longer than the age of the universe. Run: node bench/redos.js
import { Worker } from "node:worker_threads";
import { SynetoRegExp } from "../src/index.js";
import { ATTACKS } from "../examples/attacks.js";

const LIMIT_MS = Number(process.env.LIMIT_MS ?? 5000);

/** Time RegExp in a worker; resolves to milliseconds, or Infinity if it hit the limit. */
function timeBuiltin(pattern, flags, text) {
  return new Promise((resolve) => {
    const worker = new Worker(
      `const { parentPort, workerData: d } = require("node:worker_threads");
       const re = new RegExp(d.pattern, d.flags);
       const t0 = performance.now(); re.exec(d.text); parentPort.postMessage(performance.now() - t0);`,
      { eval: true, workerData: { pattern, flags, text } },
    );
    const timer = setTimeout(() => {
      worker.terminate();
      resolve(Infinity);
    }, LIMIT_MS);
    worker.once("message", (ms) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(ms);
    });
  });
}

function timeSyneto(pattern, flags, text) {
  const re = new SynetoRegExp(pattern, flags);
  const t0 = performance.now();
  re.exec(text);
  return performance.now() - t0;
}

const fmt = (ms) => (ms === Infinity ? `> ${LIMIT_MS / 1000} s (stopped)` : ms < 1 ? "< 1 ms" : `${Math.round(ms).toLocaleString("en")} ms`);

const rows = [];
for (const a of ATTACKS) {
  const n = a.growth === "exponential" ? 40 : 100_000;
  const text = a.attack(n);
  const builtin = await timeBuiltin(a.pattern, a.flags, text);
  const syneto = timeSyneto(a.pattern, a.flags, text);
  rows.push(`| ${a.name} | \`${a.pattern.length > 40 ? a.pattern.slice(0, 37) + "..." : a.pattern}\` | ${text.length.toLocaleString("en")} | ${fmt(builtin)} | ${fmt(syneto)} |`);
  console.error(`${a.name}: RegExp ${fmt(builtin)}, Syneto ${fmt(syneto)}`);
}
console.log(`| Attack | Pattern | Text length | RegExp (V8 ${process.versions.v8}) | Syneto |`);
console.log("|---|---|---|---|---|");
console.log(rows.join("\n"));
