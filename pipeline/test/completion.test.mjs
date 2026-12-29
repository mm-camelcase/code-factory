// Tests for how the agent step ended: interrupted work, a hand-over that fails its check, and a
// finished run that changes nothing are three different things, and only complete work is written.
// Run with: node --test pipeline/test/*.test.mjs
//
// The workflow cannot be run here. The tests in the second half take the apply job's and the gate
// job's own step lines out of try.yml and run them on this machine, in a made-up repo, with stand-ins
// for the scanner and for the GitHub command line. A stand-in notes every call, so a test can count
// what would have been written to GitHub. That is a test on this machine. It is not a run on GitHub.
// They need the `opa` binary (set OPA to its path, or have it on PATH), bash, git, jq and GNU env.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { agentFacts, completionOf, isComplete, JOB_RESULTS, shapeCompletion, stopReason } from "../lib/completion.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { checkHandOver, stamp } from "../lib/handover.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { buildRecord, NEXT_ACTIONS, NO_ANSWER_REASONS, RECORD_VERSION, STAGES } from "../lib/record.mjs";
import { closingComment, gateComment } from "../lib/render.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(here, "..", "bin", name);
const policy = join(root, "policy");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

const baseCommit = "a".repeat(40);
const places = [{ id: "github-hosted", status: "practice mode" }];
const reported = (changes = {}) => ({ ...stamp({ mode: "model", finished: true }, { place: "github-hosted", baseCommit }), ...changes });
const checkedAs = (result) => checkHandOver(result, { baseCommit, places });
const DONE = { job: "success", hand_over_accepted: true, finished: true, complete: true };

// --- the three facts ---

test("the check and the completion are separate: a well-formed hand-over can say the run did not finish", () => {
  const result = reported({ finished: false });
  const checked = checkedAs(result);
  assert.equal(checked.accepted, true);
  assert.deepEqual(completionOf({ agentJob: "success", checked, result }), { job: "success", hand_over_accepted: true, finished: false, complete: false });
});

test("work is complete only when the job succeeded, the hand-over was accepted and it says the run finished", () => {
  const result = reported();
  assert.deepEqual(completionOf({ agentJob: "success", checked: checkedAs(result), result }), DONE);
  for (const agentJob of ["failure", "cancelled", "skipped"]) {
    assert.deepEqual(completionOf({ agentJob, checked: checkedAs(result), result }), { ...DONE, job: agentJob, complete: false });
  }
});

test("a fact that is not known is left out, and is never read as good news", () => {
  const result = reported();
  // No job result, or a word GitHub does not use: the hand-over's own word is not enough.
  for (const agentJob of [undefined, "", "Success", "true", "ok"]) {
    assert.deepEqual(completionOf({ agentJob, checked: checkedAs(result), result }), { hand_over_accepted: true, finished: true, complete: false });
  }
  // No check at all: nothing is known about the hand-over, and `finished` is not read from a file nobody checked.
  assert.deepEqual(completionOf({ agentJob: "success", checked: undefined, result }), { job: "success", complete: false });
  assert.deepEqual(completionOf({}), { complete: false });
});

test("`finished` is read only from a hand-over that passed its check", () => {
  const wrongBase = reported({ base_commit: "b".repeat(40) });
  const noMode = reported({ mode: undefined });
  const notBoolean = reported({ finished: "true" });
  for (const result of [wrongBase, noMode, notBoolean, null]) {
    const found = completionOf({ agentJob: "success", checked: checkedAs(result), result });
    assert.deepEqual(found, { job: "success", hand_over_accepted: false, complete: false });
  }
});

test("the reason work is not written follows the policy's order: the job first, then the check, then the run", () => {
  assert.equal(stopReason(DONE), null);
  assert.equal(stopReason({ job: "failure", hand_over_accepted: false }), "agent_run_interrupted");
  assert.equal(stopReason({ hand_over_accepted: true, finished: true }), "agent_run_interrupted");
  assert.equal(stopReason({ job: "success", hand_over_accepted: false }), "hand_over_not_accepted");
  assert.equal(stopReason({ job: "success" }), "hand_over_not_accepted");
  assert.equal(stopReason({ job: "success", hand_over_accepted: true, finished: false }), "agent_run_interrupted");
  assert.equal(stopReason({ job: "success", hand_over_accepted: true }), "agent_run_interrupted");
  assert.equal(stopReason(undefined), "agent_run_interrupted");
  for (const found of [DONE, {}, { job: "success" }, { job: "success", hand_over_accepted: true, finished: false }]) {
    assert.equal(stopReason(found) === null, isComplete(found));
  }
});

// --- what the gate is given ---

test("the gate is always told how the agent step ended, even when nothing is known", () => {
  assert.deepEqual(gateFacts({ tryNumber: 1 }), { tries: 1, agent: {} });
  assert.deepEqual(gateFacts({}), { agent: {} });
  assert.deepEqual(gateFacts({ tryNumber: 1, agentJob: "success", completion: DONE }).agent, { job: "success", hand_over_accepted: true, finished: true });
});

test("the gate's facts hold only values in their fixed form", () => {
  assert.deepEqual(agentFacts({ agentJob: "failure", completion: null }), { job: "failure" });
  assert.deepEqual(agentFacts({ agentJob: "done", completion: { hand_over_accepted: "yes", finished: 1, complete: true } }), {});
  assert.deepEqual(agentFacts({ agentJob: "success", completion: { job: "success", hand_over_accepted: true, finished: false } }), { job: "success", hand_over_accepted: true, finished: false });
  // The apply job's own "complete" is not a fact for the gate. The policy works it out again from the three.
  assert.equal("complete" in agentFacts({ agentJob: "success", completion: DONE }), false);
});

test("the two jobs' views of the agent's job have to match, or the fact is left out", () => {
  const noted = { job: "failure", hand_over_accepted: true, finished: true, complete: false };
  // The apply job was told "failure" and the gate job "success", or the other way round: neither is believed.
  assert.deepEqual(agentFacts({ agentJob: "success", completion: noted }), { hand_over_accepted: true, finished: true });
  assert.deepEqual(agentFacts({ agentJob: "failure", completion: DONE }), { hand_over_accepted: true, finished: true });
  // A note that does not say is not a match either.
  assert.deepEqual(agentFacts({ agentJob: "success", completion: { hand_over_accepted: true, finished: true } }), { hand_over_accepted: true, finished: true });
  // With no note at all there is nothing to match. The gate job's own view stands, and the hand-over is not known.
  assert.deepEqual(agentFacts({ agentJob: "success", completion: undefined }), { job: "success" });
  assert.deepEqual(agentFacts({ agentJob: "success", completion: "accepted" }), { job: "success" });
});

// --- the policy and the apply job's rule agree ---

// Asks the real policy about many fact sets in one call.
function decide(cases) {
  const query = "[d | some c in input.cases; d := data.factory.gate.decision with input as c]";
  const printed = execFileSync(opa, ["eval", "--format=json", "--data", policy, "--stdin-input", query], { input: JSON.stringify({ cases }), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(printed).result[0].expressions[0].value;
}

const commit = "c".repeat(40);
const allClear = { tryNumber: 1, headCommit: commit, changedFiles: ["src/a.txt"], scan: { key_found: false }, checks: { passed: true }, review: { verdict: "approve", commit }, settings: { tiers: { low: ["src/**"] } } };

test("whatever the apply job would not write, the gate never passes and never retries", { skip: !hasOpa }, () => {
  const results = [reported(), reported({ finished: false }), reported({ base_commit: "b".repeat(40) }), reported({ place: undefined }), reported({ finished: undefined }), null];
  const grid = [];
  for (const agentJob of [...JOB_RESULTS, undefined, "ok"]) {
    for (const result of results) {
      for (const checked of [checkedAs(result), undefined]) {
        const completion = completionOf({ agentJob, checked, result });
        for (const more of [{}, { tryNumber: 2 }, { checks: { passed: false }, review: null }, { changedFiles: [] }, { changedFiles: ["deploy/prod.yaml"] }]) {
          grid.push({ completion, facts: gateFacts({ ...allClear, ...more, agentJob, completion }) });
        }
      }
    }
  }
  const answers = decide(grid.map((one) => one.facts));
  assert.equal(answers.length, grid.length);
  let stopped = 0;
  grid.forEach(({ completion }, index) => {
    const { result, reason } = answers[index];
    if (completion.complete) {
      assert.ok(!["agent_run_interrupted", "hand_over_not_accepted"].includes(reason), JSON.stringify(grid[index]));
      return;
    }
    stopped += 1;
    assert.equal(result, "needs_person", JSON.stringify(grid[index]));
    assert.equal(reason, stopReason(completion), JSON.stringify(grid[index]));
  });
  assert.ok(stopped > 300 && stopped < grid.length);
});

test("a finished run gets the answers that facts with no agent block get", { skip: !hasOpa }, () => {
  const more = [{}, { tryNumber: 2 }, { checks: { passed: false }, review: null }, { tryNumber: 2, checks: { passed: false }, review: null }, { changedFiles: [] }, { changedFiles: ["deploy/prod.yaml"] }, { review: { verdict: "changes_requested", commit } }, { headCommit: "d".repeat(40) }, { review: null }, { scan: null }, { scan: { key_found: true } }];
  const withBlock = more.map((one) => gateFacts({ ...allClear, ...one, agentJob: "success", completion: DONE }));
  const without = withBlock.map(({ agent: _agent, ...older }) => older);
  assert.deepEqual(decide(withBlock), decide(without));
  assert.deepEqual(decide(withBlock).map((answer) => answer.reason), ["low_risk_all_clear", "low_risk_all_clear", "checks_failed", "two_tries_used", "no_change", "higher_risk_tier", "reviewer_objection", "review_for_older_commit", "no_review", "scan_result_missing", "key_in_change"]);
});

// --- the words a person reads ---

const stopDecision = (reason) => ({ result: "needs_person", reason, tier: "low", policy_version: "0.5.0" });

test("the gate's comment says how the agent run ended, and that nothing was written", () => {
  const interrupted = { job: "success", hand_over_accepted: true, finished: false };
  const first = gateComment({ tryNumber: 1, decision: stopDecision("agent_run_interrupted"), facts: { agent: interrupted, changed_files: [] }, completion: { ...interrupted, complete: false } });
  assert.match(first, /### Policy gate: needs a person/);
  assert.match(first, /Reason: agent run interrupted\. Try 1 of 2\./);
  assert.match(first, /\| Agent run \| did not finish \|/);
  assert.match(first, /The agent run did not finish, or there is no proof that it did\. Nothing from this try was written\. There is no pull request\. This is never sent back to the agent\./);

  const head = "c1".repeat(20);
  const second = gateComment({ tryNumber: 2, decision: stopDecision("agent_run_interrupted"), facts: { agent: { job: "failure" }, head_commit: head }, completion: { job: "failure", hand_over_accepted: false, complete: false } });
  assert.match(second, /\| Agent run \| its job did not end normally \(failure\) \|/);
  assert.match(second, /Nothing from this try was written\. The pull request still ends at commit `c1c1c1c`\./);

  const rejected = gateComment({ tryNumber: 1, decision: stopDecision("hand_over_not_accepted"), facts: { agent: { job: "success", hand_over_accepted: false } }, completion: { job: "success", hand_over_accepted: false, complete: false } });
  assert.match(rejected, /Reason: hand over not accepted\./);
  assert.match(rejected, /\| Agent run \| hand-over not accepted \|/);
  assert.match(rejected, /The agent's hand-over did not pass its check, or no check is on record\. Nothing from this try was written\./);
});

test("the gate's comment claims that nothing was written only when the apply job's note says so", () => {
  const comment = gateComment({ tryNumber: 1, decision: stopDecision("hand_over_not_accepted"), facts: { agent: { job: "success" } }, completion: null });
  assert.doesNotMatch(comment, /Nothing from this try was written/);
  assert.match(comment, /\| Agent run \| no hand-over check on record \|/);
  assert.match(comment, /The apply job left no note, so whether this try wrote anything is not known\./);
});

test("the gate's comment says nothing about a stop when the agent run finished", () => {
  const decision = { result: "would_merge", reason: "low_risk_all_clear", tier: "low", policy_version: "0.5.0" };
  const comment = gateComment({ tryNumber: 1, decision, facts: { agent: { job: "success", hand_over_accepted: true, finished: true }, changed_files: ["src/a"], head_commit: commit }, checks: { passed: true }, completion: DONE });
  assert.match(comment, /\| Agent run \| finished \|/);
  assert.doesNotMatch(comment, /did not finish|did not pass its check|Nothing from this try/);
  // Facts written before the agent block existed say nothing about it.
  assert.match(gateComment({ tryNumber: 1, decision, facts: { changed_files: ["src/a"] } }), /\| Agent run \| not recorded \|/);
  assert.match(gateComment({ tryNumber: 1, decision: stopDecision("agent_run_interrupted"), facts: { agent: {} } }), /\| Agent run \| how its job ended is not known \|/);
  assert.match(gateComment({ tryNumber: 1, decision: stopDecision("agent_run_interrupted"), facts: { agent: { job: "success", hand_over_accepted: true } } }), /\| Agent run \| not known to have finished \|/);
});

// --- the record ---

const task = { number: 7, title: "Forecast shows the wrong day", url: "https://example.test/7" };
const run = { id: 1, attempt: 1, url: "https://example.test/run/1" };
const record = (tries) => buildRecord({ run, repo: "o/r", startedBy: "owner", factoryCommit: "f00", task, tries });
const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.5.0" });
const c1 = "c1".repeat(20);
const c2 = "c2".repeat(20);
const firstTry = (decision, more = {}) => ({ try: 1, agent: { mode: "model" }, apply: { files: ["src/a"], head_commit: c1, pull_request: 12, completion: DONE }, gate: { facts: { tries: 1, head_commit: c1 }, decision }, ...more });

test("the record says where a run ended and why, apart from the gate's last answer", () => {
  const merged = record([firstTry(answer("would_merge", "low_risk_all_clear"))]);
  assert.equal(merged.record_version, 13);
  assert.equal(RECORD_VERSION, 13);
  assert.deepEqual(merged.terminal, { try: 1, stage: "gate", reason: "low_risk_all_clear", next: "merge_by_hand" });
  assert.deepEqual(merged.last_decision, { try: 1, ...answer("would_merge", "low_risk_all_clear") });
  assert.deepEqual(merged.outcome, answer("would_merge", "low_risk_all_clear"));
  assert.equal(merged.last_published_commit, c1);
  assert.deepEqual(merged.tries[0].apply.completion, DONE);
});

test("each of the gate's reasons ends a run at one step", () => {
  const stageFor = (reason, facts = {}) => record([{ try: 1, agent: { mode: "model" }, apply: null, gate: { facts, decision: answer("needs_person", reason) } }]).terminal.stage;
  assert.equal(stageFor("agent_run_interrupted"), "agent");
  assert.equal(stageFor("no_change"), "agent");
  assert.equal(stageFor("hand_over_not_accepted"), "apply");
  assert.equal(stageFor("key_in_change"), "apply");
  assert.equal(stageFor("scan_result_missing"), "apply");
  assert.equal(stageFor("no_review"), "review");
  assert.equal(stageFor("two_tries_used", { checks: { passed: false } }), "checks");
  assert.equal(stageFor("two_tries_used", { checks: { passed: true } }), "review");
  for (const reason of ["higher_risk_tier", "tries_not_valid", "review_for_older_commit", "no_rule_matched", "a_reason_from_a_later_policy"]) assert.equal(stageFor(reason), "gate");
});

test("a stop with no pull request says so, and names the next step for a person", () => {
  const stopped = record([{ try: 1, agent: { mode: "model", finished: false }, apply: { files: [], completion: { job: "success", hand_over_accepted: true, finished: false, complete: false } }, gate: { facts: { tries: 1, agent: { job: "success", hand_over_accepted: true, finished: false } }, decision: answer("needs_person", "agent_run_interrupted") } }]);
  assert.deepEqual(stopped.terminal, { try: 1, stage: "agent", reason: "agent_run_interrupted", next: "start_again_or_take_over" });
  assert.equal(stopped.pull_request, null);
  assert.equal(stopped.last_published_commit, null);
  const comment = closingComment({ record: stopped });
  assert.match(comment, /### code-factory: needs a person/);
  assert.match(comment, /Reason: agent run interrupted\./);
  assert.match(comment, /Ended at: the agent run, on try 1\./);
  assert.match(comment, /No pull request was opened\./);
  assert.match(comment, /Next: no pull request is on record\. A person reads the reason, then starts a new run or does the task by hand\./);
});

test("a second try that stops: the record names the pull request and its last published commit", () => {
  const second = { try: 2, agent: { mode: "model", finished: false }, apply: { files: [], completion: { job: "success", hand_over_accepted: true, finished: false, complete: false } }, gate: { facts: { tries: 2, head_commit: c1 }, decision: answer("needs_person", "agent_run_interrupted") } };
  const stopped = record([firstTry(answer("try_again", "checks_failed")), second]);
  assert.deepEqual(stopped.outcome, answer("needs_person", "agent_run_interrupted"));
  assert.deepEqual(stopped.terminal, { try: 2, stage: "agent", reason: "agent_run_interrupted", next: "decide_on_pull_request" });
  assert.deepEqual(stopped.last_decision, { try: 2, ...answer("needs_person", "agent_run_interrupted") });
  assert.equal(stopped.pull_request, 12);
  assert.equal(stopped.last_published_commit, c1);
  const comment = closingComment({ record: stopped });
  assert.match(comment, /### code-factory: needs a person/);
  assert.match(comment, /Ended at: the agent run, on try 2\./);
  assert.match(comment, /Pull request: #12\. Its last published commit on record is `c1c1c1c`\. The second try wrote nothing to it\./);
  assert.match(comment, /Next: a person reads the pull request as it stands and decides what happens to it\./);
  assert.doesNotMatch(comment.split("<details>")[0], /try again/);
});

test("a second try that leaves no answer: the first try's 'try again' is not the outcome", () => {
  const first = firstTry(answer("try_again", "checks_failed"));
  const cut = [
    record([first, { try: 2, agent: { mode: "model", finished: true }, apply: { files: ["src/a"] }, gate: null }]),
    record([first, { try: 2 }]),
    record([first]),
  ];
  for (const stopped of cut) {
    assert.equal(stopped.outcome, null);
    assert.deepEqual(stopped.last_decision, { try: 1, ...answer("try_again", "checks_failed") });
    assert.equal(stopped.terminal.try, 2);
    assert.equal(stopped.terminal.reason, "second_try_left_no_answer");
    assert.equal(stopped.terminal.next, "decide_on_pull_request");
    assert.equal(stopped.pull_request, 12);
    assert.equal(stopped.last_published_commit, c1);
    const words = closingComment({ record: stopped }).split("<details>")[0];
    assert.match(words, /### code-factory: the run did not reach an answer/);
    assert.match(words, /The second try left no answer from the policy gate\. A person needs to look\. The gate's last answer was "try again" \(checks failed\), on try 1\. That is not the final answer\./);
    assert.match(words, /Pull request: #12\. Its last published commit on record is `c1c1c1c`\./);
    assert.doesNotMatch(words, /### code-factory: try again/);
  }
  // Something of the second try is on record, so it stopped at its gate. Nothing of it: the step is not known.
  assert.deepEqual(cut.map((stopped) => stopped.terminal.stage), ["gate", "not_known", "not_known"]);
  const said = cut.map((stopped) => closingComment({ record: stopped }).split("<details>")[0]);
  assert.match(said[0], /Ended at: the policy gate, on try 2 \(second try left no answer\)\./);
  assert.match(said[1], /Ended at: a step that is not known, on try 2 \(second try left no answer\)\./);
  // Neither record shows why the second try's write step would not have run, so nothing is claimed about it.
  // The third does: the apply job's own note says the work was not complete.
  assert.match(said[0], /Whether the second try wrote to it is not on record\./);
  assert.match(said[1], /Whether the second try wrote to it is not on record\./);
  const emptyHanded = record([first, { try: 2, agent: { mode: "model", finished: false }, apply: { files: [], completion: { ...DONE, finished: false, complete: false } }, gate: null }]);
  assert.match(closingComment({ record: emptyHanded }), /The second try wrote nothing to it\./);
});

test("a second try that finishes: its answer is the outcome, and its commit is the last one published", () => {
  const second = { try: 2, agent: { mode: "model" }, apply: { files: ["src/a"], head_commit: c2, completion: DONE }, gate: { facts: { tries: 2, head_commit: c2 }, decision: answer("would_merge", "low_risk_all_clear") } };
  const done = record([firstTry(answer("try_again", "checks_failed")), second]);
  assert.deepEqual(done.outcome, answer("would_merge", "low_risk_all_clear"));
  assert.deepEqual(done.terminal, { try: 2, stage: "gate", reason: "low_risk_all_clear", next: "merge_by_hand" });
  assert.equal(done.last_published_commit, c2);
  assert.doesNotMatch(closingComment({ record: done }), /wrote nothing/);
});

test("what a person does next follows the answer and whether a pull request is on record", () => {
  const ended = (result, reason, apply) => record([{ try: 1, agent: { mode: "model" }, apply, gate: { facts: { tries: 1 }, decision: answer(result, reason) } }]);
  const withPr = { files: ["src/a"], head_commit: c1, pull_request: 12 };
  assert.equal(ended("would_merge", "low_risk_all_clear", withPr).terminal.next, "merge_by_hand");
  assert.equal(ended("needs_person", "higher_risk_tier", withPr).terminal.next, "decide_on_pull_request");
  assert.equal(ended("refused", "key_in_change", withPr).terminal.next, "decide_on_pull_request");
  assert.equal(ended("needs_person", "no_change", { files: [] }).terminal.next, "start_again_or_take_over");
  const refused = ended("refused", "key_in_change", { files: [] });
  assert.equal(refused.terminal.next, "none");
  assert.match(closingComment({ record: refused }), /Next: nothing\. A refusal ends the run\./);
});

test("a run that left nothing at all still has an explicit ending", () => {
  const empty = record([{ try: 1 }, { try: 2 }]);
  assert.deepEqual(empty.tries, []);
  assert.equal(empty.outcome, null);
  assert.equal(empty.last_decision, null);
  assert.deepEqual(empty.terminal, { try: 1, stage: "not_known", reason: "no_gate_answer", next: "start_again_or_take_over" });
  assert.match(closingComment({ record: empty }), /The policy gate gave no answer\. A person needs to look\./);
});

test("the ending holds fixed words only, whatever a step wrote", () => {
  const raw = "Traceback: could not read /home/runner/secret.txt";
  const odd = record([
    {
      try: 1,
      agent: { mode: "model", finished: false, note: raw, summary: raw, stopped_because: raw },
      apply: { files: [], hand_over: { accepted: false, problems: [raw] }, completion: { job: "success", hand_over_accepted: false, complete: false }, head_commit: raw },
      gate: { facts: { tries: 1, head_commit: raw }, decision: { result: "needs_person", reason: raw, tier: "low", policy_version: "0.5.0" } },
    },
  ]);
  assert.deepEqual(odd.terminal, { try: 1, stage: "gate", reason: "other", next: "start_again_or_take_over" });
  assert.equal(odd.last_published_commit, null);
  // The apply job's note is kept in its fixed form, and "complete" is worked out again, never copied.
  assert.deepEqual(shapeCompletion({ job: raw, hand_over_accepted: "yes", finished: true, complete: true, note: raw }), { finished: true, complete: false });
  assert.deepEqual(shapeCompletion({ job: "success", hand_over_accepted: true, finished: true, complete: false }), DONE);
  assert.equal(shapeCompletion("complete"), null);
  const noted = record([{ try: 1, agent: { mode: "model" }, apply: { files: [], completion: { job: "success", hand_over_accepted: false, complete: true, why: raw } }, gate: null }]);
  assert.deepEqual(noted.tries[0].apply.completion, { job: "success", hand_over_accepted: false, complete: false });
  const endings = [
    odd,
    record([firstTry(answer("try_again", "checks_failed"))]),
    record([firstTry(answer("needs_person", "hand_over_not_accepted"))]),
    record([{ try: 1 }]),
  ];
  for (const { terminal } of endings) {
    assert.deepEqual(Object.keys(terminal), ["try", "stage", "reason", "next"]);
    assert.ok([1, 2].includes(terminal.try));
    assert.ok(STAGES.includes(terminal.stage));
    assert.ok(NEXT_ACTIONS.includes(terminal.next));
    assert.match(terminal.reason, /^[a-z0-9_]{1,64}$/);
  }
  assert.ok(NO_ANSWER_REASONS.includes(endings[1].terminal.reason));
});

// ---------- the workflow's own step lines, run on this machine ----------

const workflow = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
// The steps of one job, as text, without the comments above jobs and steps. A job starts at "  <name>:" and a step at "      - ".
const uncommented = workflow.replace(/^(?: {2}| {6})#.*\n/gm, "");
const jobText = (job) => uncommented.split(/^ {2}(?=[a-z]+:\n)/m).find((part) => part.startsWith(`${job}:\n`)) ?? "";
const stepsOf = (job) => jobText(job).split(/^ {6}- /m).slice(1);

// One step, read from the workflow's text: its id, its condition, its variables and its command lines.
function stepNamed(job, name) {
  const text = stepsOf(job).find((step) => step.startsWith(`name: ${name}\n`));
  assert.ok(text, `the ${job} job has no step named "${name}"`);
  const variables = /^ {8}env:\n((?: {10}.*\n)+)/m.exec(text)?.[1] ?? "";
  return {
    name,
    id: /^ {8}id: (.*)$/m.exec(text)?.[1] ?? null,
    condition: /^ {8}if: (.*)$/m.exec(text)?.[1] ?? null,
    env: Object.fromEntries(variables.trimEnd().split("\n").filter(Boolean).map((line) => /^ {10}([A-Z_]+): (.*)$/.exec(line).slice(1))),
    commands: (text.split(/^ {8}run: \|\n/m)[1] ?? "").replace(/^ {10}/gm, ""),
  };
}

// A value written as `${{ a.b.c }}` or `${{ a.b || c.d }}`, looked up the way GitHub would. Any other form stops the test.
function lookUp(path, context) {
  if (!/^[A-Za-z_][\w.]*$/.test(path)) throw new Error(`this test cannot read the expression "${path}"`);
  return path.split(".").reduce((at, key) => at?.[key], context) ?? "";
}
function valueOf(written, context) {
  const expression = /^\$\{\{ (.*) \}\}$/.exec(written);
  if (!expression) {
    if (written.includes("${{")) throw new Error(`this test cannot read the value "${written}"`);
    return written.replace(/^"(.*)"$/, "$1");
  }
  for (const part of expression[1].split(" || ")) {
    const found = String(lookUp(part.trim(), context));
    if (found !== "") return found;
  }
  return "";
}
// What a condition names. A step, a job or an input this file was not given is an error, and so is a "!=" on an output
// nobody wrote: read as empty, a mistyped name would make a "!=" hold. In an "==" an output that a known step did not
// write is empty, as GitHub reads it.
function named(path, context, mustBeWritten) {
  const keys = path.split(".");
  const owner = keys.slice(0, 2).reduce((at, key) => (at !== null && typeof at === "object" && Object.hasOwn(at, key) ? at[key] : undefined), context);
  const value = keys.reduce((at, key) => at?.[key], context);
  if (owner === undefined || (mustBeWritten && value === undefined)) throw new Error(`this test was given nothing named "${path}" to read a condition with`);
  return value ?? "";
}
// A step's condition, in the one form this test reads: `a == 'x' && b != 'y'`.
function holds(condition, context) {
  const expression = /^\$\{\{ (.*) \}\}$/.exec(condition);
  if (!expression) throw new Error(`this test cannot read the condition "${condition}"`);
  return expression[1].split(" && ").every((term) => {
    const compared = /^([A-Za-z_][\w.]*) (==|!=) '([^']*)'$/.exec(term.trim());
    if (!compared) throw new Error(`this test cannot read the condition "${term}"`);
    return (String(named(compared[1], context, compared[2] === "!=")) === compared[3]) === (compared[2] === "==");
  });
}

test("a condition that names something this file was not given stops the test, and is not read as empty", () => {
  const context = { steps: { change: { outputs: { applied: "true" } }, request: { outputs: { due: "false" } }, scan: { outputs: {} } }, inputs: { try: 1, pr_number: "" } };
  assert.equal(holds("${{ steps.change.outputs.applied == 'true' && steps.request.outputs.due != 'true' && inputs.pr_number == '' }}", context), true);
  assert.equal(holds("${{ steps.request.outputs.due != 'false' }}", context), false);
  // An output that a known step did not write is empty in an "==", as GitHub reads it.
  assert.equal(holds("${{ steps.scan.outputs.key_found == 'false' }}", context), false);
  // A step, a job or an input that is not known is an error. So is a "!=" on an output nobody wrote. Read as empty, each of these would hold.
  for (const mistyped of ["steps.reqest.outputs.due != 'true'", "steps.chnge.outputs.applied == 'true'", "needs.agent.result != 'failure'", "inputs.pr_numbr == ''", "inputs.pr_numbr != 'x'", "steps.request.outputs.du != 'true'", "steps.scan.outputs.key_found != 'true'"]) {
    assert.throws(() => holds(`\${{ ${mistyped} }}`, context), /was given nothing named/, mistyped);
  }
});

// What a step wrote to GITHUB_OUTPUT: `name=value` lines, and the `name<<marker` blocks lib/io.mjs writes.
function outputsIn(file) {
  const found = {};
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  for (let index = 0; index < lines.length; index += 1) {
    const block = /^([\w-]+)<<(.+)$/.exec(lines[index]);
    const plain = /^([\w-]+)=(.*)$/.exec(lines[index]);
    if (block) {
      const end = lines.indexOf(block[2], index + 1);
      found[block[1]] = lines.slice(index + 1, end).join("\n");
      index = end;
    } else if (plain) {
      found[plain[1]] = plain[2];
    }
  }
  return found;
}

// Made-up text. The stand-in scanner treats the first as a key, and leaves no report when it reads the second.
const MARKER = "FACTORY-TEST-MADE-UP-KEY";
const NO_REPORT = "FACTORY-TEST-SCANNER-LEAVES-NO-REPORT";

const tools = ["bash", "git", "jq"].every((tool) => spawnSync("bash", ["-c", `command -v ${tool}`]).status === 0);
const gnuShell = spawnSync("bash", ["-c", 'env --ignore-environment true && rmdir "$(mktemp --directory)"']).status === 0;
const canRun = hasOpa && tools && gnuShell;
const realGit = canRun ? execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim() : "git";

// Git runs without the user's or the machine's settings, so it behaves the same everywhere.
const quiet = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.test", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.test" };
const git = (dir, ...args) => execFileSync(realGit, args, { cwd: dir, encoding: "utf8", env: { ...process.env, ...quiet }, stdio: ["ignore", "pipe", "pipe"] }).trim();

// A made-up target repo: a bare copy that stands for GitHub, with one commit on main.
function world() {
  const dir = mkdtempSync(join(tmpdir(), "factory-completion-"));
  const origin = join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  const seed = join(dir, "seed");
  git(dir, "clone", "--quiet", origin, seed);
  mkdirSync(join(seed, "src"));
  writeFileSync(join(seed, "src", "greeting.txt"), "hello\n");
  git(seed, "add", "--all");
  git(seed, "commit", "--quiet", "--message", "base");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  writeJson(join(dir, "task", "task.json"), { number: 7, title: "Greet twice", body: "Say hello again.", url: "https://example.test/7", author: "owner" });
  writeJson(join(dir, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  const head = (ref) => {
    const found = spawnSync(realGit, ["--git-dir", origin, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" });
    return found.status === 0 ? found.stdout.trim() : null;
  };
  return { dir, origin, base: git(seed, "rev-parse", "HEAD"), head, jobs: 0 };
}

// One job's machine: its own temp folder, a copy of the target repo at `ref`, and stand-ins on the PATH.
// The git stand-in notes each call and then runs git. The gh stand-in notes each call and writes nothing anywhere.
function machine(place, ref) {
  place.jobs += 1;
  const temp = join(place.dir, `job-${place.jobs}`);
  const toolsDir = join(temp, "tools");
  mkdirSync(toolsDir, { recursive: true });
  const script = (name, lines) => writeFileSync(join(toolsDir, name), `${["#!/usr/bin/env bash", ...lines].join("\n")}\n`, { mode: 0o755 });
  script("git", [`printf '%s\\n' "$*" >> "${join(temp, "git-calls.txt")}"`, `exec "${realGit}" "$@"`]);
  script("gh", [
    `printf '%s\\n' "$*" >> "${join(temp, "gh-calls.txt")}"`,
    'if [ "$1 $2" = "pr create" ]; then echo "https://github.com/example/target/pull/12"; fi',
    'if [ "$1 $2" = "pr view" ]; then echo "$FACTORY_TEST_PR_HEAD"; fi',
  ]);
  // A stand-in for the secret scanner. It finds the made-up marker and nothing else, and on the other marker it
  // leaves no report at all. The scan itself is tested in early-screen.test.mjs.
  const scanner = [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2);",
    'const given = fs.readFileSync(0, "utf8");',
    `if (given.includes(${JSON.stringify(NO_REPORT)})) process.exit(0);`,
    `const found = given.includes(${JSON.stringify(MARKER)}) ? [{ RuleID: "stand-in-rule" }] : [];`,
    'fs.writeFileSync(args[args.indexOf("--report-path") + 1], JSON.stringify(found));',
    "",
  ];
  writeFileSync(join(temp, "gitleaks"), scanner.join("\n"), { mode: 0o755 });
  const work = join(temp, "work");
  git(place.dir, "clone", "--quiet", place.origin, work);
  git(work, "checkout", "--quiet", "--detach", ref);
  const calls = (name) => (existsSync(join(temp, `${name}-calls.txt`)) ? readFileSync(join(temp, `${name}-calls.txt`), "utf8").trim().split("\n") : []);
  const environment = { ...process.env, ...quiet, PATH: `${toolsDir}:${dirname(process.execPath)}:${process.env.PATH}`, OPA: opa, RUNNER_TEMP: temp, GITHUB_REPOSITORY: "example/target", GITHUB_RUN_ID: "1001", GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com", GITHUB_ACTOR: "owner" };
  return { temp, work, calls, environment };
}

// Runs one step's command lines as the runner would: bash, stopping at the first error, with the step's own variables.
function runStep(step, on, context) {
  const output = join(on.temp, `output-${step.id ?? "step"}.txt`);
  const env = { ...on.environment, GITHUB_OUTPUT: output };
  for (const [name, written] of Object.entries(step.env)) env[name] = valueOf(written, context);
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", step.commands], { cwd: on.work, encoding: "utf8", env });
  if (step.id) context.steps[step.id] = { outputs: outputsIn(output) };
  return ran;
}

// The agent job's side, without a model: what the agent left in its copy, the result file the job writes for
// that exit code, and the patch, collected with the workflow's own lines. Returns the folder that is handed over.
function agentSide(place, { ref = place.base, edit, raw = { is_error: false, num_turns: 3, terminal_reason: "completed", result: "Done." }, exitCode = 0 }) {
  const on = machine(place, ref);
  if (edit) edit(on.work);
  writeFileSync(join(on.temp, "agent-raw.json"), JSON.stringify(raw));
  const noted = spawnSync(process.execPath, [bin("agent-result.mjs"), "--out", join(on.temp, "change", "agent.json"), "--place", "github-hosted", "--base", git(on.work, "rev-parse", "HEAD"), "--raw", join(on.temp, "agent-raw.json"), "--exit", String(exitCode), "--max-turns", "40", "--budget", "2.00", "--cli", "2.1.352"], { encoding: "utf8", env: on.environment });
  assert.equal(noted.status, 0, noted.stderr);
  const collected = runStep(stepNamed("agent", "Collect the proposed change"), on, { steps: {} });
  assert.equal(collected.status, 0, collected.stderr);
  return join(on.temp, "change");
}

const APPLY_STEPS = ["Check the hand-over against the contract", "Apply it to this machine's copy only", "Scan the added lines for keys", "Write the branch and the pull request"];

// The apply job, step by step, as try.yml has it. `handOver` is the folder it downloads, or null when there is none.
// `agentJob` is what GitHub would say about the agent's job. The scanner's install step is left out: a stand-in is in place.
function applyJob(place, { tryNumber = 1, ref = place.base, handOver, agentJob = "success", branch = "", pr = "" }) {
  const on = machine(place, ref);
  cpSync(join(place.dir, "task"), join(on.temp, "task"), { recursive: true });
  if (handOver) cpSync(handOver, join(on.temp, "change"), { recursive: true });
  const context = { steps: { factory: { outputs: { path: root } } }, needs: { agent: { result: agentJob } }, inputs: { try: tryNumber, base_sha: place.base, branch, pr_number: pr }, github: { token: "made-up", event: { repository: { default_branch: "main" } } } };
  // Every step this harness runs is known from the start, and has no outputs until it has run. The step that decides
  // about a test the author asked for is not run here. These repos have not switched such requests on, and that step
  // then says "due=false": author-tests.test.mjs runs it, with requests on and off.
  const notRun = new Set([(context.steps.request = { outputs: { due: "false" } })]);
  for (const name of APPLY_STEPS) notRun.add((context.steps[stepNamed("apply", name).id] ??= { outputs: {} }));
  const ran = {};
  let failed = false;
  for (const name of APPLY_STEPS) {
    const step = stepNamed("apply", name);
    // A step with a condition of its own, and no status check in it, also needs every step before it to have passed.
    if (failed || (step.condition && !holds(step.condition, context))) {
      ran[name] = "skipped";
      continue;
    }
    const done = runStep(step, on, context);
    ran[name] = done.status === 0 ? "passed" : "failed";
    if (done.status !== 0) failed = true;
  }
  // The outputs of the steps that ran. A step that did not run, and the one this harness stands in for, have none here.
  const outputs = Object.fromEntries(Object.entries(context.steps).filter(([, step]) => !notRun.has(step)).map(([id, step]) => [id, step.outputs]));
  // What would have gone to GitHub: every push, and every call to the GitHub command line.
  const published = [...on.calls("git").filter((call) => call.startsWith("push")), ...on.calls("gh")];
  return { on, ran, outputs, published, staged: git(on.work, "diff", "--cached", "--name-only"), read: (name) => readJson(join(on.temp, "apply", name)) };
}

// The gate job's one step that decides, as try.yml has it, on what the earlier jobs left behind.
function gateJob(place, applied, { tryNumber = 1, handOver, agentJob = "success", pr = "", branch = "", checks = null, review = null }) {
  const on = machine(place, place.base);
  const steps = join(on.temp, "steps");
  cpSync(join(place.dir, "task"), join(steps, "task"), { recursive: true });
  cpSync(join(applied.on.temp, "apply"), join(steps, "apply"), { recursive: true });
  // The gate job downloads the hand-over too, and deletes the patch before anything else.
  if (handOver && existsSync(join(handOver, "agent.json"))) cpSync(join(handOver, "agent.json"), join(steps, "change", "agent.json"));
  if (checks) writeJson(join(steps, "checks", "checks.json"), checks);
  if (review) writeJson(join(steps, "review", "review.json"), review);
  const published = applied.outputs.write ?? {};
  const context = { steps: { factory: { outputs: { path: root } } }, needs: { agent: { result: agentJob }, apply: { outputs: published } }, inputs: { try: tryNumber, pr_number: pr }, github: { token: "made-up" } };
  const prBranch = published.branch || branch;
  on.environment.FACTORY_TEST_PR_HEAD = prBranch ? (place.head(`refs/heads/${prBranch}`) ?? "") : "";
  const asked = runStep(stepNamed("gate", "Ask the policy"), on, context);
  assert.equal(asked.status, 0, asked.stderr);
  const read = (name) => readJson(join(steps, "gate", name));
  return { steps, outputs: context.steps.gate.outputs, decision: read("decision.json"), facts: read("facts.json"), comment: readFileSync(join(steps, "gate", "comment.md"), "utf8"), calls: on.calls("gh") };
}

// The record job's command, on the folders the tries left: what "Keep everything this try found" uploads.
function recordOf(place, tries) {
  const input = mkdtempSync(join(place.dir, "record-"));
  cpSync(join(place.dir, "task"), join(input, "task"), { recursive: true });
  tries.forEach((steps, index) => steps && cpSync(steps, join(input, `try-${index + 1}`), { recursive: true }));
  const out = join(input, "out");
  const on = machine(place, place.base);
  const ran = spawnSync(process.execPath, [bin("record.mjs"), "--in", input, "--out", out, "--factory-commit", "f00"], { encoding: "utf8", env: on.environment });
  assert.equal(ran.status, 0, ran.stderr);
  return { record: readJson(join(out, "record.json")), comment: readFileSync(join(out, "comment.md"), "utf8") };
}

const addLine = (text) => (work) => writeFileSync(join(work, "src", "greeting.txt"), `hello\n${text}\n`);
const failedRun = { raw: { is_error: true, num_turns: 40, terminal_reason: "max_turns", result: "" }, exitCode: 1 };

// Zero calls that write: no push, and no call to the GitHub command line. The bare copy that stands for GitHub is unchanged.
// `staged` is what the apply job holds on its own machine: an accepted hand-over is applied there so that it is scanned.
function assertNothingWritten(place, applied, before, { staged = "" } = {}) {
  assert.deepEqual(applied.published, [], "nothing may be pushed, and the GitHub command line may not be called");
  assert.equal(applied.ran["Write the branch and the pull request"], "skipped");
  assert.equal(applied.staged, staged);
  assert.equal(applied.read("apply.json"), null);
  assert.deepEqual(applied.outputs.write, undefined);
  assert.equal(git(applied.on.work, "rev-parse", "HEAD"), git(applied.on.work, "rev-parse", "origin/main"), "no commit may be made on the apply job's machine");
  assert.deepEqual(before, { main: place.head("refs/heads/main"), branch: place.head("refs/heads/factory/issue-7-run-1001") });
}
const refs = (place) => ({ main: place.head("refs/heads/main"), branch: place.head("refs/heads/factory/issue-7-run-1001") });

test("complete work is written once: one push and one pull request", { skip: !canRun }, () => {
  const place = world();
  const handOver = agentSide(place, { edit: addLine("hello again") });
  const applied = applyJob(place, { handOver });
  assert.deepEqual(applied.ran, Object.fromEntries(APPLY_STEPS.map((name) => [name, "passed"])));
  assert.deepEqual(applied.read("completion.json"), DONE);
  assert.deepEqual(applied.outputs.handover, { accepted: "true", complete: "true", early_screen: "" });
  assert.equal(applied.published.length, 2);
  assert.match(applied.published[0], /^push --quiet origin HEAD:refs\/heads\/factory\/issue-7-run-1001$/);
  assert.match(applied.published[1], /^pr create /);
  const head = place.head("refs/heads/factory/issue-7-run-1001");
  assert.equal(applied.outputs.write.head_commit, head);
  assert.equal(place.head("refs/heads/main"), place.base);
  const gated = gateJob(place, applied, { handOver, checks: { passed: true, exit_code: 0, log_tail: "" }, review: { verdict: "approve", commit: head, summary: "Fine.", problems: [] } });
  assert.deepEqual(gated.facts.agent, { job: "success", hand_over_accepted: true, finished: true });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["would_merge", "low_risk_all_clear"]);
  assert.deepEqual(gated.calls.length, 1);
  assert.match(gated.calls[0], /^pr view 12 /);
});

test("a partial patch from a run that ended with an error: nothing is written, and the reason is interrupted work", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const handOver = agentSide(place, { edit: addLine("hello ag"), ...failedRun });
  // The partial patch is there, and the hand-over is well formed. It says the run did not finish.
  assert.match(readFileSync(join(handOver, "change.patch"), "utf8"), /^\+hello ag$/m);
  assert.equal(readJson(join(handOver, "agent.json")).finished, false);
  const applied = applyJob(place, { handOver });
  assert.deepEqual(applied.outputs.handover, { accepted: "true", complete: "false", early_screen: "" });
  assert.deepEqual(applied.read("completion.json"), { job: "success", hand_over_accepted: true, finished: false, complete: false });
  // The partial patch is applied on the apply job's machine, scanned, and goes no further.
  assert.equal(applied.ran["Scan the added lines for keys"], "passed");
  assert.deepEqual(applied.read("scan.json"), { key_found: false, findings: 0, rules: [] });
  assertNothingWritten(place, applied, before, { staged: "src/greeting.txt" });
  const gated = gateJob(place, applied, { handOver });
  assert.deepEqual(gated.facts.changed_files, ["src/greeting.txt"]);
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "agent_run_interrupted"]);
  assert.deepEqual([gated.outputs.result, gated.outputs.reason, gated.outputs.label], ["needs_person", "agent_run_interrupted", "factory: needs a person"]);
  assert.match(gated.comment, /Nothing from this try was written\. There is no pull request\./);
  assert.deepEqual(gated.calls, []);
  const { record, comment } = recordOf(place, [gated.steps]);
  assert.deepEqual(record.terminal, { try: 1, stage: "agent", reason: "agent_run_interrupted", next: "start_again_or_take_over" });
  assert.equal(record.tries[0].agent.stopped_because, "max_turns");
  assert.equal(record.pull_request, null);
  assert.match(comment, /Ended at: the agent run, on try 1\./);
});

test("a run that says it did not finish, with a clean exit and a whole patch: still nothing is written", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const handOver = agentSide(place, { edit: addLine("hello again") });
  writeJson(join(handOver, "agent.json"), { ...readJson(join(handOver, "agent.json")), finished: false });
  const applied = applyJob(place, { handOver });
  assert.equal(applied.outputs.handover.accepted, "true");
  assert.equal(applied.outputs.change.applied, "true");
  assert.equal(applied.outputs.scan.key_found, "false");
  assertNothingWritten(place, applied, before, { staged: "src/greeting.txt" });
  const gated = gateJob(place, applied, { handOver });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "agent_run_interrupted"]);
});

test("an agent job that did not end normally: its own word that it finished is not enough", { skip: !canRun }, () => {
  for (const agentJob of ["failure", "cancelled", "skipped", ""]) {
    const place = world();
    const before = refs(place);
    const handOver = agentSide(place, { edit: addLine("hello again") });
    assert.equal(readJson(join(handOver, "agent.json")).finished, true);
    const applied = applyJob(place, { handOver, agentJob });
    assert.deepEqual(applied.outputs.handover, { accepted: "true", complete: "false", early_screen: "" });
    assertNothingWritten(place, applied, before, { staged: "src/greeting.txt" });
    const gated = gateJob(place, applied, { handOver, agentJob });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "agent_run_interrupted"], agentJob);
  }
});

// The early screen on the agent's machine is not run here, as if it had missed the key. The apply job's scan is the one that counts.
test("a key in work that was interrupted is still refused, by the apply job's own scan", { skip: !canRun }, () => {
  for (const stop of [failedRun, { agentJob: "failure" }]) {
    const place = world();
    const before = refs(place);
    const handOver = agentSide(place, { edit: addLine(`hello ${MARKER}`), raw: stop.raw, exitCode: stop.exitCode });
    const agentJob = stop.agentJob ?? "success";
    const applied = applyJob(place, { handOver, agentJob });
    assert.equal(applied.outputs.handover.complete, "false");
    assert.deepEqual(applied.read("scan.json"), { key_found: true, findings: 1, rules: ["stand-in-rule"] });
    assertNothingWritten(place, applied, before, { staged: "src/greeting.txt" });
    const gated = gateJob(place, applied, { handOver, agentJob });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["refused", "key_in_change"]);
    const { record } = recordOf(place, [gated.steps]);
    assert.deepEqual(record.terminal, { try: 1, stage: "apply", reason: "key_in_change", next: "none" });
    assert.ok(!JSON.stringify(record).includes(MARKER), "the text that was found must not reach the record");
  }
});

test("interrupted work whose scan leaves no result: the missing scan result still comes first", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const handOver = agentSide(place, { edit: addLine(NO_REPORT), ...failedRun });
  const applied = applyJob(place, { handOver });
  assert.equal(applied.ran["Scan the added lines for keys"], "failed");
  assert.equal(applied.read("scan.json"), null);
  assertNothingWritten(place, applied, before, { staged: "src/greeting.txt" });
  const gated = gateJob(place, applied, { handOver });
  assert.deepEqual(gated.facts.agent, { job: "success", hand_over_accepted: true, finished: false });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "scan_result_missing"]);
});

test("an agent job that ended before it handed anything over: interrupted work, not an empty change", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const applied = applyJob(place, { handOver: null, agentJob: "failure" });
  assert.deepEqual(applied.read("completion.json"), { job: "failure", hand_over_accepted: false, complete: false });
  assertNothingWritten(place, applied, before);
  const gated = gateJob(place, applied, { handOver: null, agentJob: "failure" });
  assert.deepEqual(gated.facts.changed_files, []);
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "agent_run_interrupted"]);
});

test("a hand-over made against another commit: nothing is written, and the reason is the hand-over", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const handOver = agentSide(place, { edit: addLine("hello again") });
  writeJson(join(handOver, "agent.json"), { ...readJson(join(handOver, "agent.json")), base_commit: "b".repeat(40) });
  const applied = applyJob(place, { handOver });
  assert.deepEqual(applied.outputs.handover, { accepted: "false", complete: "false", early_screen: "" });
  assert.deepEqual(applied.read("hand-over.json").problems, ["the change was made against a different commit from the one this job checked out"]);
  assertNothingWritten(place, applied, before);
  const gated = gateJob(place, applied, { handOver });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "hand_over_not_accepted"]);
  assert.match(gated.comment, /The agent's hand-over did not pass its check, or no check is on record\. Nothing from this try was written\./);
  const { record } = recordOf(place, [gated.steps]);
  assert.deepEqual(record.terminal, { try: 1, stage: "apply", reason: "hand_over_not_accepted", next: "start_again_or_take_over" });
});

test("a hand-over with a required field missing, or with no result file: nothing is written, and the reason is the hand-over", { skip: !canRun }, () => {
  const strip = (name) => (folder) => {
    const { [name]: _gone, ...rest } = readJson(join(folder, "agent.json"));
    writeJson(join(folder, "agent.json"), rest);
  };
  const spoil = [strip("finished"), strip("mode"), strip("place"), strip("base_commit"), strip("hand_over_version"), (folder) => writeFileSync(join(folder, "agent.json"), "not json"), (folder) => unlinkSync(join(folder, "agent.json"))];
  for (const change of spoil) {
    const place = world();
    const before = refs(place);
    const handOver = agentSide(place, { edit: addLine("hello again") });
    change(handOver);
    const applied = applyJob(place, { handOver });
    assert.deepEqual(applied.outputs.handover, { accepted: "false", complete: "false", early_screen: "" });
    assertNothingWritten(place, applied, before);
    const gated = gateJob(place, applied, { handOver });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "hand_over_not_accepted"]);
  }
});

test("a finished run that changes nothing: nothing to write, and the reason is 'no change'", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const handOver = agentSide(place, {});
  assert.equal(readFileSync(join(handOver, "change.patch"), "utf8"), "");
  const applied = applyJob(place, { handOver });
  assert.deepEqual(applied.outputs.handover, { accepted: "true", complete: "true", early_screen: "" });
  assert.equal(applied.outputs.change.applied, "false");
  assertNothingWritten(place, applied, before);
  const gated = gateJob(place, applied, { handOver });
  assert.deepEqual(gated.facts.agent, { job: "success", hand_over_accepted: true, finished: true });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "no_change"]);
  assert.doesNotMatch(gated.comment, /did not finish|did not pass its check|Nothing from this try/);
  const { record } = recordOf(place, [gated.steps]);
  assert.deepEqual(record.terminal, { try: 1, stage: "agent", reason: "no_change", next: "start_again_or_take_over" });
});

// A first try that is written and sent back: its checks failed. Returns what a second try starts from.
function firstTryWritten(place) {
  const handOver = agentSide(place, { edit: addLine("hello agian") });
  const applied = applyJob(place, { handOver });
  assert.equal(applied.published.length, 2);
  const gated = gateJob(place, applied, { handOver, checks: { passed: false, exit_code: 1, log_tail: "GreetingTest FAILED" } });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["try_again", "checks_failed"]);
  return { gated, head: applied.outputs.write.head_commit, branch: applied.outputs.write.branch, pr: applied.outputs.write.pr_number };
}

test("a second try that is interrupted: nothing more is written, and the answer is not the first try's 'try again'", { skip: !canRun }, () => {
  const stops = [
    { name: "it ended with an error and left a partial patch", agent: { edit: addLine("hello aga"), ...failedRun }, agentJob: "success" },
    { name: "its job did not end normally", agent: { edit: addLine("hello again") }, agentJob: "failure" },
    { name: "its job ended before it handed anything over", agent: null, agentJob: "failure" },
  ];
  for (const stop of stops) {
    const place = world();
    const first = firstTryWritten(place);
    assert.equal(first.pr, "12");
    assert.equal(place.head(`refs/heads/${first.branch}`), first.head);
    const handOver = stop.agent ? agentSide(place, { ref: first.head, ...stop.agent }) : null;
    const second = applyJob(place, { tryNumber: 2, ref: first.head, handOver, agentJob: stop.agentJob, branch: first.branch, pr: first.pr });
    // Zero calls that write: no push, no comment on the pull request. The branch still ends at the first try's commit.
    assert.deepEqual(second.published, [], stop.name);
    assert.equal(second.ran["Write the branch and the pull request"], "skipped", stop.name);
    assert.equal(second.staged, stop.agent ? "src/greeting.txt" : "", stop.name);
    assert.equal(git(second.on.work, "rev-parse", "HEAD"), first.head, stop.name);
    assert.equal(place.head(`refs/heads/${first.branch}`), first.head, stop.name);
    assert.equal(place.head("refs/heads/main"), place.base, stop.name);

    const gated = gateJob(place, second, { tryNumber: 2, handOver, agentJob: stop.agentJob, pr: first.pr, branch: first.branch });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", "agent_run_interrupted"], stop.name);
    assert.equal(gated.facts.head_commit, first.head, stop.name);
    assert.equal(existsSync(join(gated.steps, "gate", "feedback.json")), false, stop.name);
    assert.match(gated.comment, new RegExp(`Nothing from this try was written\\. The pull request still ends at commit \`${first.head.slice(0, 7)}\`\\.`), stop.name);

    const { record, comment } = recordOf(place, [first.gated.steps, gated.steps]);
    assert.equal(record.record_version, 13);
    assert.deepEqual(record.outcome, gated.decision, stop.name);
    assert.deepEqual(record.terminal, { try: 2, stage: "agent", reason: "agent_run_interrupted", next: "decide_on_pull_request" }, stop.name);
    assert.deepEqual(record.last_decision, { try: 2, ...gated.decision }, stop.name);
    assert.equal(record.pull_request, 12);
    assert.equal(record.last_published_commit, first.head);
    assert.deepEqual(record.tries.map((entry) => entry.gate.decision.result), ["try_again", "needs_person"]);
    const words = comment.split("<details>")[0];
    assert.match(words, /### code-factory: needs a person/);
    assert.match(words, new RegExp(`Pull request: #12\\. Its last published commit on record is \`${first.head.slice(0, 7)}\`\\. The second try wrote nothing to it\\.`));
    assert.match(words, /Next: a person reads the pull request as it stands and decides what happens to it\./);
    assert.doesNotMatch(words, /try again/);
  }
});

test("a second try whose gate leaves no answer: the record has no outcome, and keeps 'try again' as the last answer only", { skip: !canRun }, () => {
  const place = world();
  const first = firstTryWritten(place);
  const handOver = agentSide(place, { ref: first.head, edit: addLine("hello aga"), ...failedRun });
  const second = applyJob(place, { tryNumber: 2, ref: first.head, handOver, agentJob: "success", branch: first.branch, pr: first.pr });
  assert.deepEqual(second.published, []);
  // The second try's gate job stored what it had gathered, and then gave no answer.
  const steps = mkdtempSync(join(place.dir, "try-2-"));
  cpSync(join(second.on.temp, "apply"), join(steps, "apply"), { recursive: true });
  cpSync(join(handOver, "agent.json"), join(steps, "change", "agent.json"));
  const { record, comment } = recordOf(place, [first.gated.steps, steps]);
  assert.equal(record.outcome, null);
  assert.deepEqual(record.last_decision, { try: 1, ...first.gated.decision });
  assert.deepEqual(record.terminal, { try: 2, stage: "gate", reason: "second_try_left_no_answer", next: "decide_on_pull_request" });
  assert.equal(record.pull_request, 12);
  assert.equal(record.last_published_commit, first.head);
  const words = comment.split("<details>")[0];
  assert.match(words, /### code-factory: the run did not reach an answer/);
  assert.match(words, /The gate's last answer was "try again" \(checks failed\), on try 1\. That is not the final answer\./);
  assert.match(words, new RegExp(`Pull request: #12\\. Its last published commit on record is \`${first.head.slice(0, 7)}\`\\. The second try wrote nothing to it\\.`));
});

test("a second try that finishes is written as before: one push and one comment on the pull request", { skip: !canRun }, () => {
  const place = world();
  const first = firstTryWritten(place);
  const handOver = agentSide(place, { ref: first.head, edit: addLine("hello again") });
  const second = applyJob(place, { tryNumber: 2, ref: first.head, handOver, branch: first.branch, pr: first.pr });
  assert.equal(second.published.length, 2);
  assert.equal(second.published[0], `push --quiet origin HEAD:refs/heads/${first.branch}`);
  assert.match(second.published[1], /^pr comment 12 /);
  const head = place.head(`refs/heads/${first.branch}`);
  assert.notEqual(head, first.head);
  const gated = gateJob(place, second, { tryNumber: 2, handOver, pr: first.pr, checks: { passed: true, exit_code: 0, log_tail: "" }, review: { verdict: "approve", commit: head, summary: "Fine.", problems: [] } });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["would_merge", "low_risk_all_clear"]);
  const { record } = recordOf(place, [first.gated.steps, gated.steps]);
  assert.deepEqual(record.terminal, { try: 2, stage: "gate", reason: "low_risk_all_clear", next: "merge_by_hand" });
  assert.equal(record.last_published_commit, head);
});

// --- what the workflow files say ---

test("two steps push a commit or write to a pull request by name: the apply job's, for complete work, and the publish job's copy of it", () => {
  const writers = ["agent", "apply", "pretest", "publish", "checks", "review", "gate"].flatMap((job) => stepsOf(job).filter((step) => /git push|gh pr create|gh pr comment/.test(step)).map((step) => `${job}: ${step.split("\n")[0]}`));
  assert.deepEqual(writers, ["apply: name: Write the branch and the pull request", "publish: name: Write the branch and the pull request"]);
  const write = stepNamed("apply", "Write the branch and the pull request");
  assert.equal(write.condition, "${{ steps.handover.outputs.complete == 'true' && steps.change.outputs.applied == 'true' && steps.change.outputs.within_limits == 'true' && steps.scan.outputs.key_found == 'false' && steps.request.outputs.due != 'true' }}");
  // No status check in the condition, so a failed step before it also stops it.
  assert.doesNotMatch(write.condition, /always\(\)|cancelled\(\)|failure\(\)|success\(\)/);
  // The publish job's copy is the same step, word for word. It has no condition of its own, so a failed step before it
  // stops it, and its job runs only after a test the author asked for has passed. See author-tests.test.mjs.
  const copy = stepNamed("publish", "Write the branch and the pull request");
  assert.equal(copy.condition, null);
  assert.deepEqual([copy.env, copy.commands], [write.env, write.commands]);
  assert.match(jobText("publish"), /^ {4}if: \$\{\{ !cancelled\(\) && needs\.apply\.outputs\.author_test == 'true' && needs\.pretest\.result == 'success' && needs\.pretest\.outputs\.passed == 'true' \}\}$/m);
});

test("the apply job and the gate job are both told how the agent's job ended, by GitHub", () => {
  const check = stepNamed("apply", "Check the hand-over against the contract");
  assert.equal(check.env.AGENT_JOB, "${{ needs.agent.result }}");
  assert.match(check.commands, /--agent-job "\$AGENT_JOB" --completion "\$RUNNER_TEMP\/apply\/completion\.json"/);
  // An accepted hand-over is still applied on the apply job's machine, complete or not, so that its change is scanned.
  const apply = stepNamed("apply", "Apply it to this machine's copy only");
  assert.equal(apply.env.ACCEPTED, "${{ steps.handover.outputs.accepted }}");
  assert.match(apply.commands, /^if \[ "\$ACCEPTED" = "true" \] && \[ -z "\$EARLY_SCREEN" \] && \[ -s "\$proposal" \]; then$/m);
  const ask = stepNamed("gate", "Ask the policy");
  assert.equal(ask.env.AGENT_JOB, "${{ needs.agent.result }}");
  assert.match(ask.commands, /--agent-job "\$AGENT_JOB"/);
  // Both jobs wait for the agent's job, and run whatever its result, so the result is theirs to read.
  for (const job of ["apply", "gate"]) {
    assert.match(jobText(job), /^ {4}needs: (agent|\[agent, .*\])$/m);
    assert.match(jobText(job), /^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
  }
  // The apply job's note travels to the gate with everything else it found.
  assert.match(stepsOf("apply").at(-1), /^ {10}path: \$\{\{ runner\.temp \}\}\/apply$/m);
});

test("nothing after the apply job runs on work that was not written, and only 'try again' starts a second try", () => {
  assert.match(jobText("checks"), /^ {4}if: \$\{\{ !cancelled\(\) && \(needs\.apply\.outputs\.head_commit != '' \|\| needs\.publish\.outputs\.head_commit != ''\) \}\}$/m);
  assert.match(jobText("review"), /^ {4}if: \$\{\{ !cancelled\(\) && needs\.checks\.outputs\.passed == 'true' \}\}$/m);
  const factory = readFileSync(join(root, ".github", "workflows", "factory.yml"), "utf8");
  assert.match(factory, /^ {2}try2:\n {4}name: Try 2\n {4}needs: \[task, try1\]\n {4}if: \$\{\{ needs\.try1\.outputs\.result == 'try_again' \}\}$/m);
});
