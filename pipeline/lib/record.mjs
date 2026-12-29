// The record of one run: what each step found, every answer the gate gave,
// and the policy version that gave it. A plain record. It does not show tampering.

import { allow } from "./allowlist.mjs";
import { requiredCheckFailed } from "./architecture.mjs";
import { readEvidence } from "./architecture-status.mjs";
import { authorTestFailed } from "./author-test.mjs";
import { shapeCompletion } from "./completion.mjs";
import { shapeSize } from "./size.mjs";
import { shapeBudgetNote } from "./size-budget.mjs";

// Version 2 added where the agent ran (agent.place) and the hand-over check (apply.hand_over).
// Version 3 added two facts the gate reads: what happened to each file since the run began
// (gate.facts.changes_from_base) and the target repo's add-only list, when it has one.
// Version 4 added what is known about the checks the factory ran (check_evidence): each one's name,
// where its result came from, the commit it tested, when it ran and how it ended.
// Version 5 added how the agent step ended (apply.completion, and gate.facts.agent) and how the run
// ended: `terminal`, `last_decision` and `last_published_commit`. From this version `outcome` is the
// gate's answer on the run's last try, and null when that try left none. Before, it was the last
// answer any try gave, so a first try's "try again" could stand as the outcome of a run whose
// second try stopped.
// Version 6 added the kinds of protected path a change met, to every gate answer (protections),
// the target repo's protected list, when it has one, and the file a new file was copied from (copy_of).
// Version 7 added the reviewer's token counts to each try's review (review.tokens), as the reviewer's
// API reported them. The review step already wrote them down. The record left them out before.
// Version 8 added the size of the change to each try (apply.size, and gate.facts.size): the bytes of the
// patch against the transfer ceiling, the length of the whole change as the reviewer's diff against the
// review limit, the commit it was measured against, the tree that was measured, and whether it was within
// both limits. Sizes, limits, ids and fixed words only. The result file of a try whose patch was over
// the ceiling carries one more field, `transfer` (agent.transfer).
// Version 9 added the size budget to each try (apply.size_budget, and gate.facts.size_budget): the lines
// changed since the run began, split into handwritten production code, tests, documentation, generated
// code and lockfiles, the commit and the tree they were counted for, and, in the facts, the budget in
// force and the band the change fell in. Counts, ids and fixed words only.
// Version 10 keeps less. The task, the agent's result, the check command's result and the review now go
// through the allowlist (lib/allowlist.mjs): numbers, fixed words, ids and one link. The task's title, the
// agent's summary and note, and the reviewer's summary are no longer kept. Each of the four blocks gained
// `left_out`, the names of the fields that held something and were not kept. `checks.output` and
// `review.words` say what became of the check command's output and of the reviewer's words: passed on,
// left out and why, or none. The facts the gate read and its answers are kept as before.
// Version 11 added the target repo's architecture check, for a repo whose settings declare one. What the
// settings declare is kept with the facts the gate read (gate.facts.settings.checks.architecture: the flag
// and the mode, never the command). What the checks job reported is kept twice: as a fact the gate read
// (gate.facts.architecture_check) and as one more entry in check_evidence, which carries two fields the
// other entry does not have, `mode` and `reason`. A try whose checks job left a result file for the command
// has one more block, `architecture`, built through the allowlist like the four of version 10: what
// became of the command's output (passed on, left out and why, or none) and `left_out`. Never the output,
// and not the exit status: that file is one of two accounts and code from the change can rewrite it, so how
// the command ended is kept only as the result the gate read. A record of a repo that declares no check
// has none of these.
// Version 12 added where the target repo's architecture check stands on each try that reached the gate
// (check_evidence.architecture_status), for a repo that declares a check and for a repo that declares none:
// the requirement, the check's name, one state from a fixed list, a fixed reason, the commit that was
// tested, the pull request's head when the gate decided, and a link to the run's own page. Fixed words,
// ids and one link. A record from before this version holds no such block, and reads as unknown.
// Version 13 added what came of a test the author asked for before anything was published, for a repo whose
// settings switch such requests on. A try of such a repo that reached the gate has one more block,
// `author_test`, built through the allowlist: what was asked (none, `check` or refused, and a fixed word for
// why), whether the command ran (ran, skipped, interrupted or none), how it ended (passed or failed), a fixed
// reason, whether this try published anything, the try number, the exit code, the seconds it took, the time
// limit, the commit the run started from and its tree, the commit the patch was made against, the tree the
// apply job measured, the tree that was tested, and what became of the command's output. Never the output.
// The gate read four of those words and the yes or no (gate.facts.author_test). It is kept apart from `checks`
// and `check_evidence`, which are about the published commit. `terminal.stage` has one more word,
// "author_test". A record of a repo that has not switched requests on has none of these.
export const RECORD_VERSION = 13;

// Where a run can end, in the order the steps run. "not_known" is for a try that left nothing behind.
// "author_test" is the test the author asked for, which runs after the apply job's checks and before anything is written.
export const STAGES = ["agent", "apply", "author_test", "checks", "review", "gate", "not_known"];

// What a person does next. Fixed words, so a reader can count them. "none" is for a refusal that left
// no pull request: a refusal ends the run.
export const NEXT_ACTIONS = ["merge_by_hand", "decide_on_pull_request", "start_again_or_take_over", "none"];

// The record's own two reasons, for a run whose last try left no answer from the gate.
export const NO_ANSWER_REASONS = ["second_try_left_no_answer", "no_gate_answer"];

// The step each of the gate's reasons belongs to. Any other reason is the gate's own:
// every step that could run did, and the gate answered.
const STAGE_OF_REASON = {
  agent_run_interrupted: "agent",
  no_change: "agent",
  key_in_change: "apply",
  scan_result_missing: "apply",
  hand_over_not_accepted: "apply",
  change_not_reviewable_whole: "apply",
  author_test_failed: "author_test",
  author_test_not_verified: "author_test",
  checks_failed: "checks",
  architecture_check_failed: "checks",
  architecture_check_not_verified: "checks",
  reviewer_objection: "review",
  no_review: "review",
};

const REASON_CODE = /^[a-z0-9_]{1,64}$/;
const COMMIT = /^[0-9a-f]{7,64}$/;

// `tries` holds one entry per try, each with whatever that try's steps left behind.
export function buildRecord({ run, repo, startedBy, factoryCommit, task, tries }) {
  const kept = tries.filter((entry) => entry.agent || entry.apply || entry.gate).map(shapeTry);
  const answered = [...kept].reverse().find((entry) => entry.gate?.decision);
  const pullRequest = [...kept].reverse().find((entry) => entry.apply?.pull_request)?.apply.pull_request ?? null;
  const ended = howItEnded(kept, pullRequest);
  return {
    record_version: RECORD_VERSION,
    run,
    repo,
    mode: "practice mode",
    rehearsal: kept.some((entry) => entry.agent?.mode === "rehearsal"),
    started_by: startedBy,
    factory_commit: factoryCommit || null,
    task: allow("task", task),
    tries: kept,
    outcome: ended.outcome,
    last_decision: answered ? { try: answered.try, ...answered.gate.decision } : null,
    terminal: ended.terminal,
    pull_request: pullRequest,
    last_published_commit: lastPublishedCommit(kept),
  };
}

// The run's last try, and how it ended. A second try is due only when the first try's gate answered
// "try again". When it is due and left no answer, the run has no outcome: the first try's
// "try again" is kept in `last_decision`, and is never passed off as the final answer.
function howItEnded(kept, pullRequest) {
  const secondDue = kept.find((entry) => entry.try === 1)?.gate?.decision?.result === "try_again";
  const number = secondDue ? 2 : Math.max(1, ...kept.map((entry) => entry.try));
  const last = kept.find((entry) => entry.try === number);
  const decision = last?.gate?.decision ?? null;
  if (decision) {
    const terminal = { try: number, stage: stageOf(decision, last), reason: reasonCode(decision.reason), next: nextAction(decision.result, pullRequest) };
    return { outcome: { ...decision }, terminal };
  }
  const reason = secondDue ? "second_try_left_no_answer" : "no_gate_answer";
  return { outcome: null, terminal: { try: number, stage: last ? "gate" : "not_known", reason, next: nextAction(null, pullRequest) } };
}

// "Two tries used" is the one reason that three steps can cause: a test the author asked for on the second
// try, that try's checks, or its review. A required architecture check that failed is one of the checks.
// After a failed requested test nothing else ran on that try, so it is named first.
function stageOf(decision, entry) {
  if (decision.reason === "two_tries_used" && authorTestFailed(entry.gate.facts)) return "author_test";
  if (decision.reason === "two_tries_used") return entry.gate.facts?.checks?.passed === false || requiredCheckFailed(entry.gate.facts) ? "checks" : "review";
  return STAGE_OF_REASON[decision.reason] ?? "gate";
}

// Only a plain code goes on. A reason in any other form is not copied.
function reasonCode(reason) {
  return typeof reason === "string" && REASON_CODE.test(reason) ? reason : "other";
}

function nextAction(result, pullRequest) {
  if (pullRequest) return result === "would_merge" ? "merge_by_hand" : "decide_on_pull_request";
  return result === "refused" ? "none" : "start_again_or_take_over";
}

// The pull request's head commit, as GitHub gave it to the last gate that ran. When no gate read
// one, it is the last commit an apply job said it pushed. Null when nothing was pushed.
function lastPublishedCommit(kept) {
  for (const entry of [...kept].reverse()) {
    for (const commit of [entry.gate?.facts?.head_commit, entry.apply?.head_commit]) {
      if (typeof commit === "string" && COMMIT.test(commit)) return commit;
    }
  }
  return null;
}

function shapeTry(entry) {
  return {
    try: entry.try,
    agent: allow("agent", entry.agent),
    apply: entry.apply
      ? {
          hand_over: entry.apply.hand_over ?? null,
          completion: shapeCompletion(entry.apply.completion),
          changed_files: entry.apply.files ?? [],
          lines: entry.apply.lines ?? null,
          size: entry.apply.size === undefined || entry.apply.size === null ? null : shapeSize(entry.apply.size),
          size_budget: entry.apply.size_budget === undefined || entry.apply.size_budget === null ? null : shapeBudgetNote(entry.apply.size_budget),
          scan: entry.apply.scan ?? null,
          head_commit: entry.apply.head_commit || null,
          pull_request: entry.apply.pull_request || null,
        }
      : null,
    checks: allow("checks", entry.checks),
    // Only for a try whose checks job left a result file for the architecture check command.
    ...(entry.architecture === undefined || entry.architecture === null ? {} : { architecture: allow("architecture", entry.architecture) }),
    // Only for a try of a repo that lets the author ask for a test, when its gate wrote down what came of it.
    ...(entry.author_test === undefined || entry.author_test === null ? {} : { author_test: allow("author_test", entry.author_test) }),
    check_evidence: entry.check_evidence ? readEvidence(entry.check_evidence) : null,
    review: allow("review", entry.review),
    gate: entry.gate ? { facts: entry.gate.facts, decision: entry.gate.decision } : null,
  };
}
