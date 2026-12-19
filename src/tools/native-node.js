// @ts-check
// Times the built-in RegExp in a Node worker thread, so that a runaway match can be stopped.
// (Inside one thread there is no way to interrupt RegExp.prototype.exec.)
import { Worker } from "node:worker_threads";

const WORKER = new URL("./native-worker.js", import.meta.url);

/**
 * A runner for profile(): one worker, reused while it answers, replaced after a timeout.
 * Call close() when done, or the worker keeps the process alive.
 */
export function nodeNativeRunner() {
  /** @type {Worker | null} */
  let worker = null;
  /** @type {import("./profile.js").NativeRunner} */
  const run = (pattern, flags, text, timeoutMs) =>
    new Promise((resolve) => {
      worker ??= new Worker(WORKER);
      const w = worker;
      const timer = setTimeout(() => {
        w.removeAllListeners("message");
        w.terminate();
        worker = null;
        resolve(null);
      }, timeoutMs);
      w.once("message", (ms) => {
        clearTimeout(timer);
        resolve(ms);
      });
      w.postMessage({ pattern, flags, text });
    });
  return {
    run,
    close: () => {
      worker?.terminate();
      worker = null;
    },
  };
}
