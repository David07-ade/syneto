// Regex denial-of-service (ReDoS) patterns with the inputs that make backtracking engines hang.
// Used by the tests, the benchmark (bench/redos.js) and the browser demo (docs/).
// `attack(n)` builds a hostile text of length about n.

export const ATTACKS = [
  {
    name: "Nested quantifier",
    source: "OWASP ReDoS examples; the textbook exponential case",
    pattern: "^(a+)+$",
    flags: "",
    attack: (n) => "a".repeat(n) + "!",
    growth: "exponential",
  },
  {
    name: "Overlapping alternation",
    source: "OWASP ReDoS examples",
    pattern: "^(a|aa)+$",
    flags: "",
    attack: (n) => "a".repeat(n) + "!",
    growth: "exponential",
  },
  {
    name: "Name validation",
    source: "OWASP ReDoS examples: ^(\\w+\\s?)*$",
    pattern: "^(\\w+\\s?)*$",
    flags: "",
    attack: (n) => "a".repeat(n) + "!",
    growth: "exponential",
  },
  {
    name: "Email validation",
    source: "OWASP ReDoS examples (a published email validator)",
    pattern:
      "^([a-zA-Z0-9])(([\\-.]|[_]+)?([a-zA-Z0-9]+))*(@){1}[a-z0-9]+[.]{1}(([a-z]{2,3})|([a-z]{2,3}[.]{1}[a-z]{2,3}))$",
    flags: "",
    attack: (n) => "a".repeat(n) + "!",
    growth: "exponential",
  },
  {
    name: "Java class name",
    source: "OWASP ReDoS examples",
    pattern: "^(([a-z])+.)+[A-Z]([a-z])+$",
    flags: "",
    attack: (n) => "a".repeat(n) + "!",
    growth: "exponential",
  },
  {
    name: "Stack Overflow outage, July 2016",
    source: "stackstatus.tumblr.com post-mortem: trimming whitespace from a post with 20,000 spaces",
    pattern: "^[\\s\\u200c]+|[\\s\\u200c]+$",
    flags: "",
    attack: (n) => "x" + " ".repeat(n) + "x",
    growth: "quadratic",
  },
  {
    name: "Cloudflare outage, July 2019",
    source: "blog.cloudflare.com post-mortem: the .*(?:.*=.*) part of a WAF rule",
    pattern: ".*(?:.*=.*)",
    flags: "",
    attack: (n) => "x".repeat(n),
    growth: "cubic",
  },
  {
    name: "Trailing whitespace",
    source: "A common trim; quadratic because every start position rescans the spaces",
    pattern: "\\s+$",
    flags: "",
    attack: (n) => " ".repeat(n) + "x",
    growth: "quadratic",
  },
];
