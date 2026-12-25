// The target repo's settings file, .code-factory.json.
// It is read from the default branch, never from the change being judged.

const TOP_KEYS = new Set(["tiers", "checks"]);
const CHECK_KEYS = new Set(["run", "java", "node"]);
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

  const low = raw.tiers?.low;
  if (!Array.isArray(low) || low.length === 0) {
    problems.push('"tiers.low" must be a list with at least one path pattern');
  } else {
    for (const pattern of low) {
      if (typeof pattern !== "string" || pattern.trim() === "") problems.push('"tiers.low" holds an empty pattern');
      else if (pattern.includes("\\") || pattern.startsWith("/") || pattern.includes("..")) {
        problems.push(`pattern "${pattern}" must be a plain path inside the repo`);
      }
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

  if (problems.length > 0) return { settings: null, problems };
  return {
    settings: {
      tiers: { low: [...low] },
      checks: { run: checks.run.trim(), java: checks.java ?? "", node: checks.node ?? "" },
    },
    problems,
  };
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
