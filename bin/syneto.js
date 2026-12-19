#!/usr/bin/env node
// syneto: grep with a regex engine that cannot be frozen. Safe to run on patterns and files you
// do not trust: matching time is linear in the size of the input, whatever the pattern.
import { readFileSync } from "node:fs";
import { SynetoRegExp } from "../src/index.js";

const USAGE = `Usage: syneto [options] PATTERN [FILE...]

Prints the lines that match PATTERN, a JavaScript regular expression.
Reads standard input when no FILE is given, or when FILE is "-".

Options:
  -i          ignore case            -u   unicode mode (code points, \\p{...})
  -s          dot matches newlines   -o   print only the matched parts
  -v          print lines that do not match
  -c          print only a count of matching lines
  -n          prefix each line with its line number
  --json      print each match as a JSON line: file, line, index, match, groups
  -h, --help  show this help

Exit status: 0 if a line matched, 1 if none did, 2 on an error (as grep).`;

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { flags: "", only: false, invert: false, count: false, numbers: false, json: false };
  const rest = [];
  let endOfOptions = false;
  for (const arg of argv) {
    if (endOfOptions || !arg.startsWith("-") || arg === "-") rest.push(arg);
    else if (arg === "--") endOfOptions = true;
    else if (arg === "-h" || arg === "--help") return { help: true };
    else if (arg === "--json") opts.json = true;
    else {
      for (const c of arg.slice(1)) {
        if ("ius".includes(c)) opts.flags += opts.flags.includes(c) ? "" : c;
        else if (c === "o") opts.only = true;
        else if (c === "v") opts.invert = true;
        else if (c === "c") opts.count = true;
        else if (c === "n") opts.numbers = true;
        else throw new Error(`unknown option -${c}`);
      }
    }
  }
  if (rest.length === 0) throw new Error("no PATTERN given");
  const [pattern, ...files] = rest;
  return { help: false, pattern, files: files.length ? files : ["-"], opts };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`syneto: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }
  const { pattern, files, opts } = args;
  let re;
  try {
    new SynetoRegExp(pattern, opts.flags); // validate first, so errors show the flags the user typed
    re = new SynetoRegExp(pattern, opts.flags + "g");
  } catch (e) {
    process.stderr.write(`syneto: ${e.message}\n`);
    return 2;
  }
  let anyMatch = false;
  let failed = false;
  const out = [];
  const flush = () => {
    if (out.length) process.stdout.write(out.join("\n") + "\n");
    out.length = 0;
  };
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file === "-" ? 0 : file, "utf8");
    } catch (e) {
      process.stderr.write(`syneto: ${file}: ${e.code === "ENOENT" ? "No such file" : e.message}\n`);
      failed = true;
      continue;
    }
    const lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === "") lines.pop(); // trailing newline is not an extra line
    const label = files.length > 1 ? `${file}:` : "";
    let count = 0;
    lines.forEach((line, i) => {
      re.lastIndex = 0;
      const matches = [...line.matchAll(re)];
      if ((matches.length > 0) === opts.invert) return;
      count++;
      anyMatch = true;
      if (opts.count) return;
      const prefix = label + (opts.numbers ? `${i + 1}:` : "");
      if (opts.json) {
        for (const m of opts.invert ? [] : matches) {
          out.push(JSON.stringify({ file, line: i + 1, index: m.index, match: m[0], groups: [...m].slice(1), named: m.groups ?? null }));
        }
      } else if (opts.only && !opts.invert) {
        for (const m of matches) if (m[0] !== "") out.push(prefix + m[0]);
      } else out.push(prefix + line);
      if (out.length > 1000) flush();
    });
    if (opts.count) out.push(label + count);
  }
  flush();
  return failed ? 2 : anyMatch ? 0 : 1;
}

process.exitCode = main();
