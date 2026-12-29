#!/usr/bin/env node
// Gathers the facts, asks the policy, and writes down the answer.
// Usage: gate.mjs --try <n> --in <dir> --policy <dir> --head <sha or empty> --agent-job <result> --out <dir>
//          [--pr <number or empty>] [--checks-job <result or empty>] [--tested-commit <sha or empty>]
//          [--architecture-exit <exit status or empty>]
//          [--author-test-job <result or empty>] [--author-test-passed <true, false or empty>] [--author-test-tree <tree or empty>]
// <in> holds what earlier steps left: task/settings.json, change/agent.json,
// apply/changed-files.json, apply/completion.json, apply/scan.json, apply/size.json, apply/size-budget.json,
// apply/author-test.json, apply/apply.json, author-test/result.json,
// checks/checks.json, checks/architecture.json, review/review.json. Any may be missing.
// --agent-job is how GitHub says the agent's job ended: success, failure, cancelled or skipped.
// Without it, or without the apply job's completion file, the gate has no proof that the run finished.
// --checks-job is what GitHub says about the checks job. --tested-commit is the commit that job noted
// when it had checked out, before the check command ran. Neither is a fact the policy reads.
// --architecture-exit is the exit status of the target repo's architecture check command, from the checks
// job's own output. It is read only when the settings declare such a check: see lib/architecture.mjs.
// --author-test-job is what GitHub says about the job that runs a test the author asked for. --author-test-passed
// and --author-test-tree are that job's own outputs: how the command ended, and the tree it built, noted before
// any code from the change ran. All three are read only when the settings switch such requests on: see
// lib/author-test.mjs.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { architectureEvidence, architectureFeedback, withArchitecture } from "../lib/architecture.mjs";
import { architectureStatus, withStatus } from "../lib/architecture-status.mjs";
import { authorTestEvidence, authorTestFeedback, shapeAuthorTest } from "../lib/author-test.mjs";
import { checkEvidence, runPage } from "../lib/checks.mjs";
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
// The apply job's note on the size of the change. A note that is there and cannot be read is passed on
// as an empty one, which says nothing is within the limits. Only a note that is not there is left out.
const size = existsSync(join(given.in, "apply", "size.json")) ? (from("apply", "size.json") ?? {}) : null;
// The same for its note on the lines of each category of file: an unreadable one says nothing was counted.
const sizeBudget = existsSync(join(given.in, "apply", "size-budget.json")) ? (from("apply", "size-budget.json") ?? {}) : null;
const settings = from("task", "settings.json");
// The target repo's architecture check, when its settings declare one. Null when they do not.
// The declaration is the one the task job read from the default branch. The result is the checks job's own.
const architectureFile = from("checks", "architecture.json");
const architecture = architectureEvidence({
  declared: settings?.checks?.architecture,
  jobResult: given["checks-job"],
  reported: given["architecture-exit"],
  file: architectureFile,
  testedCommit: given["tested-commit"],
});
// A test the author asked for, when the settings switch such requests on. Null when they do not.
// The switch is the one the task job read from the default branch. "Published" is whether this try wrote a commit.
const authorTestFile = from("author-test", "result.json");
const written = from("apply", "apply.json");
const authorTest = authorTestEvidence({
  settings,
  note: from("apply", "author-test.json"),
  jobResult: given["author-test-job"],
  reportedPassed: given["author-test-passed"],
  reportedTree: given["author-test-tree"],
  file: authorTestFile,
  published: typeof written?.head_commit === "string" && written.head_commit !== "",
  tryNumber,
});
// Fixed words, numbers and ids only. Written before the policy is asked, so it is kept whatever the answer.
if (authorTest) writeJson(join(given.out, "author-test.json"), shapeAuthorTest(authorTest));
const facts = gateFacts({
  tryNumber,
  headCommit: given.head,
  changedFiles: applied?.files,
  changesFromBase: applied?.from_base,
  scan: from("apply", "scan.json"),
  checks,
  review,
  settings,
  agentJob: given["agent-job"],
  completion,
  size,
  sizeBudget,
  architecture,
  authorTest,
});
writeJson(join(given.out, "facts.json"), facts);

// What the comment and the record say about the check command. Written before the policy is asked,
// so it is kept even when the policy gives no answer. The time is this job's clock, in UTC.
const checked = checkEvidence({
  checks,
  jobResult: given["checks-job"],
  testedCommit: given["tested-commit"],
  headCommit: given.head,
  pullRequest: given.pr,
  serverUrl: process.env.GITHUB_SERVER_URL,
  repo: process.env.GITHUB_REPOSITORY,
  decidedAt: new Date().toISOString(),
});
// With an architecture check declared, its entry sits beside the factory check command's. Without, nothing is added.
// Then where that check stands, in one fixed word, for a repo that declares one and for a repo that does
// not: see lib/architecture-status.mjs. The link is this run's own page, from the runner's own values.
const status = architectureStatus({
  settings,
  entry: architecture,
  headCommit: given.head,
  runLink: runPage({ serverUrl: process.env.GITHUB_SERVER_URL, repo: process.env.GITHUB_REPOSITORY, runId: process.env.GITHUB_RUN_ID }),
});
const evidence = withStatus(withArchitecture(checked, architecture), status);
writeJson(join(given.out, "check-evidence.json"), evidence);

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
writeText(join(given.out, "comment.md"), gateComment({ tryNumber, decision, facts, evidence, review, agent, completion, authorTest }));
const feedback =
  architectureFeedback({ decision, file: architectureFile, checks }) ?? authorTestFeedback({ decision, entry: authorTest, file: authorTestFile }) ?? feedbackFor({ decision, checks, review });
if (feedback) writeJson(join(given.out, "feedback.json"), feedback);

setOutput("result", decision.result);
setOutput("reason", decision.reason);
setOutput("label", LABELS[decision.result]);
console.log(`Policy ${decision.policy_version} answered: ${decision.result} (${decision.reason}).`);
