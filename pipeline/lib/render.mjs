// The words the pipeline writes on GitHub: the pull request, the gate's comment
// and the closing comment on the issue. Plain statements of what happened.

import { ANSWER_WORDS } from "./decision.mjs";
import { clip, fence, oneLine, plain, shortCommit } from "./text.mjs";

const PRACTICE = "Practice mode: the policy gate only labels. A person reads the change and merges it.";

export function branchName({ issue, runId }) {
  return `factory/issue-${issue}-run-${runId}`;
}

export function prTitle(task) {
  return oneLine(`Factory: ${task.title}`, 120);
}

export function commitMessage({ task, tryNumber, agent }) {
  return [
    oneLine(`Issue #${task.number}: ${task.title}`, 72),
    "",
    `${author(agent)} Try ${tryNumber} of 2, through code-factory.`,
    "",
  ].join("\n");
}

export function prBody({ task, agent, runUrl }) {
  const lines = [
    `A change for #${task.number}, made through code-factory.`,
    "",
    `- **Task:** #${task.number} ${task.title}`,
    `- **Author:** ${author(agent)}`,
    `- **Run:** ${runUrl}`,
    `- ${PRACTICE}`,
    "",
    `Closes #${task.number}`,
  ];
  if (agent?.summary) {
    lines.push("", "<details><summary>The agent's own summary. Nothing has checked it.</summary>", "", fence(agent.summary), "", "</details>");
  }
  return `${lines.join("\n")}\n`;
}

export function gateComment({ tryNumber, decision, facts, checks, review, agent }) {
  const rows = [
    ["Changed files", facts.changed_files ? String(facts.changed_files.length) : "not known"],
    ["Key found by the scan", yesNo(facts.scan?.key_found)],
    ["Risk tier", decision.tier || "not known"],
    ["The repo's own checks", checks ? (checks.passed ? "passed" : "failed") : "not run"],
    ["Reviewer", reviewLine(review)],
    ["Head commit", facts.head_commit ? `\`${shortCommit(facts.head_commit)}\`` : "none"],
  ];
  const lines = [
    `### Policy gate: ${ANSWER_WORDS[decision.result]}`,
    "",
    `Reason: ${plain(decision.reason)}. Try ${tryNumber} of 2. Policy ${decision.policy_version}.`,
    "",
    "| Fact | Value |",
    "| --- | --- |",
    ...rows.map(([name, value]) => `| ${name} | ${value} |`),
    "",
    PRACTICE,
  ];
  if (agent?.mode === "rehearsal") lines.push("", "This is a rehearsal. No model was called, and this is not a real run.");
  if (review?.summary) {
    const problems = (review.problems ?? []).map((problem) => `- ${problem.file}: ${problem.note}`).join("\n");
    lines.push("", "<details><summary>The reviewer's notes. They advise. They do not decide.</summary>", "", fence([review.summary, problems].filter(Boolean).join("\n\n")), "", "</details>");
  }
  return `${lines.join("\n")}\n`;
}

export function closingComment({ record }) {
  const outcome = record.outcome;
  const lines = [
    outcome ? `### code-factory: ${ANSWER_WORDS[outcome.result]}` : "### code-factory: the run did not reach an answer",
    "",
    outcome
      ? `Reason: ${plain(outcome.reason)}. Policy ${outcome.policy_version}. Tries used: ${record.tries.length}.`
      : "The policy gate gave no answer. A person needs to look.",
    record.pull_request ? `Pull request: #${record.pull_request}` : "No pull request was opened.",
    `Run: ${record.run.url}`,
    "",
    record.rehearsal ? "This was a rehearsal. No model was called, and this is not a real run." : PRACTICE,
    "",
    "<details><summary>The record of this run</summary>",
    "",
    "```json",
    clip(JSON.stringify(record, null, 2), 50000),
    "```",
    "",
    "</details>",
  ];
  return `${lines.join("\n")}\n`;
}

function author(agent) {
  if (agent?.mode === "rehearsal") return "Rehearsal: no model was called. The change is a fixture.";
  const models = agent?.models?.length ? agent.models.join(", ") : "model not recorded";
  return `Written by a coding agent (${models}).`;
}

function reviewLine(review) {
  if (!review) return "not run";
  if (!review.verdict) return `no verdict${review.note ? ` (${review.note})` : ""}`;
  const who = review.mode === "rehearsal" ? "rehearsal fixture" : review.model || "model not recorded";
  return `${plain(review.verdict)}, for commit \`${shortCommit(review.commit)}\` (${who})`;
}

function yesNo(value) {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "not known";
}
