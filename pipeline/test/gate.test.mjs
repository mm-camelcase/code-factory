// Runs the gate's command-line entry point against the real policy, with OPA.
// Needs the `opa` binary: set OPA to its path, or have it on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeJson } from "../lib/io.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const gate = join(here, "..", "bin", "gate.mjs");
const policy = join(here, "..", "..", "policy");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;
const commit = "a".repeat(40);

// By default the agent step ended well: its job succeeded, its hand-over was accepted and it says the run finished.
const finished = { job: "success", hand_over_accepted: true, finished: true, complete: true };

function run({ tryNumber = 1, head = commit, files = ["src/Forecast.java"], scan = { key_found: false }, checks = { passed: true, log_tail: "" }, review = { verdict: "approve", commit, summary: "Fine.", problems: [] }, agentJob = "success", completion = finished }) {
  const dir = mkdtempSync(join(tmpdir(), "factory-gate-"));
  const input = join(dir, "in");
  writeJson(join(input, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  if (files) writeJson(join(input, "apply", "changed-files.json"), { files });
  if (scan) writeJson(join(input, "apply", "scan.json"), scan);
  if (completion) writeJson(join(input, "apply", "completion.json"), completion);
  if (checks) writeJson(join(input, "checks", "checks.json"), checks);
  if (review) writeJson(join(input, "review", "review.json"), review);
  const out = join(dir, "out");
  const said = agentJob === null ? [] : ["--agent-job", agentJob];
  execFileSync(process.execPath, [gate, "--try", String(tryNumber), "--in", input, "--policy", policy, "--head", head, ...said, "--out", out], { env: { ...process.env, OPA: opa, GITHUB_OUTPUT: "" } });
  const read = (name) => (existsSync(join(out, name)) ? JSON.parse(readFileSync(join(out, name), "utf8")) : null);
  return { decision: read("decision.json"), facts: read("facts.json"), feedback: read("feedback.json"), comment: readFileSync(join(out, "comment.md"), "utf8") };
}

test("everything clear on a low-risk change: would merge", { skip: !hasOpa }, () => {
  const { decision, comment } = run({});
  assert.equal(decision.result, "would_merge");
  assert.equal(decision.reason, "low_risk_all_clear");
  assert.match(comment, /Policy gate: would merge/);
});

test("checks fail on the first try: try again, with the log for the next try", { skip: !hasOpa }, () => {
  // The end of the log, in the block the checks job's screen writes when the scanner found nothing in it.
  const { decision, feedback } = run({ checks: { passed: false, exit_code: 1, diagnostic: { state: "kept", text: "ForecastTest FAILED", cut_bytes: 0 } }, review: null });
  assert.equal(decision.result, "try_again");
  assert.deepEqual(feedback, { reason: "checks_failed", check: { name: "factory_check_command", exit_code: 1 }, detail: "ForecastTest FAILED", left_out: null });
});

test("checks fail on the second try: a person, and nothing for a next try", { skip: !hasOpa }, () => {
  const { decision, feedback } = run({ tryNumber: 2, checks: { passed: false, log_tail: "still failing" }, review: null });
  assert.equal(decision.result, "needs_person");
  assert.equal(decision.reason, "two_tries_used");
  assert.equal(feedback, null);
});

test("the branch moved after the review: a person", { skip: !hasOpa }, () => {
  const { decision } = run({ head: "b".repeat(40) });
  assert.equal(decision.reason, "review_for_older_commit");
});

test("a file outside the low-risk paths: a person, even when all is clear", { skip: !hasOpa }, () => {
  const { decision } = run({ files: ["src/Forecast.java", "pom.xml"] });
  assert.equal(decision.result, "needs_person");
  assert.equal(decision.reason, "higher_risk_tier");
});

test("a key in the change: refused", { skip: !hasOpa }, () => {
  const { decision } = run({ scan: { key_found: true }, checks: null, review: null, head: "" });
  assert.equal(decision.result, "refused");
});

test("nothing to apply: a person, with that reason", { skip: !hasOpa }, () => {
  const { decision } = run({ files: [], checks: null, review: null, head: "" });
  assert.equal(decision.reason, "no_change");
});

test("no scan result is never read as a clean scan", { skip: !hasOpa }, () => {
  const { decision, facts } = run({ scan: null });
  assert.equal(decision.reason, "scan_result_missing");
  assert.equal(facts.scan, undefined);
});

test("a review with no verdict: a person", { skip: !hasOpa }, () => {
  const { decision } = run({ review: { verdict: null, note: "the reviewer's API answered 500", commit } });
  assert.equal(decision.result, "needs_person");
  assert.equal(decision.reason, "no_review");
});

// --- how the agent step ended ---

test("the gate is not told how the agent's job ended: a person, even when all else is clear", { skip: !hasOpa }, () => {
  for (const agentJob of [null, "", "ok"]) {
    const { decision, facts, feedback } = run({ agentJob });
    assert.deepEqual([decision.result, decision.reason], ["needs_person", "agent_run_interrupted"]);
    assert.deepEqual(facts.agent, { hand_over_accepted: true, finished: true });
    assert.equal(feedback, null);
  }
});

test("the agent's job did not end normally: a person, whatever its hand-over says", { skip: !hasOpa }, () => {
  for (const agentJob of ["failure", "cancelled", "skipped"]) {
    const { decision, facts, comment } = run({ agentJob, completion: { ...finished, job: agentJob, complete: false } });
    assert.deepEqual([decision.result, decision.reason], ["needs_person", "agent_run_interrupted"]);
    assert.equal(facts.agent.job, agentJob);
    assert.match(comment, new RegExp(`\\| Agent run \\| its job did not end normally \\(${agentJob}\\) \\|`));
  }
});

test("the apply job left no note about the hand-over: a person, and it is not read as accepted", { skip: !hasOpa }, () => {
  const { decision, facts, comment } = run({ completion: null });
  assert.deepEqual([decision.result, decision.reason], ["needs_person", "hand_over_not_accepted"]);
  assert.deepEqual(facts.agent, { job: "success" });
  assert.match(comment, /\| Agent run \| no hand-over check on record \|/);
  assert.doesNotMatch(comment, /Nothing from this try was written/);
});

test("a hand-over that was not accepted: a person, with that reason", { skip: !hasOpa }, () => {
  const { decision } = run({ files: [], checks: null, review: null, head: "", completion: { job: "success", hand_over_accepted: false, complete: false } });
  assert.deepEqual([decision.result, decision.reason], ["needs_person", "hand_over_not_accepted"]);
});

test("an accepted hand-over that does not say the run finished: a person, on either try", { skip: !hasOpa }, () => {
  for (const completion of [{ job: "success", hand_over_accepted: true, finished: false, complete: false }, { job: "success", hand_over_accepted: true, complete: true }, { job: "success", hand_over_accepted: true, finished: "true", complete: true }]) {
    for (const tryNumber of [1, 2]) {
      const { decision, feedback } = run({ tryNumber, completion, checks: { passed: false, log_tail: "ForecastTest FAILED" }, review: null });
      assert.deepEqual([decision.result, decision.reason], ["needs_person", "agent_run_interrupted"]);
      assert.equal(feedback, null);
    }
  }
});

test("the apply job's own word that the work is complete is not a fact for the gate", { skip: !hasOpa }, () => {
  const { decision, facts } = run({ completion: { job: "success", complete: true } });
  assert.deepEqual(facts.agent, { job: "success" });
  assert.deepEqual([decision.result, decision.reason], ["needs_person", "hand_over_not_accepted"]);
});

test("the apply job and the gate job were told different things about the agent's job: a person", { skip: !hasOpa }, () => {
  for (const [agentJob, noted] of [["success", "failure"], ["failure", "success"], ["success", undefined]]) {
    const { decision, facts } = run({ agentJob, completion: { ...finished, job: noted } });
    assert.deepEqual(facts.agent, { hand_over_accepted: true, finished: true });
    assert.deepEqual([decision.result, decision.reason], ["needs_person", "agent_run_interrupted"]);
  }
});
