// Reading and writing files, and talking to the GitHub Actions runner.
// The only module in lib/ that touches the outside. Everything else is plain functions.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

export function readText(path, fallback = null) {
  if (!path || !existsSync(path)) return fallback;
  return readFileSync(path, "utf8");
}

export function readJson(path, fallback = null) {
  const text = readText(path);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function writeJson(path, value) {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

// Sets a step output. The random marker stops a value from ending the block early.
export function setOutput(name, value) {
  const text = String(value);
  const file = process.env.GITHUB_OUTPUT;
  if (!file) {
    console.log(`${name}=${text}`);
    return;
  }
  const marker = `factory_${randomUUID()}`;
  appendFileSync(file, `${name}<<${marker}\n${text}\n${marker}\n`);
}

export function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

export function warn(message) {
  console.error(`::warning::${message}`);
}

// "--name value" pairs into an object.
export function options(argv) {
  const found = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) {
      found[argv[index].slice(2)] = argv[index + 1] ?? "";
      index += 1;
    }
  }
  return found;
}
