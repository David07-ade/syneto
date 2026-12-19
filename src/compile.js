// @ts-check
// Compiler: syntax tree -> flat programs for the Pike VM in vm.js.
//
// Slots hold positions. Slots 2k and 2k+1 are the start and end of group k (group 0 is the whole
// match). Then one slot per lookaround, recording where the winning path last tested it (so its
// captures can be filled in after the match). Then one "mark" slot per loop whose body can match
// the empty string.
//
// A pattern compiles to one main program, plus two small programs per lookaround:
//   exist    answers "does the lookaround hold at position p?" for every p in one pass over the
//            text. A lookahead's body is compiled backwards and run from the end of the text to the
//            start; a lookbehind's body is compiled forwards and run from the start. (After
//            Barrière and Pit-Claudel, "Linear Matching of JavaScript Regular Expressions", PLDI 2024.)
//   capture  only for a positive lookaround that contains groups: the body run once, anchored where
//            the winning path tested it, to get the groups' values. A lookbehind runs backwards,
//            which is exactly how the spec defines lookbehind matching.
import { RegexError } from "./errors.js";
import { CharSet } from "./charset.js";

/** Program size limit (all programs together). Matching time is proportional to text length times program size. */
export const MAX_PROGRAM = 50000;
/** VM state limit (instructions times loop depth, see vm.js): the other factor in matching time. */
export const MAX_STATES = 200000;

/**
 * @typedef {import("./parse.js").Node} Node
 * @typedef {Extract<Node, { type: "look" }>} LookNode
 * @typedef {{ op: "set", set: CharSet }
 *   | { op: "split", x: number, y: number }
 *   | { op: "jmp", x: number }
 *   | { op: "save", slot: number }
 *   | { op: "reset", from: number, to: number, lookFrom: number, lookTo: number }
 *   | { op: "mark", slot: number }
 *   | { op: "check", slot: number }
 *   | { op: "assert", node: Node }
 *   | { op: "look", id: number, negative: boolean, slot: number }
 *   | { op: "match" }} Inst
 *   split: try x first, then y (that order is what makes the result match a backtracking engine).
 *   reset: clear the capture slots of a loop body, because JavaScript forgets a group's capture at each
 *          new loop iteration; the lookaround slots in the body go with them.
 *   mark/check: remember where a loop iteration began; an iteration that consumed nothing fails, as in the spec.
 *   look: a lookaround, answered from its precomputed table; slot >= 0 records the position tested.
 *
 * @typedef {{ prog: Inst[], loops: number[][], offset: Int32Array,
 *   first: CharSet | null, prefix: string, scratch?: any }} Program
 *   loops[pc]: mark slots of the empty-checked loops whose body contains pc, outermost first (see vm.js).
 *   offset: where each instruction's visited states start; offset[prog.length] is the state count.
 *   first/prefix: start hints for skipping text (main program only).
 *
 * @typedef {{ id: number, ahead: boolean, negative: boolean, slot: number, exist: Program,
 *   capture: Program | null, firstGroup: number, lastGroup: number, firstLook: number, lastLook: number }} Look
 */

/** Can this node match without consuming a character? */
function nullable(/** @type {Node} */ n) {
  switch (n.type) {
    case "set": return false;
    case "seq": return n.items.every(nullable);
    case "alt": return n.alts.some(nullable);
    case "group": return nullable(n.body);
    case "repeat": return n.min === 0 || nullable(n.body);
    default: return true;
  }
}

/** Every lookaround node in the tree, indexed by id (ids are assigned in pattern order). */
function lookNodes(/** @type {Node} */ ast) {
  /** @type {LookNode[]} */
  const found = [];
  const walk = (/** @type {Node} */ n) => {
    if (n.type === "look") {
      found[n.id] = n;
      walk(n.body);
    } else if (n.type === "seq") n.items.forEach(walk);
    else if (n.type === "alt") n.alts.forEach(walk);
    else if (n.type === "group" || n.type === "repeat") walk(n.body);
  };
  walk(ast);
  return found;
}

/**
 * @param {Node} ast @param {number} groupCount @param {number} lookCount
 * @param {string} source @param {string} flags for error messages
 */
export function compile(ast, groupCount, lookCount, source, flags) {
  const lookBase = 2 * (groupCount + 1);
  let slots = lookBase + lookCount;
  let total = 0;
  const tooLarge = (/** @type {string} */ why) => new RegexError(source, flags, why, "too-large");

  /**
   * @param {Node} root
   * @param {{ backward: boolean, captures: boolean, main: boolean }} mode
   *   backward: the program reads the text right to left, so sequences are compiled in reverse;
   *   captures: emit saves and resets (exist programs only need yes or no);
   *   main: the whole-match program, which records group 0.
   * @returns {Program}
   */
  const program = (root, mode) => {
    /** @type {Inst[]} */
    const prog = [];
    /** @type {number[][]} */
    const loops = [];
    /** @type {number[]} */
    let enclosing = [];

    /** @param {Inst} inst */
    const emit = (inst) => {
      if (++total > MAX_PROGRAM) throw tooLarge(`pattern compiles to more than ${MAX_PROGRAM} instructions`);
      prog.push(inst);
      loops.push(enclosing);
      return prog.length - 1;
    };

    /** @param {Node} n */
    const gen = (n) => {
      switch (n.type) {
        case "set": emit({ op: "set", set: n.set }); break;
        case "empty": break;
        case "assert": emit({ op: "assert", node: n }); break;
        case "look":
          emit({ op: "look", id: n.id, negative: n.negative, slot: mode.captures && !n.negative ? lookBase + n.id : -1 });
          break;
        case "seq": (mode.backward ? [...n.items].reverse() : n.items).forEach(gen); break;
        case "alt": {
          /** @type {number[]} */
          const jumps = [];
          n.alts.forEach((alt, i) => {
            if (i === n.alts.length - 1) return gen(alt);
            const split = emit({ op: "split", x: prog.length + 1, y: -1 });
            gen(alt);
            jumps.push(emit({ op: "jmp", x: -1 }));
            /** @type {{ y: number }} */ (prog[split]).y = prog.length;
          });
          for (const j of jumps) /** @type {{ x: number }} */ (prog[j]).x = prog.length;
          break;
        }
        case "group":
          if (n.index === null || !mode.captures) gen(n.body);
          else {
            // Reading backwards, a group's end position is reached before its start.
            emit({ op: "save", slot: 2 * n.index + (mode.backward ? 1 : 0) });
            gen(n.body);
            emit({ op: "save", slot: 2 * n.index + (mode.backward ? 0 : 1) });
          }
          break;
        case "repeat": repeat(n); break;
      }
    };

    /** @param {Extract<Node, { type: "repeat" }>} n */
    const repeat = (n) => {
      const clears = mode.captures && (n.lastGroup >= n.firstGroup || n.lastLook >= n.firstLook);
      const iteration = () => {
        if (clears) {
          emit({
            op: "reset", from: 2 * n.firstGroup, to: 2 * n.lastGroup + 1,
            lookFrom: lookBase + n.firstLook, lookTo: lookBase + n.lastLook,
          });
        }
        gen(n.body);
      };
      for (let i = 0; i < n.min; i++) iteration();
      if (n.max === n.min) return;
      // Optional iterations. Only these get the empty check: the spec applies it once min is reached.
      const mark = nullable(n.body) ? slots++ : -1;
      const optional = () => {
        const split = emit({ op: "split", x: -1, y: -1 });
        const body = prog.length;
        if (mark >= 0) {
          emit({ op: "mark", slot: mark });
          enclosing = [...enclosing, mark];
        }
        iteration();
        if (mark >= 0) {
          emit({ op: "check", slot: mark });
          enclosing = enclosing.slice(0, -1);
        }
        return { split, body };
      };
      /** @type {Array<{ split: number, body: number }>} */
      const exits = [];
      if (n.max === Infinity) {
        const loop = optional();
        emit({ op: "jmp", x: loop.split });
        exits.push(loop);
      } else {
        for (let i = n.min; i < n.max; i++) exits.push(optional());
      }
      const end = prog.length;
      for (const { split, body } of exits) {
        const s = /** @type {{ x: number, y: number }} */ (prog[split]);
        [s.x, s.y] = n.greedy ? [body, end] : [end, body];
      }
    };

    if (mode.main) emit({ op: "save", slot: 0 });
    gen(root);
    if (mode.main) emit({ op: "save", slot: 1 });
    emit({ op: "match" });
    // Visited-state layout for the VM: instruction pc owns loops[pc].length + 1 entries starting at offset[pc].
    const offset = new Int32Array(prog.length + 1);
    for (let pc = 0; pc < prog.length; pc++) offset[pc + 1] = offset[pc] + loops[pc].length + 1;
    if (offset[prog.length] > MAX_STATES) {
      throw tooLarge(`pattern needs more than ${MAX_STATES} matcher states (loops nested too deeply)`);
    }
    const hints = mode.main ? startHints(prog) : { first: null, prefix: "" };
    return { prog, loops, offset, ...hints };
  };

  const main = program(ast, { backward: false, captures: true, main: true });
  /** @type {Look[]} */
  const looks = lookNodes(ast).map((n) => ({
    id: n.id,
    ahead: n.ahead,
    negative: n.negative,
    slot: n.negative ? -1 : lookBase + n.id,
    exist: program(n.body, { backward: n.ahead, captures: false, main: false }),
    capture: !n.negative && (n.lastGroup >= n.firstGroup || n.lastLook >= n.firstLook)
      ? program(n.body, { backward: !n.ahead, captures: true, main: false })
      : null,
    firstGroup: n.firstGroup,
    lastGroup: n.lastGroup,
    firstLook: n.firstLook,
    lastLook: n.lastLook,
  }));
  return { main, looks, slots, lookBase };
}

/**
 * What a match must start with, so the VM can skip text where no match can begin:
 *   first   every character a match can start with (null if a match can be empty: no skipping)
 *   prefix  a literal string every match starts with, found with indexOf ("" if none)
 * Both over-approximate: assertions and lookarounds are treated as always true, which can only add candidates.
 * @param {Inst[]} prog
 */
function startHints(prog) {
  /** @type {CharSet[]} */
  const sets = [];
  const seen = new Set();
  const stack = [0];
  while (stack.length) {
    const pc = /** @type {number} */ (stack.pop());
    if (seen.has(pc)) continue;
    seen.add(pc);
    const inst = prog[pc];
    if (inst.op === "match") return { first: null, prefix: "" };
    if (inst.op === "set") sets.push(inst.set);
    else if (inst.op === "jmp") stack.push(inst.x);
    else if (inst.op === "split") stack.push(inst.x, inst.y);
    else stack.push(pc + 1);
  }
  const first = sets.reduce((a, b) => a.union(b), new CharSet([]));
  // A literal prefix: straight-line single-character tests from the start (BMP, not surrogates).
  let prefix = "";
  for (let pc = 0; pc < prog.length; pc++) {
    const inst = prog[pc];
    if (inst.op === "save") continue;
    if (inst.op !== "set" || inst.set.r.length !== 2 || inst.set.r[0] !== inst.set.r[1]) break;
    const c = inst.set.r[0];
    if (c > 0xffff || (c >= 0xd800 && c <= 0xdfff)) break;
    prefix += String.fromCharCode(c);
  }
  return { first, prefix };
}
