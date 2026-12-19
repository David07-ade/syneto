// Worker thread for native-node.js: runs one built-in RegExp exec per message and reports the time.
import { parentPort } from "node:worker_threads";

parentPort?.on("message", ({ pattern, flags, text }) => {
  const re = new RegExp(pattern, flags);
  const t0 = performance.now();
  re.exec(text);
  parentPort?.postMessage(performance.now() - t0);
});
