// A target repo's own architecture check: one command the repo names in its settings file, which the
// factory runs in its checks job, and whose result the gate can be told to require.
// The factory does not know any repo's layer rules, and nothing here reads a test report. It knows three
// things: which command the settings on the default branch name, which commit its own job had checked
// out when it started that command, and the exit status the command ended with.
// Plain functions: no files and no clock.
//
// Two things are kept apart everywhere in this file:
//   declared  what the settings ask for: whether the check is required, and how it is to be run
//   observed  what the checks job reported: the commit it had checked out, and the command's exit status
// Neither is ever worked out from the other.

import { FACTORY_CHECK, fullCommit, readCheckEvidence, utcTime } from "./checks.mjs";
import { diagnosticEnd, diagnosticText, readDiagnostic } from "./free-text.mjs";
import { plain, shortCommit } from "./text.mjs";

// The check's entry in the evidence list, beside the factory check command's. The name is fixed.
export const ARCHITECTURE_CHECK = { name: "architecture", source: "factory_checks_job" };

// How a declared check can be run. One mode is built: a command of its own, which the checks job runs
// before the general check command.
export const MODES = ["dedicated"];

// What the checks job reported, after its two accounts were compared.
//   passed        the command ended with exit status 0
//   failed        it ended with an exit status from 1 to 125
//   inconclusive  there is an account, and it gives no plain answer
//   conflicting   the two accounts do not say the same, or one of them is missing
//   not_run       GitHub says the checks job was skipped
//   no_result     neither account is there
// "unknown" is never written. It is what a record that does not say reads as.
export const ARCHITECTURE_OUTCOMES = ["passed", "failed", "inconclusive", "conflicting", "not_run", "no_result", "unknown"];

// Why the outcome is what it is. Fixed words, so no text from a command's output can ride along.
export const ARCHITECTURE_REASONS = [
  "exit_status_zero",
  "exit_status_not_zero",
  "command_did_not_end_normally",
  "exit_status_not_readable",
  "tested_commit_not_known",
  "checks_job_did_not_succeed",
  "accounts_differ",
  "one_account_missing",
  "checks_job_skipped",
  "nothing_reported",
];

const DECLARATION_KEYS = ["required", "mode", "run"];
const CODE_WORD = /^[a-z0-9_]{1,64}$/;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// --- declared: the settings file ---

// Reads the optional "checks.architecture" block. `checks` is the settings file's "checks" object.
// Returns { declared, problems }. With no block there is nothing declared and nothing wrong: absence
// means unconfigured. A block that is there has to say all three things, and they have to fit together.
// The flag and the mode are read together, so a half-written block is refused and never half-used.
export function readDeclaration(checks) {
  if (!isObject(checks) || !Object.hasOwn(checks, "architecture")) return { declared: undefined, problems: [] };
  const raw = checks.architecture;
  if (!isObject(raw)) return { declared: undefined, problems: ['"checks.architecture", when it is set, must be an object with "required", "mode" and "run"'] };
  const problems = [];
  for (const key of Object.keys(raw)) {
    if (!DECLARATION_KEYS.includes(key)) problems.push(`unknown key "checks.architecture.${key}"`);
  }
  if (typeof raw.required !== "boolean") problems.push('"checks.architecture.required" must be true or false');
  if (!MODES.includes(raw.mode)) {
    problems.push('"checks.architecture.mode" must be "dedicated": no other mode is built');
  } else if (typeof raw.run !== "string" || raw.run.trim() === "" || raw.run.length > 500) {
    problems.push('"checks.architecture.run" must be a command of 1 to 500 characters when the mode is "dedicated"');
  } else if (typeof checks.run === "string" && raw.run.trim() === checks.run.trim()) {
    // The one aggregate the factory can see for itself: the named check is the whole general check.
    problems.push('"checks.architecture.run" must not be the same command as "checks.run": the result of the whole check command does not show that the named check ran');
  }
  if (problems.length > 0) return { declared: undefined, problems };
  return { declared: { required: raw.required, mode: raw.mode, run: raw.run.trim() }, problems };
}

// The declaration as the gate's facts carry it: the flag and the mode, never the command.
// Undefined when nothing is declared. A declaration that is there in a form this cannot read is passed
// on as an empty one, and a part that does not fit is left out. The policy holds a declaration that
// does not say "required: false", exactly, as required. So leaving an odd one out would be a default.
export function declaredFacts(declared) {
  if (declared === undefined) return undefined;
  const facts = {};
  if (typeof declared?.required === "boolean") facts.required = declared.required;
  if (typeof declared?.mode === "string" && CODE_WORD.test(declared.mode)) facts.mode = declared.mode;
  return facts;
}

// --- observed: what the checks job reported ---

// An exit status from 0 to 255, from a number or from digits, or null.
function exitStatus(value) {
  const number = typeof value === "string" && /^(?:0|[1-9]\d{0,2})$/.test(value) ? Number(value) : value;
  return Number.isInteger(number) && number >= 0 && number <= 255 ? number : null;
}

// Built by the gate when it decides. Null when the settings declare no check.
// The checks job leaves two accounts of how the command ended:
//   reported  the exit status in the job's own output, as GitHub hands it to the gate job. A step's output
//             is taken when the step ends, so the general check command, which runs after, cannot alter it.
//   file      the result file the same step wrote: the exit status again, the commit and the two times.
//             It sits on the job's disk while the general check command runs, so it is never taken alone.
// `jobResult` is what GitHub says about the checks job. `testedCommit` is the commit that job noted when
// it had checked out, before any command ran.
// A pass or a failure is recorded only when the job ended normally and both accounts say the same.
// Nothing here compares the commit with the pull request's head. The policy does that.
export function architectureEvidence({ declared, jobResult, reported, file, testedCommit }) {
  if (declared === undefined) return null;
  const entry = (outcome, reason, seen = {}) => ({ ...ARCHITECTURE_CHECK, tested_commit: null, started_at: null, finished_at: null, outcome, mode: null, reason, ...seen });
  const hasReport = typeof reported === "string" && reported !== "";
  const hasFile = isObject(file);
  if (!hasReport && !hasFile) return jobResult === "skipped" ? entry("not_run", "checks_job_skipped") : entry("no_result", "nothing_reported");
  // Something was reported, and the one step that reports is the dedicated command's own.
  const seen = { tested_commit: fullCommit(testedCommit), started_at: utcTime(file?.started_at), finished_at: utcTime(file?.finished_at), mode: "dedicated" };
  // The gate job fetches the result file only from a checks job that ended normally. From any other job
  // a missing file says nothing, so the job's own ending is the reason that is written down.
  if (jobResult !== "success") return entry("inconclusive", "checks_job_did_not_succeed", seen);
  if (!hasReport || !hasFile) return entry("conflicting", "one_account_missing", seen);
  const status = exitStatus(reported);
  if (status === null || exitStatus(file.exit_code) === null) return entry("inconclusive", "exit_status_not_readable", seen);
  // Without the commit the job noted, nothing says which commit the command ran on.
  if (seen.tested_commit === null) return entry("inconclusive", "tested_commit_not_known", seen);
  if (status !== exitStatus(file.exit_code) || fullCommit(file.commit) !== seen.tested_commit) return entry("conflicting", "accounts_differ", seen);
  if (status === 0) return entry("passed", "exit_status_zero", seen);
  // Above 125 the shell is saying that the command was not found, could not be started or was killed.
  return status <= 125 ? entry("failed", "exit_status_not_zero", seen) : entry("inconclusive", "command_did_not_end_normally", seen);
}

// The evidence the gate writes down, with the architecture check's entry beside the factory check command's.
// With no entry it is the same evidence, untouched.
export function withArchitecture(evidence, entry) {
  return entry ? { ...evidence, checks: [...evidence.checks, entry] } : evidence;
}

// The observed result as the gate's facts carry it. Undefined when there is no entry.
export function observedFacts(entry) {
  if (!entry) return undefined;
  const facts = { name: entry.name };
  if (entry.mode) facts.mode = entry.mode;
  facts.source = entry.source;
  if (entry.tested_commit) facts.tested_commit = entry.tested_commit;
  facts.result = entry.outcome;
  if (entry.reason) facts.reason = entry.reason;
  return facts;
}

// --- reading evidence back ---

const isOurs = (entry) => isObject(entry) && entry.name === ARCHITECTURE_CHECK.name && entry.source === ARCHITECTURE_CHECK.source;

// Reads evidence back, from the gate's file or from a record, with the architecture check's entry read in
// full. Everything else is read by lib/checks.mjs, as before. Whatever is missing or does not fit reads as
// unknown, and only the fixed words above are kept.
export function readEvidence(value) {
  const read = readCheckEvidence(value);
  const raw = (Array.isArray(value?.checks) ? value.checks : []).filter(isOurs);
  let at = 0;
  const checks = read.checks.map((entry) => {
    if (!isOurs(entry)) return entry;
    const given = raw[at];
    at += 1;
    return {
      ...entry,
      outcome: ARCHITECTURE_OUTCOMES.includes(given?.outcome) ? given.outcome : "unknown",
      mode: MODES.includes(given?.mode) ? given.mode : null,
      reason: ARCHITECTURE_REASONS.includes(given?.reason) ? given.reason : null,
    };
  });
  return { ...read, checks };
}

// The architecture check's entry in evidence that has been read, or null when it holds none.
export function architectureCheck(evidence) {
  return (evidence?.checks ?? []).find(isOurs) ?? null;
}

// --- what the record and the next try are told ---

// True when the gate's facts say that a required check failed. It follows the policy's own reading of
// "required": a declaration that does not say "required: false", exactly, is required.
// The record uses it to name the step a run ended at after two tries.
export function requiredCheckFailed(facts) {
  const declared = facts?.settings?.checks?.architecture;
  return declared !== undefined && declared?.required !== false && facts?.architecture_check?.result === "failed";
}

// The command's output is free text, so it travels by the rule in docs/free-text.md, as the check
// command's does: the checks job screens the end of it and writes a block beside the exit status, and a
// later job takes text only from a block that says "kept". This gives the command's result file in the
// form lib/free-text.mjs reads one: whether the command passed, and the block. Null when there is no file.
export function outputOf(file) {
  return isObject(file) ? { passed: exitStatus(file.exit_code) === 0, diagnostic: file.diagnostic } : null;
}

// The most characters of each output when the next try is told about two. With the line between them and
// the lines that say how much was cut, both fit in the 6,000 characters the prompt takes (lib/prompt.mjs).
export const SHARED_ROOM = 2800;
const BETWEEN = "[The check command failed as well. The end of its output follows.]";

// What the next try is told when the gate sends a run back for this check, in the same form as for a
// failed check command (feedbackFor in lib/decision.mjs): the reason, the check's name and exit status,
// and the end of the command's own output. Null for any other answer. `detail` holds the output only
// when the checks job wrote down that its screen found nothing in it. Otherwise it is empty, and
// `left_out` says why in a fixed word. The text is from a command, so the prompt fences it like any other.
// When the check command failed as well, the next try is told about both, in half the room each: it has
// one try left, and the gate would name only this check. `also_failed` then names the check command,
// with its exit code and why its output is left out, when it is. Each output is read from its own block.
export function architectureFeedback({ decision, file, checks }) {
  if (decision?.result !== "try_again" || decision.reason !== "architecture_check_failed") return null;
  // A file that cannot be read has no block, so its output reads as not screened.
  const own = readDiagnostic(outputOf(file) ?? { passed: false });
  const told = { reason: decision.reason, check: { name: ARCHITECTURE_CHECK.name, exit_code: exitStatus(file?.exit_code) } };
  if (checks?.passed !== false) return { ...told, detail: diagnosticText(own), left_out: own.reason ?? null };
  const other = readDiagnostic(checks);
  const first = diagnosticText(diagnosticEnd(own, SHARED_ROOM));
  const second = diagnosticText(diagnosticEnd(other, SHARED_ROOM));
  const detail = [first, second === "" ? "" : `${BETWEEN}\n${second}`].filter((part) => part !== "").join("\n\n");
  const also = { name: FACTORY_CHECK.name, exit_code: Number.isSafeInteger(checks.exit_code) ? checks.exit_code : null, left_out: other.reason ?? null };
  return { ...told, detail, left_out: own.reason ?? null, also_failed: also };
}

// --- the words in the comments ---

export const DECLARED_LABEL = "Architecture check, as the settings declare it";
export const OBSERVED_LABEL = "Architecture check, as the checks job reported it";

const OUTCOME_WORDS = { passed: "passed", failed: "failed", inconclusive: "inconclusive", conflicting: "conflicting", not_run: "not run", no_result: "no result", unknown: "unknown" };
export const REASON_WORDS = {
  command_did_not_end_normally: "its exit status was above 125, so the command was not found, could not be started or was stopped",
  exit_status_not_readable: "the exit status could not be read",
  tested_commit_not_known: "the commit the checks job tested is not known",
  checks_job_did_not_succeed: "the checks job did not end normally",
  accounts_differ: "the job's output and its result file do not say the same",
  one_account_missing: "the job's output or its result file is missing",
  checks_job_skipped: "the checks job was skipped",
  nothing_reported: "the checks job reported nothing for it",
};

// The declaration in words. Only "required: false" is advisory, as in the policy.
export function declaredLine(declared) {
  const mode = MODES.includes(declared?.mode) ? "run as a dedicated command" : `in a mode the factory does not know${typeof declared?.mode === "string" && CODE_WORD.test(declared.mode) ? ` (${plain(declared.mode)})` : ""}`;
  if (declared?.required === false) return `advisory, ${mode}`;
  return `${declared?.required === true ? "required" : "held as required"}, ${mode}`;
}

// The observed result in words. Only a pass or a failure is given a commit.
export function observedLine(check) {
  const words = OUTCOME_WORDS[check?.outcome] ?? OUTCOME_WORDS.unknown;
  if (["passed", "failed"].includes(check?.outcome)) return check.tested_commit ? `${words}, for commit \`${shortCommit(check.tested_commit)}\`` : `${words}, tested commit unknown`;
  return REASON_WORDS[check?.reason] ? `${words}: ${REASON_WORDS[check.reason]}` : words;
}

// The two rows for the gate's comment: what the settings declare, and what the checks job reported.
// None when nothing is declared, so a repo without the block gets the comment it got before.
export function architectureRows({ declared, evidence }) {
  if (declared === undefined) return [];
  return [
    [DECLARED_LABEL, declaredLine(declared)],
    [OBSERVED_LABEL, observedLine(architectureCheck(evidence))],
  ];
}

// The sentences under the facts. They say what the command is, what the factory knows about it and what it
// does not, whether the result is for the pull request's head, and what the settings make of it.
export function architectureNotes({ declared, evidence }) {
  if (declared === undefined) return [];
  const check = architectureCheck(evidence);
  const head = evidence?.pull_request?.head_commit ?? null;
  const notes = [
    "The architecture check is the command under `checks.architecture` in this repo's settings file on the default branch. The factory's checks job runs it before the general check command and reads its exit status. The factory does not know what the command checks, or how many checks it ran.",
  ];
  if (["passed", "failed"].includes(check?.outcome) && head) {
    if (!check.tested_commit) notes.push("The commit the architecture check command tested is unknown. Nothing shows that it tested the pull request head.");
    else if (check.tested_commit !== head) notes.push(`The architecture check command tested \`${shortCommit(check.tested_commit)}\`. The pull request head was \`${shortCommit(head)}\` when the gate decided, and the command did not test that commit.`);
  }
  notes.push(
    declared?.required === false
      ? "The settings declare this check as advisory. No rule reads its result, and it changes no answer."
      : "The settings require this check. The gate gives \"would merge\" only when the checks job reported a pass for the pull request head. A failure for that commit can be sent back to the agent once. Anything else goes to a person.",
  );
  return notes;
}
