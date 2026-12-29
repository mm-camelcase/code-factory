// The allowlist: the one rule for what the run record keeps of what a step left behind.
// `allow` takes one kind of thing a step leaves (the task, the agent's result, the check command's
// result, the architecture check command's result, the review) and gives back the fields the record
// may hold, each in a fixed form: a number, a yes or no, a fixed word, an id or one link. Free text is
// not among them.
// A word is copied only when it fits a shape, and the shapes are the metrics reader's own
// (lib/metrics.mjs), so the record and the reader cannot drift apart. A test the author asks for has a
// rule here too (lib/author-test.mjs). The rule in words, with every place a piece of text
// goes, is in docs/free-text.md. Plain functions: no files, no clock, no network.

import { outputOf } from "./architecture.mjs";
import { shapeAuthorTest } from "./author-test.mjs";
import { readEarlyScreen } from "./early-screen.mjs";
import { diagnosticNote, reviewWordsNote } from "./free-text.mjs";
import { MODES } from "./handover.mjs";
import { code, isCommit, isVersion, modelId } from "./metrics.mjs";
import { isOwnNote, VERDICTS } from "./review.mjs";

// --- the shapes ---

// A word is copied only when it fits a shape. The shapes are the metrics reader's (lib/metrics.mjs),
// used here and not written a second time: a commit, a version, a plain code and a model id.
// A code or a model id in any other form is written as "other", so a sentence or a link cannot pass as one.
export { code, isCommit, isVersion, modelId };

const shaped = (pattern) => (value) => typeof value === "string" && pattern.test(value);
// The id of a place the agent can run, as factory/places.json writes one.
const isPlace = shaped(/^[a-z0-9-]{1,40}$/);
// A link to one issue: https, a host, an owner, a repo, "issues" and a number. Nothing after it.
const ISSUE_LINK = /^https:\/\/[a-z0-9.-]{1,100}\/[\w.-]{1,100}\/[\w.-]{1,100}\/issues\/([1-9][0-9]{0,11})$/;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const count = (value) => (isCount(value) ? value : null);
const whole = (value) => (Number.isSafeInteger(value) ? value : null);
const amount = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const yesOrNo = (value) => (typeof value === "boolean" ? value : null);
const oneOf = (words, value) => (words.includes(value) ? value : null);

// --- what the record keeps ---

// The fields each rule knows by name and does not keep. A field under any other name is listed as
// "other": a name is text too, and whoever wrote the file chose it.
const NAMED = {
  task: ["title", "body", "author", "url"],
  agent: ["summary", "note", "test_request"],
  checks: ["log_tail"],
  architecture: ["log_tail"],
  author_test: ["log_tail", "diagnostic"],
  review: ["summary", "problems", "note"],
};

const holds = (value) => value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);

// One block of the record: the fields the rule kept, then `left_out`, the names of the fields that
// held something and were not taken. So a reader of the record can see that something was there.
// `taken` names the fields of `given` the rule read.
function block(kind, given, taken, kept) {
  const names = Object.keys(given)
    .filter((name) => !taken.includes(name) && holds(given[name]))
    .map((name) => (NAMED[kind].includes(name) ? name : "other"));
  return { ...kept, left_out: [...new Set(names)].sort() };
}

// Copies each field of `given` that `shapes` names, in the form its shape gives. A field that was
// not given is not added.
function shapedFields(given, shapes) {
  const kept = {};
  for (const [name, shape] of Object.entries(shapes)) {
    if (Object.hasOwn(given, name)) kept[name] = shape(given[name], given);
  }
  return kept;
}

const AGENT = {
  hand_over_version: count,
  place: (value) => (isPlace(value) ? value : "other"),
  base_commit: (value) => (isCommit(value) ? value : null),
  mode: (value) => (MODES.includes(value) ? value : "other"),
  finished: yesOrNo,
  exit_code: whole,
  models: (value) => (Array.isArray(value) ? value.map(modelId) : []),
  turns: count,
  spent_usd: amount,
  // Why the agent's command line says it stopped. Its own short word, or nothing. Never a sentence.
  stopped_because: (value) => (value === "" ? "" : code(value)),
  tool_calls_denied: count,
  limits: (value) => (isObject(value) ? shapedFields(value, { max_turns: count, cap_usd: amount, cli_version: (version) => (isVersion(version) ? version : "other") }) : null),
  early_screen: (_value, result) => readEarlyScreen(result),
  // Anything a result file says under `transfer` is read as a refusal (lib/size.mjs). The two numbers are kept.
  transfer: (value) => ({ result: "refused", bytes: count(value?.bytes), limit: count(value?.limit) }),
};

const RULES = {
  // The task: the issue's number and a link to it. The title and the description stay on the issue.
  task(task) {
    const issue = isCount(task.number) ? task.number : null;
    const link = typeof task.url === "string" && issue !== null && ISSUE_LINK.exec(task.url)?.[1] === String(issue) ? task.url : null;
    return block("task", task, link === null ? ["number"] : ["number", "url"], { issue, url: link });
  },
  // The agent's result file: numbers, fixed words and ids. Its summary is words a model chose, so it is
  // left out. So is its note: a sentence of the pipeline's own that can hold a rehearsal's name. The mode
  // and `finished` say the same in fixed words.
  agent(result) {
    return block("agent", result, Object.keys(AGENT), shapedFields(result, AGENT));
  },
  // The check command: whether it passed, its exit code, and what became of its output. Never the output.
  // The two times in the file are kept with the rest of the check evidence (lib/checks.mjs).
  checks(checks) {
    const kept = { passed: yesOrNo(checks.passed), exit_code: whole(checks.exit_code), output: diagnosticNote(checks) };
    return block("checks", checks, ["passed", "exit_code", "diagnostic", "started_at", "finished_at"], kept);
  },
  // The architecture check command, for a repo whose settings declare one: what became of its output.
  // Never the output, and not the exit status. The file is one of the checks job's two accounts of how
  // the command ended, and it is on disk while the check command runs code from the change. A block that
  // repeated its exit status could say "0" for a command the job's own output says failed. So how the
  // command ended is kept in one place: the result the gate read after it compared the two accounts,
  // with the check evidence, beside the commit and the two times (lib/architecture.mjs).
  architecture(file) {
    const kept = { output: diagnosticNote(outputOf(file)) };
    return block("architecture", file, ["exit_code", "diagnostic", "commit", "started_at", "finished_at"], kept);
  },
  // A test the author asked for, as the gate wrote it down: fixed words, numbers, ids and what became of
  // the command's output. Each field is shaped once more here, so a file in another form adds nothing.
  // Never the output. A name the entry carries for itself is not kept.
  author_test(entry) {
    const kept = shapeAuthorTest(entry);
    return block("author_test", entry, ["name", ...Object.keys(kept), "refused_because"], kept);
  },
  // The review: the verdict, the commit it is for, who gave it and the token counts. A note is kept only
  // when it is one of the fixed notes the review step writes. The reviewer's own words are left out.
  review(review) {
    const note = isOwnNote(review.note) ? review.note : null;
    const kept = {
      verdict: oneOf(VERDICTS, review.verdict),
      commit: isCommit(review.commit) ? review.commit : null,
      mode: oneOf(MODES, review.mode),
      model: holds(review.model) ? modelId(review.model) : null,
      tokens: tokenCounts(review.tokens),
      note,
      words: reviewWordsNote(review),
    };
    return block("review", review, ["verdict", "commit", "mode", "model", "tokens", "words", ...(note === null ? [] : ["note"])], kept);
  },
};

// The kinds of thing the allowlist has a rule for.
export const KINDS = Object.freeze(Object.keys(RULES));

// What the record keeps of one thing a step left behind. `kind` is one of KINDS. `value` is the file
// as it was read. Null when there is nothing to read. A kind with no rule is an error, never a copy.
export function allow(kind, value) {
  if (!Object.hasOwn(RULES, kind)) throw new Error(`the allowlist has no rule for "${kind}"`);
  return isObject(value) ? RULES[kind](value) : null;
}

// The reviewer's input and output token counts. A count is kept only when it is a whole number of
// zero or more. Any other value is not known, and that is written as null, never as zero.
// With neither count known there is nothing to keep.
function tokenCounts(tokens) {
  const known = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
  const kept = { input: known(tokens?.input), output: known(tokens?.output) };
  return kept.input === null && kept.output === null ? null : kept;
}
