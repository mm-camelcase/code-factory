#!/usr/bin/env node
// Gathers the facts, asks the policy, and writes down the answer.
// Usage: gate.mjs --try <n> --in <dir> --policy <dir> --head <sha or empty> --agent-job <result> --out <dir>
// <in> holds what earlier steps left: task/settings.json, change/agent.json,
// apply/changed-files.json, apply/completion.json, apply/scan.json, checks/checks.json, review/review.json. Any may be missing.
// --agent-job is how GitHub says the agent's job ended: success, failure, cancelled or skipped.
// Without it, or without the apply job's completion file, the gate has no proof that the run finished.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { feedbackFor, LABELS, readDecision } from "../lib/decision.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { gateComment } from "../lib/render.mjs";
import { fail, options, readJson, setOutput, writeJson, writeText } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const from = (...parts) => readJson(join(given.in, ...parts));
const tryNumber = Number(given.try);

const agent = from("change", "agent.json");
const applied = from("apply", "changed-files.json");
const checks = from("checks", "checks.json");
const review = from("review", "review.json");
const completion = from("apply", "completion.json");
const facts = gateFacts({
  tryNumber,
  headCommit: given.head,
  changedFiles: applied?.files,
  changesFromBase: applied?.from_base,
  scan: from("apply", "scan.json"),
  checks,
  review,
  settings: from("task", "settings.json"),
  agentJob: given["agent-job"],
  completion,
});
writeJson(join(given.out, "facts.json"), facts);

let decision;
try {
  const printed = execFileSync(
    process.env.OPA || "opa",
    ["eval", "--format=json", "--data", given.policy, "--input", join(given.out, "facts.json"), "data.factory.gate.decision"],
    { encoding: "utf8" },
  );
  decision = readDecision(JSON.parse(printed));
} catch (error) {
  fail(`The policy gate gave no answer: ${error.message}`);
}
writeJson(join(given.out, "decision.json"), decision);
writeText(join(given.out, "comment.md"), gateComment({ tryNumber, decision, facts, checks, review, agent, completion }));
const feedback = feedbackFor({ decision, checks, review });
if (feedback) writeJson(join(given.out, "feedback.json"), feedback);

setOutput("result", decision.result);
setOutput("reason", decision.reason);
setOutput("label", LABELS[decision.result]);
console.log(`Policy ${decision.policy_version} answered: ${decision.result} (${decision.reason}).`);
