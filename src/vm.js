// @ts-check
// The matcher: a Pike VM (Rob Pike's technique, as described by Russ Cox and used by RE2).
//
// A backtracking engine tries one path at a time and can retry the same (instruction, position)
// pair an exponential number of times. The Pike VM instead moves every live path forward one
// character together, and keeps at most one thread per instruction at each position. So each
// character costs at most one visit per instruction: time is O(text length × program size),
// whatever the pattern and whatever the text.
//
// Threads are kept in priority order (the order a backtracking engine would try them), and when
// two paths reach the same state at the same position, the higher-priority one wins. That is
// what makes the captured groups identical to the built-in RegExp's, not just the yes/no answer.
//
// One JavaScript rule needs more than the instruction to define a state. A loop pass that consumes
// nothing fails (so (?:a*?)* cannot spin), and inside a loop body the same instruction can be reached
// by a pass that has already consumed a character and by a fresh pass that started at this position.
// Those behave differently, so the state is (instruction, k), where k counts the enclosing loops,
// outermost first, whose current pass started before this position. A fresh outer pass means every
// inner pass is fresh too, so k is a single number from 0 to the loop depth: the work per position
// is still bounded, by the program size times (loop depth + 1).
//
// The same machine also runs backwards (reading the character before the position, for lookbehind
// captures) and in "scan" mode: starting an attempt at every position and recording, for each
// position, whether a match ends there. Scan mode is how a lookaround is answered for the whole
// text in one pass (see compile.js).

/**
 * @typedef {import("./compile.js").Inst} Inst
 * @typedef {import("./compile.js").Program} Program
 * @typedef {{ steps: number }} Stats
 * @typedef {{
 *   slotCount: number, unicode: boolean, sticky?: boolean, backward?: boolean,
 *   tables?: Uint8Array[], scan?: Uint8Array, stats?: Stats }} Options
 *   tables: one per lookaround id, tables[id][p] = 1 if the lookaround's body matches at p.
 *   scan: scan mode; receives scan[p] = 1 for every position p where a match ends.
 */

const isLineTerminator = (/** @type {number} */ c) => c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;

/** A list of threads: parallel arrays, at most one entry per instruction. */
class ThreadList {
  /** @param {number} size */
  constructor(size) {
    this.pc = new Int32Array(size);
    /** @type {Int32Array[]} */
    this.slots = new Array(size);
    this.length = 0;
  }
}

/**
 * Find the leftmost match starting at or after `start` (only at `start` if sticky); backwards,
 * at or before. Returns the slot array (positions, -1 for unset), or null if there is no match.
 * In scan mode, fills options.scan and returns null.
 * options.stats.steps is incremented by the number of state visits, for the linear-time tests.
 * @param {Program} program from compile() @param {string} input @param {number} start @param {Options} options
 */
export function run(program, input, start, options) {
  const { prog, loops, offset } = program;
  const { slotCount, unicode, backward = false, tables = [], scan, stats } = options;
  const sticky = Boolean(options.sticky);
  // Skipping ahead is for forward searches only; backward runs are always sticky.
  const first = backward || scan ? null : program.first;
  const prefix = backward || scan ? "" : program.prefix;
  const len = input.length;
  // Working memory is allocated once per program and reused: the generation counter keeps growing
  // across calls, so stale marks from an earlier call never equal the current generation.
  const scratch = (program.scratch ??= {
    visited: new Int32Array(offset[prog.length]).fill(-1),
    queued: new Int32Array(prog.length).fill(-1),
    generation: 0,
    lists: [new ThreadList(prog.length), new ThreadList(prog.length)],
  });
  if (scratch.generation > 0x3fffffff) {
    scratch.visited.fill(-1);
    scratch.queued.fill(-1);
    scratch.generation = 0;
  }
  const { visited, queued } = scratch;
  let generation = scratch.generation;
  let steps = 0;
  let [clist, nlist] = scratch.lists;
  clist.length = nlist.length = 0;
  const empty = new Int32Array(slotCount).fill(-1);
  /** @type {number[]} explicit stack, so deep patterns cannot overflow the call stack */
  const stackPc = [];
  /** @type {Int32Array[]} */
  const stackSlots = [];
  /** @type {number[]} */
  const stackK = [];

  /**
   * Follow every instruction that consumes nothing (jumps, splits, saves, assertions) from pc at
   * position pos, and add the threads that end on a character test or a match to `list`,
   * in priority order. Each instruction is entered at most once per position.
   * k is the state's loop count described above. It never needs recomputing from the slots: moving
   * to another instruction keeps k, capped at that instruction's loop depth, because entering a loop
   * pass makes it fresh and leaving loops drops them from the count.
   * @param {ThreadList} list @param {number} pc0 @param {Int32Array} slots0 @param {number} pos @param {number} k0
   */
  const addThread = (list, pc0, slots0, pos, k0) => {
    stackPc.push(pc0);
    stackSlots.push(slots0);
    stackK.push(k0);
    while (stackPc.length) {
      let pc = /** @type {number} */ (stackPc.pop());
      let slots = /** @type {Int32Array} */ (stackSlots.pop());
      let k = /** @type {number} */ (stackK.pop());
      for (;;) {
        if (k > loops[pc].length) k = loops[pc].length;
        if (visited[offset[pc] + k] === generation) break;
        visited[offset[pc] + k] = generation;
        steps++;
        const inst = prog[pc];
        if (inst.op === "jmp") {
          pc = inst.x;
        } else if (inst.op === "split") {
          stackPc.push(inst.y); // lower priority: explored after everything reachable from x
          stackSlots.push(slots);
          stackK.push(k);
          pc = inst.x;
        } else if (inst.op === "save" || inst.op === "mark") {
          slots = slots.slice(); // copy on write: other threads share the old array
          slots[inst.slot] = pos;
          pc++;
        } else if (inst.op === "reset") {
          slots = slots.slice();
          slots.fill(-1, inst.from, inst.to + 1);
          slots.fill(-1, inst.lookFrom, inst.lookTo + 1);
          pc++;
        } else if (inst.op === "look") {
          if ((tables[inst.id][pos] === 1) === inst.negative) break;
          if (inst.slot >= 0) {
            slots = slots.slice();
            slots[inst.slot] = pos; // where this lookaround held, so its groups can be filled in later
          }
          pc++;
        } else if (inst.op === "check") {
          if (slots[inst.slot] === pos) break; // this loop iteration matched nothing: dead end
          pc++;
        } else if (inst.op === "assert") {
          if (!assertion(inst.node, input, pos)) break;
          pc++;
        } else if (scan && inst.op === "match") {
          scan[pos] = 1;
          break;
        } else {
          // "set" or "match": stops here until the next character (or ends the search). After a
          // character is consumed no loop pass is fresh any more, so k no longer matters and the
          // first (highest-priority) thread at this instruction is the only one worth keeping.
          if (queued[pc] === generation) break;
          queued[pc] = generation;
          list.pc[list.length] = pc;
          list.slots[list.length++] = slots;
          break;
        }
      }
    }
  };

  /** The next position at or after p where a match could start, or -1. Skipping text is safe
   * only while no thread is alive, and only for patterns that cannot match the empty string. */
  const candidate = (/** @type {number} */ p) => {
    if (!first) return p;
    if (prefix) return input.indexOf(prefix, p);
    while (p < len) {
      const c = unicode ? /** @type {number} */ (input.codePointAt(p)) : input.charCodeAt(p);
      if (first.has(c)) return p;
      p += c > 0xffff ? 2 : 1;
    }
    return -1;
  };
  const canStart = (/** @type {number} */ p) => !first || (p < len && first.has(unicode ? /** @type {number} */ (input.codePointAt(p)) : input.charCodeAt(p)));

  /** @type {Int32Array | null} */
  let matched = null;
  let pos = sticky ? start : candidate(start);
  if (pos < 0 || (sticky && !canStart(pos))) {
    if (stats) stats.steps += steps;
    scratch.generation = generation;
    return null;
  }
  generation++;
  addThread(clist, 0, empty, pos, 0);
  for (;;) {
    const c = backward ? charBefore(input, pos, unicode) : pos < len ? (unicode ? /** @type {number} */ (input.codePointAt(pos)) : input.charCodeAt(pos)) : -1;
    const width = c > 0xffff ? 2 : 1;
    const next = backward ? pos - width : pos + width;
    generation++;
    nlist.length = 0;
    for (let i = 0; i < clist.length; i++) {
      const pc = clist.pc[i];
      const inst = prog[pc];
      steps++;
      if (inst.op === "match") {
        matched = clist.slots[i];
        break; // every thread after this one has lower priority, so none of them can win
      }
      if (c >= 0 && /** @type {{ set: import("./charset.js").CharSet }} */ (inst).set.has(c)) {
        addThread(nlist, pc + 1, clist.slots[i], next, loops[pc + 1].length); // every pass has now consumed
      }
    }
    if (backward ? pos <= 0 : pos >= len) break;
    // Not anchored: a new attempt starts at the next position, with the lowest priority.
    if (!matched && !sticky && canStart(next)) addThread(nlist, 0, empty, next, 0);
    if (nlist.length === 0) {
      if (matched || sticky) break;
      if (scan) {
        // Nothing alive and nothing can start here: move on; the next attempt starts next round.
        [clist, nlist] = [nlist, clist];
        pos = next;
        continue;
      }
      // Nothing alive: jump to the next place a match could start.
      const p = candidate(next);
      if (p < 0) break;
      generation++;
      clist.length = 0;
      addThread(clist, 0, empty, p, 0);
      pos = p;
      continue;
    }
    [clist, nlist] = [nlist, clist];
    pos = next;
  }
  if (stats) stats.steps += steps;
  scratch.generation = generation;
  for (const list of scratch.lists) list.slots.fill(/** @type {any} */ (undefined), 0, list.length); // let captured arrays be freed
  return matched;
}

/** The character that ends at pos (a whole code point in unicode mode), or -1 at the start. */
function charBefore(/** @type {string} */ input, /** @type {number} */ pos, /** @type {boolean} */ unicode) {
  if (pos <= 0) return -1;
  const c = input.charCodeAt(pos - 1);
  if (unicode && c >= 0xdc00 && c <= 0xdfff && pos >= 2) {
    const h = input.charCodeAt(pos - 2);
    if (h >= 0xd800 && h <= 0xdbff) return 0x10000 + ((h - 0xd800) << 10) + (c - 0xdc00);
  }
  return c;
}

/**
 * @param {import("./parse.js").Node} node an "assert" node
 * @param {string} input @param {number} pos
 */
function assertion(node, input, pos) {
  if (node.type !== "assert") return false;
  if (node.kind === "start") return pos === 0 || (node.multiline && isLineTerminator(input.charCodeAt(pos - 1)));
  if (node.kind === "end") return pos === input.length || (node.multiline && isLineTerminator(input.charCodeAt(pos)));
  if (node.kind !== "word" && node.kind !== "notword") return false;
  const before = pos > 0 && node.word.has(input.charCodeAt(pos - 1));
  const after = pos < input.length && node.word.has(input.charCodeAt(pos));
  return (before !== after) === (node.kind === "word");
}
