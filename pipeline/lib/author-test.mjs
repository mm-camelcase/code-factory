// A test the author asks for, run on a finished change before anything is published.
// The rule in words is in docs/author-tests.md. In short:
//   - A repo switches it on in its settings file, on the default branch. Off, or absent, nothing here
//     takes part: no note, no fact, no row and no block in the record.
//   - The author can ask for one thing by one fixed name, `check`. The name stands for the command
//     under "checks.run" in the settings on the default branch. The author gives no command, no
//     argument and no option. A request in any other form is refused, and nothing is run for it.
//   - The command runs on a machine of its own, on the candidate the apply job measured. A failure
//     means nothing is published, and the author gets one more try if one is left. A pass means the
//     change is published as usual. A pass is not evidence: code from the change ran on that machine.
//     The checks job, the reviewer and the gate still judge the published commit.
// Everything here is fixed words, numbers and ids. The command's output is free text and travels by
// the rule in docs/free-text.md: this file passes it on only from a block that says "kept".
// Plain functions: no files, no clock, no network.

import { diagnosticNote, diagnosticText, readDiagnostic } from "./free-text.mjs";

// The names a request may use, and the settings key each stands for. One name today.
export const REQUEST_NAMES = Object.freeze(["check"]);
// The line the author ends its summary with to ask: this word, a colon and one name.
export const REQUEST_WORD = "Factory-Test-Request";
// The most seconds the command may run on the test machine. The workflow's own lines hold the same
// number, and a test holds the two together.
export const TIME_LIMIT_SECONDS = 900;
// The exit statuses GNU `timeout` gives when it had to end the command: 124, and 137 after a kill.
export const TIME_LIMIT_STATUSES = Object.freeze([124, 137]);

export const REQUEST_STATES = Object.freeze(["none", "check", "refused", "not_known"]);
export const REFUSALS = Object.freeze(["unknown_name", "not_a_name", "not_one_name"]);
export const EXECUTIONS = Object.freeze(["none", "skipped", "ran", "interrupted"]);
export const RESULTS = Object.freeze(["passed", "failed"]);
export const REASONS = Object.freeze([
  "no_request",
  "request_refused",
  "request_not_known",
  "work_not_publishable",
  "candidate_not_known",
  "candidate_differs",
  "no_result",
  "time_limit",
  "conflicting",
  "not_known",
]);

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isId = (value) => typeof value === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
const idOrNull = (value) => (isId(value) ? value : null);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const oneOf = (words, value, otherwise) => (words.includes(value) ? value : otherwise);
const PLAIN_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

// --- the settings ---

// "author_tests" in the settings file: one object with one key, "enabled", true or false.
export function checkAuthorTests(raw, problems) {
  if (!isObject(raw)) {
    problems.push('"author_tests", when it is set, must be an object with "enabled": true or false');
    return;
  }
  for (const key of Object.keys(raw)) {
    if (key !== "enabled") problems.push(`unknown key "author_tests.${key}"`);
  }
  if (typeof raw.enabled !== "boolean") problems.push('"author_tests.enabled" must be true or false');
}

// Whether the settings, as the task job wrote them down from the default branch, switch requests on.
// Anything but "enabled: true", exactly, is off.
export function authorTestsOn(settings) {
  return isObject(settings?.author_tests) && settings.author_tests.enabled === true;
}

// --- the request ---

// What the author's last words ask for: every line that is the request word, a colon and a value.
// Undefined when there is none. One value as it is, clipped. More than one as a short list, which
// is refused later. Nothing here judges the value: the apply job does that, on its own machine.
export function requestIn(text) {
  const line = new RegExp(`^${REQUEST_WORD}:(.*)$`);
  const found = String(text ?? "")
    .split(/\r?\n/)
    .map((one) => line.exec(one.trim()))
    .filter(Boolean)
    .map((match) => match[1].trim().slice(0, 64));
  if (found.length === 0) return undefined;
  return found.length === 1 ? found[0] : found.slice(0, 4);
}

// The request in a result file, judged. Only a name on the list is a request. A command, an
// argument, an option, a path, a list or any other value is refused, and the answer never repeats it.
export function readRequest(value) {
  if (value === undefined || value === null) return { state: "none" };
  if (typeof value !== "string") return { state: "refused", why: "not_one_name" };
  if (REQUEST_NAMES.includes(value)) return { state: "check", name: value };
  return { state: "refused", why: PLAIN_NAME.test(value) ? "unknown_name" : "not_a_name" };
}

// --- the apply job's note ---

// Whether the requested test runs before anything is written. `writable` is true only when every
// condition of the apply job's own write step holds: complete work, a change that applied, within the
// size limits, and a scan that found no key. Null when the settings do not switch requests on: the
// apply job then writes no note and goes on as it always did.
export function decide({ settings, agent, writable, tryNumber, baseCommit, baseTree, startCommit, candidateTree }) {
  if (!authorTestsOn(settings)) return null;
  const asked = readRequest(isObject(agent) ? agent.test_request : undefined);
  const ids = { base_commit: idOrNull(baseCommit), base_tree: idOrNull(baseTree), start_commit: idOrNull(startCommit), candidate_tree: idOrNull(candidateTree) };
  const note = { request: asked.state, ...(asked.state === "refused" ? { refused_because: asked.why } : {}), try: Number.isInteger(tryNumber) ? tryNumber : null };
  if (asked.state !== "check") return { ...note, due: false, not_due_because: asked.state === "refused" ? "request_refused" : "no_request", ...ids };
  if (writable !== true) return { ...note, due: false, not_due_because: "work_not_publishable", ...ids };
  if (ids.candidate_tree === null || ids.start_commit === null) return { ...note, due: false, not_due_because: "candidate_not_known", ...ids };
  return { ...note, due: true, ...ids };
}

// --- what the gate makes of it ---

// One entry: what was asked, whether the command ran, how it ended, and whether this try published
// anything. Null when the settings do not switch requests on.
//   note            the apply job's note, as it was read, or null
//   jobResult       what GitHub says about the test job: success, failure, cancelled or skipped
//   reportedPassed  that job's own output, taken when its step ended: "true" or "false"
//   reportedTree    the tree that job built, noted before any code from the change ran
//   file            that job's result file, as it was read, or null
//   published       whether this try wrote a commit
export function authorTestEvidence({ settings, note, jobResult, reportedPassed, reportedTree, file, published, tryNumber }) {
  if (!authorTestsOn(settings)) return null;
  const known = isObject(note) ? note : {};
  const request = oneOf(["none", "check", "refused"], known.request, "not_known");
  const entry = {
    name: "author_test",
    try: Number.isInteger(tryNumber) ? tryNumber : null,
    request,
    ...(request === "refused" ? { refused_because: oneOf(REFUSALS, known.refused_because, "not_a_name") } : {}),
    execution: "none",
    result: null,
    reason: null,
    published: published === true,
    exit_code: null,
    seconds: null,
    time_limit_seconds: TIME_LIMIT_SECONDS,
    base_commit: idOrNull(known.base_commit),
    base_tree: idOrNull(known.base_tree),
    start_commit: idOrNull(known.start_commit),
    candidate_tree: idOrNull(known.candidate_tree),
    tested_tree: null,
    output: { state: "none" },
  };
  if (request !== "check") return { ...entry, reason: { none: "no_request", refused: "request_refused" }[request] ?? "request_not_known" };
  if (known.due !== true) return { ...entry, execution: "skipped", reason: oneOf(["work_not_publishable", "candidate_not_known"], known.not_due_because, "not_known") };
  // The test was due. From here a missing or odd fact is an interruption, never a pass and never a failure.
  const interrupted = (reason) => ({ ...entry, execution: "interrupted", reason });
  if (jobResult !== "success" || !isObject(file)) return interrupted("no_result");
  const tested = idOrNull(reportedTree);
  if (tested === null || tested !== entry.candidate_tree) return { ...entry, execution: "skipped", reason: "candidate_differs", tested_tree: tested };
  const withTree = { ...entry, tested_tree: tested };
  if (!Number.isSafeInteger(file.exit_code) || !["true", "false"].includes(reportedPassed)) return { ...withTree, execution: "interrupted", reason: "no_result" };
  const ran = { ...withTree, exit_code: file.exit_code, seconds: isCount(file.seconds) ? file.seconds : null };
  // Two accounts of how the command ended: the job's own output and the file. The file was on that
  // machine's disk while code from the change ran, so the two have to agree.
  if ((file.exit_code === 0) !== (reportedPassed === "true") || (file.tree !== undefined && file.tree !== tested)) return { ...ran, execution: "interrupted", reason: "conflicting" };
  if (TIME_LIMIT_STATUSES.includes(file.exit_code)) return { ...ran, execution: "interrupted", reason: "time_limit" };
  const passed = file.exit_code === 0;
  return { ...ran, execution: "ran", result: passed ? "passed" : "failed", output: diagnosticNote({ passed, diagnostic: file.diagnostic }) };
}

// The entry as the gate's own file may hold it, and as the record keeps it: fixed words, numbers and
// ids, each in its form. Anything else in what was read is dropped. Null when there is no entry.
export function shapeAuthorTest(entry) {
  if (!isObject(entry)) return null;
  const output = isObject(entry.output) ? entry.output : {};
  const count = (value) => (isCount(value) ? value : null);
  return {
    try: Number.isInteger(entry.try) ? entry.try : null,
    request: oneOf(REQUEST_STATES, entry.request, "not_known"),
    ...(entry.request === "refused" ? { refused_because: oneOf(REFUSALS, entry.refused_because, "not_a_name") } : {}),
    execution: oneOf(EXECUTIONS, entry.execution, "none"),
    result: oneOf(RESULTS, entry.result, null),
    reason: oneOf(REASONS, entry.reason, entry.reason === null || entry.reason === undefined ? null : "not_known"),
    published: entry.published === true,
    exit_code: Number.isSafeInteger(entry.exit_code) ? entry.exit_code : null,
    seconds: count(entry.seconds),
    time_limit_seconds: count(entry.time_limit_seconds),
    base_commit: idOrNull(entry.base_commit),
    base_tree: idOrNull(entry.base_tree),
    start_commit: idOrNull(entry.start_commit),
    candidate_tree: idOrNull(entry.candidate_tree),
    tested_tree: idOrNull(entry.tested_tree),
    // What became of the command's output: a fixed word and two counts. Never the text.
    output:
      output.state === "passed_on"
        ? { state: "passed_on", characters: count(output.characters), cut_bytes: count(output.cut_bytes) }
        : output.state === "left_out"
          ? { state: "left_out", reason: oneOf(["possible_key", "no_screen_result", "not_screened"], output.reason, "not_screened") }
          : { state: "none" },
  };
}

// The block of facts the policy reads: four fixed words and one yes or no. Undefined when there is no entry.
export function authorTestFacts(entry) {
  if (!isObject(entry)) return undefined;
  return {
    request: entry.request,
    execution: entry.execution,
    ...(entry.result ? { result: entry.result } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
    published: entry.published === true,
  };
}

// Whether the facts say a requested test failed. The record uses it to name the step a run ended at.
export function authorTestFailed(facts) {
  const block = facts?.author_test;
  return block?.request === "check" && block?.execution === "ran" && block?.result === "failed";
}

// What the next try is told after a failed test: the reason, the exit code, the tree that was tested
// and the end of the output, when the test job wrote down that its screen found nothing in it.
// Null for any other answer. `file` is the test job's result file.
export function authorTestFeedback({ decision, entry, file }) {
  if (decision?.result !== "try_again" || decision.reason !== "author_test_failed") return null;
  const output = readDiagnostic({ passed: false, diagnostic: isObject(file) ? file.diagnostic : undefined });
  return {
    reason: decision.reason,
    check: { name: "requested_check", exit_code: Number.isSafeInteger(entry?.exit_code) ? entry.exit_code : null },
    candidate: { tree: idOrNull(entry?.tested_tree) },
    detail: diagnosticText(output),
    left_out: output.reason ?? null,
  };
}

// --- the words ---

export const AUTHOR_TEST_LABEL = "Test the author asked for";

const REASON_WORDS = {
  work_not_publishable: "the work could not have been published in any case",
  candidate_not_known: "the apply job could not name the candidate",
  candidate_differs: "the test machine did not build the candidate the apply job measured",
  no_result: "the test job left no result that can be used",
  time_limit: "the command was ended at the time limit",
  conflicting: "the test job gave two accounts of how the command ended, and they differ",
  request_not_known: "the apply job left no note on what was asked",
  not_known: "the reason is not on record",
};
const short = (id) => (isId(id) ? id.slice(0, 7) : "not known");

// One row for the gate's comment, from the shaped entry. Null when there is no entry, so a repo
// that has not switched requests on gets the comment it always got.
export function authorTestRow(entry) {
  const known = shapeAuthorTest(entry);
  if (known === null) return null;
  const after = known.seconds === null ? "" : ` after ${known.seconds} s`;
  const line = () => {
    if (known.request === "none") return "not asked for on this try";
    if (known.request === "refused") return `asked for in a form the factory does not take (${known.refused_because.replaceAll("_", " ")}). Nothing was run for it`;
    if (known.request !== "check") return `not known: ${REASON_WORDS.request_not_known}`;
    if (known.execution === "ran" && known.result === "passed") return `\`check\` passed${after}, on tree \`${short(known.tested_tree)}\`. That decided only that this try's change was published`;
    if (known.execution === "ran" && known.result === "failed") return `\`check\` failed with exit code ${known.exit_code}${after}, on tree \`${short(known.tested_tree)}\`. Nothing was published from this try`;
    const why = REASON_WORDS[known.reason] ?? REASON_WORDS.not_known;
    return `\`check\` was asked for and ${known.execution === "skipped" ? "not run" : "gave no result"}: ${why}. Nothing was published from this try`;
  };
  return [AUTHOR_TEST_LABEL, `${line()}.`];
}
