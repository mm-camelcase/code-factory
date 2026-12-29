// What the agent run left behind, reduced to a few plain facts for the record.
// The agent's own summary is kept as text only. Nothing in it is acted on.

import { requestIn } from "./author-test.mjs";
import { clip } from "./text.mjs";

// Takes the result object that the Claude Code command line prints with --output-format json.
// `requests` is true only when the settings on the default branch let the author ask for a test.
// Then a request line in the agent's last words is copied into the result file as it is, for the
// apply job to judge. It is looked for in all of those words, before the summary is clipped.
// With `requests` off the result file is what it always was.
export function agentResult({ rawText, exitCode, limits, requests = false }) {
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
    ...asked(requests, raw.result),
  };
}

// The field a request travels in, or nothing. `text` is where a request line is looked for.
function asked(requests, text) {
  const request = requests === true ? requestIn(text) : undefined;
  return request === undefined ? {} : { test_request: request };
}

// `requestText` is the text of the fixture's own request file, when the rehearsal has one.
export function rehearsalResult({ name, fixtureFound, requests = false, requestText = "" }) {
  return {
    mode: "rehearsal",
    finished: true,
    note: fixtureFound
      ? `no model was called: the change is the fixture "${name}"`
      : `no model was called: the fixture "${name}" has no change for this try`,
    ...asked(requests, requestText),
  };
}
