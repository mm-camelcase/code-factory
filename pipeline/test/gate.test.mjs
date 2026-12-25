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

function run({ tryNumber = 1, head = commit, files = ["src/Forecast.java"], scan = { key_found: false }, checks = { passed: true, log_tail: "" }, review = { verdict: "approve", commit, summary: "Fine.", problems: [] } }) {
  const dir = mkdtempSync(join(tmpdir(), "factory-gate-"));
  const input = join(dir, "in");
  writeJson(join(input, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  if (files) writeJson(join(input, "apply", "changed-files.json"), { files });
  if (scan) writeJson(join(input, "apply", "scan.json"), scan);
  if (checks) writeJson(join(input, "checks", "checks.json"), checks);
  if (review) writeJson(join(input, "review", "review.json"), review);
  const out = join(dir, "out");
  execFileSync(process.execPath, [gate, "--try", String(tryNumber), "--in", input, "--policy", policy, "--head", head, "--out", out], { env: { ...process.env, OPA: opa, GITHUB_OUTPUT: "" } });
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
  const { decision, feedback } = run({ checks: { passed: false, log_tail: "ForecastTest FAILED" }, review: null });
  assert.equal(decision.result, "try_again");
  assert.deepEqual(feedback, { reason: "checks_failed", detail: "ForecastTest FAILED" });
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
  assert.equal(decision.reason, "no_rule_matched");
});
