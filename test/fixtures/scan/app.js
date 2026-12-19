// A small app with some risky and some safe regexes, for the scanner tests.
export function isName(s) {
  return /^(\w+\s?)*$/.test(s); // exponential: nested loops
}
export const trimEnd = (s) => s.replace(/\s+$/, ""); // quadratic: unanchored search
export const ratio = (a, b) => a / b / 2; // division, not a regex
const DATE = /(\d{4})-(\d\d)-(\d\d)/; // safe
const msg = "this /(a+)+$/ is inside a string";
// and this /(a+)+$/ is inside a comment
export const email = new RegExp("^([a-zA-Z0-9])(([\\-.]|[_]+)?([a-zA-Z0-9]+))*(@){1}[a-z0-9]+[.]{1}(([a-z]{2,3})|([a-z]{2,3}[.]{1}[a-z]{2,3}))$");
export const safeLoop = /^(?:a+b)*$/;
export const back = /(a)\1/;
