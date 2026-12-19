// @ts-check
/**
 * Every error Steady throws for a bad pattern is a SyntaxError, so code written for
 * `new RegExp(...)` keeps working. The `code` says which kind it is:
 *   "syntax"      the pattern is not valid JavaScript regex syntax (the built-in RegExp rejects it too)
 *   "unsupported" valid syntax, but the feature cannot be matched in linear time (backreferences, lookaround)
 *   "too-large"   valid syntax, but over a size limit that keeps compile time and memory bounded
 */
export class RegexError extends SyntaxError {
  /**
   * @param {string} source @param {string} flags @param {string} reason
   * @param {"syntax" | "unsupported" | "too-large"} code
   */
  constructor(source, flags, reason, code) {
    super(`Invalid regular expression: /${source}/${flags}: ${reason}`);
    this.name = "SyntaxError";
    this.code = code;
    this.reason = reason;
  }
}
