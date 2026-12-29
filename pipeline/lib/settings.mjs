// The target repo's settings file, .code-factory.json.
// It is read from the default branch, never from the change being judged.

import { readDeclaration } from "./architecture.mjs";
import { checkAuthorTests } from "./author-test.mjs";
import { checkSizeBudget, keptSizeBudget } from "./size-budget.mjs";

const TOP_KEYS = new Set(["tiers", "checks", "size_budget", "author_tests"]);
const TIER_KEYS = new Set(["low", "add_only", "protected"]);
const CHECK_KEYS = new Set(["run", "java", "node", "architecture"]);
const VERSION = /^[0-9]+(\.[0-9]+)*$/;

// Returns { settings, problems }. Settings are usable only when problems is empty.
export function parseSettings(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { settings: null, problems: ["the file is not valid JSON"] };
  }
  const problems = [];
  if (!isObject(raw)) return { settings: null, problems: ["the file must hold one JSON object"] };

  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) problems.push(`unknown key "${key}"`);
  }

  // A misspelt key must not pass in silence: "tiers.add-only" would guard nothing.
  if (isObject(raw.tiers)) {
    for (const key of Object.keys(raw.tiers)) {
      if (!TIER_KEYS.has(key)) problems.push(`unknown key "tiers.${key}"`);
    }
  }

  const low = raw.tiers?.low;
  if (!Array.isArray(low) || low.length === 0) {
    problems.push('"tiers.low" must be a list with at least one path pattern');
  } else {
    checkPatterns("tiers.low", low, problems);
  }

  // Optional. Paths where only a new file is low risk. It narrows "tiers.low" and adds nothing to it.
  const addOnly = raw.tiers?.add_only;
  if (addOnly !== undefined) {
    if (!Array.isArray(addOnly) || addOnly.length === 0) {
      problems.push('"tiers.add_only", when it is set, must be a list with at least one path pattern');
    } else {
      checkPatterns("tiers.add_only", addOnly, problems);
      checkCanMatch("tiers.add_only", addOnly, problems);
    }
  }

  // Optional. Paths that always go to a person, whatever the two lists above say. It adds to
  // the paths the factory protects in every repo, and it cannot take one of those away.
  const protectedPaths = raw.tiers?.protected;
  if (protectedPaths !== undefined) {
    if (!Array.isArray(protectedPaths) || protectedPaths.length === 0) {
      problems.push('"tiers.protected", when it is set, must be a list with at least one path pattern');
    } else {
      checkPatterns("tiers.protected", protectedPaths, problems);
      checkCanMatch("tiers.protected", protectedPaths, problems);
    }
  }

  const checks = raw.checks;
  if (!isObject(checks)) {
    problems.push('"checks" must be an object with a "run" command');
  } else {
    for (const key of Object.keys(checks)) {
      if (!CHECK_KEYS.has(key)) problems.push(`unknown key "checks.${key}"`);
    }
    if (typeof checks.run !== "string" || checks.run.trim() === "" || checks.run.length > 500) {
      problems.push('"checks.run" must be a command of 1 to 500 characters');
    }
    for (const tool of ["java", "node"]) {
      if (checks[tool] !== undefined && !(typeof checks[tool] === "string" && VERSION.test(checks[tool]))) {
        problems.push(`"checks.${tool}" must be a version such as "21"`);
      }
    }
  }

  // Optional. The repo's own architecture check: see lib/architecture.mjs. Absence means unconfigured.
  const architecture = readDeclaration(checks);
  problems.push(...architecture.problems);
  // Optional. A size budget for a change: see lib/size-budget.mjs. It is kept only when the file sets it.
  if (raw.size_budget !== undefined) checkSizeBudget(raw.size_budget, problems);
  // Optional. Tests the author may ask for before anything is published: see lib/author-test.mjs.
  // It is kept only when the file switches it on, so "off" and "absent" leave the same settings.
  if (raw.author_tests !== undefined) checkAuthorTests(raw.author_tests, problems);

  if (problems.length > 0) return { settings: null, problems };
  const tiers = { low: [...low] };
  if (addOnly !== undefined) tiers.add_only = [...addOnly];
  if (protectedPaths !== undefined) tiers.protected = [...protectedPaths];
  return {
    settings: {
      tiers,
      checks: { run: checks.run.trim(), java: checks.java ?? "", node: checks.node ?? "", ...(architecture.declared ? { architecture: architecture.declared } : {}) },
      ...(raw.size_budget !== undefined ? { size_budget: keptSizeBudget(raw.size_budget) } : {}),
      ...(raw.author_tests?.enabled === true ? { author_tests: { enabled: true } } : {}),
    },
    problems,
  };
}

function checkPatterns(name, patterns, problems) {
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || pattern.trim() === "") problems.push(`"${name}" holds an empty pattern`);
    else if (pattern.includes("\\") || pattern.startsWith("/") || pattern.includes("..")) {
      problems.push(`pattern "${pattern}" must be a plain path inside the repo`);
    }
  }
}

// Git's paths never start with "./", end with "/" or carry spaces around them. In a list that
// guards paths, a pattern that matches no file would guard nothing, so it is refused here.
function checkCanMatch(name, patterns, problems) {
  for (const pattern of patterns) {
    if (typeof pattern === "string" && pattern.trim() !== "" && (pattern !== pattern.trim() || pattern.startsWith("./") || pattern.endsWith("/"))) {
      problems.push(`pattern "${pattern}" in "${name}" can match no file`);
    }
  }
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
