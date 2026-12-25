// What the agent run left behind, reduced to a few plain facts for the record.
// The agent's own summary is kept as text only. Nothing in it is acted on.

import { clip } from "./text.mjs";

// Takes the result object that the Claude Code command line prints with --output-format json.
export function agentResult({ rawText, exitCode, limits }) {
  let raw = null;
  try {
    raw = JSON.parse(rawText);
  } catch {
    // No readable result: the run did not finish.
  }
  if (!raw || typeof raw !== "object") {
    return { mode: "model", finished: false, note: "the agent run left no readable result", exit_code: exitCode, limits };
  }
  return {
    mode: "model",
    finished: exitCode === 0 && raw.is_error !== true,
    exit_code: exitCode,
    models: Object.keys(raw.modelUsage ?? {}).sort(),
    turns: Number.isFinite(raw.num_turns) ? raw.num_turns : null,
    spent_usd: Number.isFinite(raw.total_cost_usd) ? Number(raw.total_cost_usd.toFixed(4)) : null,
    stopped_because: String(raw.terminal_reason ?? raw.subtype ?? ""),
    tool_calls_denied: Array.isArray(raw.permission_denials) ? raw.permission_denials.length : null,
    limits,
    summary: clip(raw.result ?? "", 3000),
  };
}

export function rehearsalResult({ name, fixtureFound }) {
  return {
    mode: "rehearsal",
    finished: true,
    note: fixtureFound
      ? `no model was called: the change is the fixture "${name}"`
      : `no model was called: the fixture "${name}" has no change for this try`,
  };
}
