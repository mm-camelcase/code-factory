// Where a target repo's architecture check stands on one try, in one fixed word.
// A passing check command and a repo that declares no architecture check can sit side by side. So can a
// declared check and a checks job that never ran it. This file names those cases apart, for the person
// reading the pull request and for a reader that compares runs.
// It adds no rule and decides nothing. It reads the same two things the policy reads, kept apart as
// lib/architecture.mjs keeps them: what the settings declare, and what the checks job reported. The state
// it gives says "verified passed" or "failed" only where the policy's own rules would count the report:
// the declared mode, and the commit that is the pull request's head when the gate decides.
// Plain functions: no files and no clock.

import { ARCHITECTURE_CHECK, ARCHITECTURE_REASONS, architectureCheck, declaredFacts, MODES, REASON_WORDS, readEvidence as readChecks } from "./architecture.mjs";
import { fullCommit, readRunPage } from "./checks.mjs";
import { shortCommit } from "./text.mjs";

// The states, in the order a reader meets them.
//   unconfigured     the settings were read and declare no architecture check
//   missing          a check is declared and there is no result for it: the checks job was skipped, or it
//                    reported nothing. The result of the check command never stands in for it.
//   inconclusive     a check is declared and something was reported, and it gives no answer that counts
//   stale            the command passed or failed for a commit that is not the pull request's head now
//   failed           the command failed for the commit that is the pull request's head
//   verified_passed  the command passed for the commit that is the pull request's head
//   unknown          this evidence does not say. It is what a record from before version 12 reads as.
export const STATES = ["unconfigured", "missing", "inconclusive", "stale", "failed", "verified_passed", "unknown"];

// What the settings ask for. "held_as_required" is a declaration that does not say true or false: the
// policy holds it as required. "none" is settings that were read and declare nothing.
export const REQUIREMENTS = ["required", "advisory", "held_as_required", "none", "unknown"];

// Why the state is what it is. The reasons of lib/architecture.mjs, and six of this file's own.
export const STATUS_REASONS = [...ARCHITECTURE_REASONS, "nothing_declared", "settings_not_read", "not_the_declared_mode", "head_not_known", "tested_commit_is_not_head", "not_recorded"];

// The reasons each state can carry. A state is never written, and never read back, with a reason from another row.
export const STATE_REASONS = {
  unconfigured: ["nothing_declared"],
  missing: ["checks_job_skipped", "nothing_reported"],
  inconclusive: ["command_did_not_end_normally", "exit_status_not_readable", "tested_commit_not_known", "checks_job_did_not_succeed", "accounts_differ", "one_account_missing", "not_the_declared_mode", "head_not_known"],
  stale: ["tested_commit_is_not_head"],
  failed: ["exit_status_not_zero"],
  verified_passed: ["exit_status_zero"],
  unknown: ["settings_not_read", "not_recorded"],
};

// The page a repo is pointed to when it declares no check: the section it can copy into its own guide.
// That page also says how a check is named in the settings. A fixed link to this project's own page.
export const TEMPLATE_LINK = "https://github.com/mm-camelcase/code-factory/blob/main/docs/architecture-section.md";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const NOT_RECORDED = { requirement: "unknown", check: null, state: "unknown", reason: "not_recorded", tested_commit: null, head_commit: null, evidence_link: null };

// --- built by the gate when it decides ---

// `settings` is the settings file as the task job read it from the default branch, or null when the gate
// was given none. `entry` is what lib/architecture.mjs built from the checks job's two accounts, or null
// when the settings declare no check. `headCommit` is the pull request's head, read from GitHub now.
// `runLink` is the page of this run, built from the runner's own values, or null.
// A commit is given only with a pass or a failure, as in the gate's comment. The link is given only when
// a check is declared: it is where the checks job and its log are.
export function architectureStatus({ settings, entry, headCommit, runLink }) {
  const head = fullCommit(headCommit);
  if (!isObject(settings)) return { ...NOT_RECORDED, reason: "settings_not_read", head_commit: head };
  const raw = settings.checks?.architecture;
  if (raw === undefined) return { ...NOT_RECORDED, requirement: "none", state: "unconfigured", reason: "nothing_declared", head_commit: head };
  // The declaration in the form the policy reads it. Only "required: false", exactly, is advisory.
  const declared = declaredFacts(raw);
  const requirement = declared.required === true ? "required" : declared.required === false ? "advisory" : "held_as_required";
  const found = stateOf({ mode: declared.mode, entry, head });
  // A report whose result and reason do not go together is not one this file knows how to read.
  const [state, reason] = STATE_REASONS[found[0]].includes(found[1]) ? found : ["unknown", "not_recorded"];
  const ended = state !== "unknown" && ["passed", "failed"].includes(entry?.outcome);
  return { requirement, check: ARCHITECTURE_CHECK.name, state, reason, tested_commit: ended ? fullCommit(entry.tested_commit) : null, head_commit: head, evidence_link: runLink ?? null };
}

// The state and its reason, for a declared check. The four tests on a pass or a failure are the policy's own
// (`architecture_evidence_counts` in policy/gate.rego): the mode that was declared, a commit that was tested,
// a head to hold it against, and the two being the same commit.
function stateOf({ mode, entry, head }) {
  if (!entry) return ["unknown", "not_recorded"];
  switch (entry.outcome) {
    case "not_run":
    case "no_result":
      return ["missing", entry.reason];
    case "inconclusive":
    case "conflicting":
      return ["inconclusive", entry.reason];
    case "passed":
    case "failed": {
      const tested = fullCommit(entry.tested_commit);
      if (!MODES.includes(mode) || entry.mode !== mode) return ["inconclusive", "not_the_declared_mode"];
      if (tested === null) return ["inconclusive", "tested_commit_not_known"];
      if (head === null) return ["inconclusive", "head_not_known"];
      if (tested !== head) return ["stale", "tested_commit_is_not_head"];
      return entry.outcome === "passed" ? ["verified_passed", "exit_status_zero"] : ["failed", "exit_status_not_zero"];
    }
    default:
      return ["unknown", "not_recorded"];
  }
}

// The evidence the gate writes down, with the status beside the checks. It feeds no rule.
export function withStatus(evidence, status) {
  return { ...evidence, architecture_status: status };
}

// --- reading it back ---

// Reads evidence back, from the gate's file or from a record, with the status when it holds one.
// Everything else is read by lib/architecture.mjs, as before. Only fixed words, full commit ids and one
// link in the form of a run's page are kept. Evidence that holds no status gets none: see statusOf.
// A status is never taken alone. One that says a pass, a failure or a stale result is kept only when the
// check's own entry in the same evidence says so too, for the same commits. A status that does not hold
// together with the rest of the evidence is not read in part: every field of it reads as unknown.
export function readEvidence(value) {
  const read = readChecks(value);
  const given = value?.architecture_status;
  if (!isObject(given)) return read;
  const status = {
    requirement: REQUIREMENTS.includes(given.requirement) ? given.requirement : "unknown",
    check: given.check === ARCHITECTURE_CHECK.name ? given.check : null,
    state: STATES.includes(given.state) ? given.state : "unknown",
    reason: STATUS_REASONS.includes(given.reason) ? given.reason : "not_recorded",
    tested_commit: fullCommit(given.tested_commit),
    head_commit: fullCommit(given.head_commit),
    evidence_link: readRunPage(given.evidence_link),
  };
  return { ...read, architecture_status: backed(status, read) ? status : { ...NOT_RECORDED, head_commit: read.pull_request.head_commit } };
}

// True when the status holds together, and the rest of the evidence bears it out.
function backed(status, evidence) {
  const entry = architectureCheck(evidence);
  const head = evidence.pull_request.head_commit;
  const declared = !["none", "unknown"].includes(status.requirement);
  const ended = ["passed", "failed"].includes(entry?.outcome);
  // A result that can count: the command ended, for a commit that is known, in a mode the factory runs.
  const counts = ended && entry.tested_commit !== null && MODES.includes(entry.mode);
  // The reason has to be one the state can carry. The check's name and the link go with a declared check only.
  if (!STATE_REASONS[status.state].includes(status.reason)) return false;
  if ((status.requirement === "none") !== (status.state === "unconfigured")) return false;
  if ((status.check !== null) !== declared || (!declared && status.evidence_link !== null)) return false;
  // The two commits have to be the ones the rest of the evidence holds.
  if (status.head_commit !== head) return false;
  if (status.tested_commit !== (ended && status.state !== "unknown" ? entry.tested_commit : null)) return false;
  switch (status.state) {
    case "unconfigured":
      return entry === null;
    case "verified_passed":
      return counts && entry.outcome === "passed" && entry.tested_commit === head;
    case "failed":
      return counts && entry.outcome === "failed" && entry.tested_commit === head;
    case "stale":
      return counts && head !== null && entry.tested_commit !== head;
    case "missing":
      return ["not_run", "no_result"].includes(entry?.outcome) && entry.reason === status.reason;
    case "inconclusive":
      return entry !== null;
    default:
      return true;
  }
}

// The status in evidence that has been read. Evidence that holds none reads as unknown in every field.
// Nothing is worked out in its place from the rest of a record.
export function statusOf(evidence) {
  return evidence?.architecture_status ?? NOT_RECORDED;
}

// --- the words in the comments ---

export const STATUS_LABEL = "Architecture check";

const STATE_WORDS = {
  unconfigured: "unconfigured",
  missing: "configured, no result",
  inconclusive: "inconclusive",
  stale: "stale",
  failed: "failed",
  verified_passed: "verified passed",
  unknown: "unknown",
};
const REQUIREMENT_WORDS = { required: "required", advisory: "advisory", held_as_required: "held as required", none: "none declared", unknown: "not known" };
const WHY_WORDS = {
  ...REASON_WORDS,
  exit_status_zero: "for the pull request head",
  exit_status_not_zero: "for the pull request head",
  nothing_declared: "this repo's settings declare no architecture check",
  settings_not_read: "the gate was given no settings to read",
  not_the_declared_mode: "the result is not for the mode the settings declare",
  head_not_known: "there is no pull request head to hold the result against",
  tested_commit_is_not_head: "the command tested a commit that is not the pull request head",
  not_recorded: "the evidence on record does not say",
};

// The row for the gate's comment and the closing comment: the state first, then each field under a label
// of its own, so the meaning is still there when the Markdown is read as plain text.
// `evidence` is evidence that has been read. Every word comes from the fixed lists above.
export function statusRow(evidence) {
  const status = statusOf(evidence);
  const words = STATE_WORDS[status.state] ?? STATE_WORDS.unknown;
  const why = WHY_WORDS[status.reason];
  const joined = why === undefined ? words : ["verified_passed", "failed"].includes(status.state) ? `${words}, ${why}` : `${words}: ${why}`;
  const parts = [joined, `Requirement: ${REQUIREMENT_WORDS[status.requirement] ?? REQUIREMENT_WORDS.unknown}`];
  if (status.check !== null) {
    const head = status.head_commit ? `\`${shortCommit(status.head_commit)}\`` : evidence?.pull_request?.opened === false ? "none, no pull request was opened" : "unknown";
    parts.push(`Check: ${status.check}`, `Tested commit: ${status.tested_commit ? `\`${shortCommit(status.tested_commit)}\`` : "none"}`, `Pull request head: ${head}`);
    if (status.evidence_link) parts.push(`Evidence: [this run of the factory](${status.evidence_link})`);
  }
  return [STATUS_LABEL, parts.join(". ")];
}

// The sentences under the facts, for the two states a passing check command could be taken to cover.
// A repo that declares no check is pointed to the section it can copy into its own guide.
// Neither sentence uses the word for a good result: a comment on a try where nothing was verified never holds it.
export function statusNotes(evidence) {
  const { state } = statusOf(evidence);
  if (state === "unconfigured") {
    return [
      `This repo's settings file declares no architecture check, so the factory ran none. The result of the factory check command says nothing about one, and neither does a guide that describes the repo's layers. To write the repo's boundaries down and name a check for them, see [an architecture section for a repo's guide](${TEMPLATE_LINK}).`,
    ];
  }
  if (state === "missing") return ["The architecture check has no result on this try. The result of the factory check command does not stand in for it."];
  return [];
}
