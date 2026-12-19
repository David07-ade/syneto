// @ts-check
// Compiler: syntax tree -> a flat program for the Pike VM in vm.js.
//
// Slots hold positions. Slots 2k and 2k+1 are the start and end of group k (group 0 is the whole
// match). After those come one "mark" slot per loop whose body can match the empty string.
import { RegexError } from "./errors.js";
import { CharSet } from "./charset.js";

/** Program size limit. Matching time is proportional to text length times program size. */
export const MAX_PROGRAM = 50000;
/** VM state limit (instructions times loop depth, see vm.js): the other factor in matching time. */
export const MAX_STATES = 200000;

/**
 * @typedef {import("./parse.js").Node} Node
 * @typedef {import("./charset.js").CharSet} CharSet
 * @typedef {{ op: "set", set: CharSet }
 *   | { op: "split", x: number, y: number }
 *   | { op: "jmp", x: number }
 *   | { op: "save", slot: number }
 *   | { op: "reset", from: number, to: number }
 *   | { op: "mark", slot: number }
 *   | { op: "check", slot: number }
 *   | { op: "assert", node: Node }
 *   | { op: "match" }} Inst
 *   split: try x first, then y (that order is what makes the result match a backtracking engine).
 *   reset: clear slots from..to, because JavaScript forgets a group's capture at each new loop iteration.
 *   mark/check: remember where a loop iteration began; an iteration that consumed nothing fails, as in the spec.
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

/**
 * @param {Node} ast @param {number} groupCount
 * @param {string} source @param {string} flags for error messages
 */
export function compile(ast, groupCount, source, flags) {
  /** @type {Inst[]} */
  const prog = [];
  let slots = 2 * (groupCount + 1);
  /**
   * For each instruction, the mark slots of the empty-checked loops whose body contains it,
   * outermost first. The VM needs these to tell "this loop pass has consumed a character" apart
   * from "this pass started here", which are different states at the same instruction.
   * @type {number[][]}
   */
  const loops = [];
  /** @type {number[]} */
  let enclosing = [];

  /** @param {Inst} inst */
  const emit = (inst) => {
    if (prog.length >= MAX_PROGRAM) {
      throw new RegexError(source, flags, `pattern compiles to more than ${MAX_PROGRAM} instructions`, "too-large");
    }
    prog.push(inst);
    loops.push(enclosing);
    return prog.length - 1;
  };

  /** @param {Node} n */
  const gen = (n) => {
    switch (n.type) {
      case "set": emit({ op: "set", set: n.set }); break;
      case "empty": break;
      case "look": break; // never reached: the parser rejects lookaround
      case "assert": emit({ op: "assert", node: n }); break;
      case "seq": n.items.forEach(gen); break;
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
        if (n.index === null) gen(n.body);
        else {
          emit({ op: "save", slot: 2 * n.index });
          gen(n.body);
          emit({ op: "save", slot: 2 * n.index + 1 });
        }
        break;
      case "repeat": repeat(n); break;
    }
  };

  /** @param {Extract<Node, { type: "repeat" }>} n */
  const repeat = (n) => {
    const hasGroups = n.lastGroup >= n.firstGroup;
    const iteration = () => {
      if (hasGroups) emit({ op: "reset", from: 2 * n.firstGroup, to: 2 * n.lastGroup + 1 });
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

  emit({ op: "save", slot: 0 });
  gen(ast);
  emit({ op: "save", slot: 1 });
  emit({ op: "match" });
  // Visited-state layout for the VM: instruction pc owns loops[pc].length + 1 entries starting at offset[pc].
  const offset = new Int32Array(prog.length + 1);
  for (let pc = 0; pc < prog.length; pc++) offset[pc + 1] = offset[pc] + loops[pc].length + 1;
  if (offset[prog.length] > MAX_STATES) {
    throw new RegexError(source, flags, `pattern needs more than ${MAX_STATES} matcher states (loops nested too deeply)`, "too-large");
  }
  return { prog, slots, loops, offset, ...startHints(prog) };
}

/**
 * What a match must start with, so the VM can skip text where no match can begin:
 *   first   every character a match can start with (null if a match can be empty: no skipping)
 *   prefix  a literal string every match starts with, found with indexOf ("" if none)
 * Both over-approximate: assertions are treated as always true, which can only add candidates.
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
