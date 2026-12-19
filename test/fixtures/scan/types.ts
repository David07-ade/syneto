interface Rule { pattern: RegExp; name: string }
const rules: Rule[] = [
  { pattern: /^([a-z]+\.?)+@/i, name: "user" },
  { pattern: /^\d{3}-\d{4}$/, name: "phone" },
];
const html = `<p>${rules.map((r) => r.name.replace(/(a|a)+b/g, "")).join("")}</p>`;
