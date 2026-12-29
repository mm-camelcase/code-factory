// The words the pipeline writes on GitHub: the pull request, the gate's comment,
// the closing comment on the issue, and the comment for a start that stops before
// its first try. Plain statements of what happened.

import { modelId } from "./allowlist.mjs";
import { architectureNotes, architectureRows } from "./architecture.mjs";
import { readEvidence, statusNotes, statusRow } from "./architecture-status.mjs";
import { AUTHOR_TEST_LABEL, authorTestRow } from "./author-test.mjs";
import { FACTORY_CHECK_LABEL, factoryCheck } from "./checks.mjs";
import { JOB_RESULTS } from "./completion.mjs";
import { ANSWER_WORDS } from "./decision.mjs";
import { LEFT_OUT, readReviewWords, readSummary, recordInComment } from "./free-text.mjs";
import { isOwnNote } from "./review.mjs";
import { budgetNotes, budgetRows } from "./size-budget.mjs";
import { fence, oneLine, plain, shortCommit } from "./text.mjs";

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

// `summary` is what the apply job's own screen wrote about the agent's summary (lib/free-text.mjs).
// The summary is shown only when that screen found nothing in it. Otherwise one line says it is not shown, and why.
export function prBody({ task, agent, runUrl, summary }) {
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
  const said = readSummary(summary, agent);
  if (said.state === "kept") {
    lines.push("", "<details><summary>The agent's own summary. It was screened for keys. Nothing has checked what it says.</summary>", "", fence(said.text), "", "</details>");
  } else if (said.state === "left_out") {
    lines.push("", `The agent's own summary is not shown: ${LEFT_OUT[said.reason]}.`);
  }
  return `${lines.join("\n")}\n`;
}

// `evidence` is what lib/checks.mjs built when the gate decided: the factory check command's result,
// the commit it tested, the pull request's head at that moment and the time. The comment says no more than that.
// `completion` is the apply job's note on how the agent step ended.
// `authorTest` is what came of a test the author asked for (lib/author-test.mjs), or null when the
// settings do not switch such requests on. With null the comment has no row for it.
export function gateComment({ tryNumber, decision, facts, evidence, review, agent, completion, authorTest }) {
  const asked = authorTestRow(authorTest);
  const known = readEvidence(evidence);
  // What the settings declare about the target repo's architecture check. Undefined when they declare none.
  const declared = facts.settings?.checks?.architecture;
  const rows = [
    ["Agent run", agentLine(facts.agent)],
    ["Changed files", facts.changed_files ? String(facts.changed_files.length) : "not known"],
    // Shown when the apply job left a note on the size of the change. Facts with no note have no such row.
    ...(facts.size ? [["Size", sizeLine(facts.size)]] : []),
    // The size budget: lines changed since the run began, by category of file. Shown when the facts hold its block.
    ...budgetRows(facts.size_budget),
    ["Key found by the scan", yesNo(facts.scan?.key_found)],
    ["Risk tier", decision.tier || "not known"],
    // One row when the repo lets the author ask for a test before anything is published. It comes before
    // the check command's row and is kept apart from it: that row is for the published commit.
    ...(asked ? [asked] : []),
    [FACTORY_CHECK_LABEL, checkLine(factoryCheck(known))],
    // Where the target repo's architecture check stands, in one row, whether or not the settings declare one.
    statusRow(known),
    // Two rows when the settings declare an architecture check: what they declare, and what was reported. None otherwise.
    ...architectureRows({ declared, evidence: known }),
    ["Reviewer", reviewLine(review)],
    [HEAD_LABEL, headLine(known)],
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
    evidenceNotes(known, declared).join("\n\n"),
    "",
    PRACTICE,
  ];
  if (agent?.mode === "rehearsal") lines.push("", "This is a rehearsal. No model was called, and this is not a real run.");
  if (AGENT_STOPS[decision.reason]) lines.push("", agentStopNote({ decision, facts, completion }));
  if (decision.reason === SIZE_REASON) lines.push("", sizeStopNote(facts));
  for (const note of budgetNotes(facts.size_budget, decision.reason)) lines.push("", note);
  // The reviewer's words are shown only when the review job wrote down that its screen found nothing in them.
  const words = readReviewWords(review);
  if (words.state === "kept") {
    lines.push("", "<details><summary>The reviewer's notes. They advise. They do not decide.</summary>", "", fence(words.text), "", "</details>");
  } else if (words.state === "left_out") {
    lines.push("", `The reviewer's notes are not shown: ${LEFT_OUT[words.reason]}.`);
  }
  return `${lines.join("\n")}\n`;
}

export function closingComment({ record }) {
  const outcome = record.outcome;
  // The evidence belongs to the try that gave the last answer. A try without any reads as unknown.
  const answering = outcome ? [...record.tries].reverse().find((entry) => entry.gate?.decision) : null;
  const known = outcome ? readEvidence(answering?.check_evidence) : null;
  const declared = answering?.gate?.facts?.settings?.checks?.architecture;
  const lines = [
    outcome ? `### code-factory: ${ANSWER_WORDS[outcome.result]}` : "### code-factory: the run did not reach an answer",
    "",
    outcome
      ? `Reason: ${plain(outcome.reason)}. Policy ${outcome.policy_version}. Tries used: ${record.tries.length}.`
      : noAnswerLine(record),
    ...endingLines(record),
    `Run: ${record.run.url}`,
    // Only for a run of a repo that lets the author ask for a test: what came of it on the answering try.
    ...(authorTestRow(answering?.author_test) ? [`${AUTHOR_TEST_LABEL}: ${authorTestRow(answering.author_test)[1]}`] : []),
    ...(known ? [`${FACTORY_CHECK_LABEL}: ${checkLine(factoryCheck(known))}`, ...[statusRow(known), ...architectureRows({ declared, evidence: known })].map(([name, value]) => `${name}: ${value}`), `${HEAD_LABEL}: ${headLine(known)}`, "", evidenceNotes(known, declared).join("\n\n")] : []),
    "",
    record.rehearsal ? "This was a rehearsal. No model was called, and this is not a real run." : PRACTICE,
    "",
    // The record is shown whole or not at all, so the JSON in a comment can always be read back.
    ...recordInComment(record),
  ];
  return `${lines.join("\n")}\n`;
}

// What the issue is told when a run stops before its first try. `decision` is what lib/duplicate.mjs answered:
// "found" is a start that was skipped, because an earlier run's pull request is still open. Anything else is a
// start that was stopped, because the check could not tell. Only numbers are taken from the decision.
// `observation` is the line for the metrics reader, or null when the check did not decide.
export function startComment({ decision, issue, runUrl, rehearsal, observation }) {
  const skipped = decision.result === "found";
  const forIssue = Number.isSafeInteger(issue) && issue > 0 ? `issue #${issue}` : "this issue";
  const pulls = (decision.pull_requests ?? []).filter((one) => Number.isSafeInteger(one?.number) && Number.isSafeInteger(one?.run_id));
  const many = pulls.length > 1;
  const named = `${many ? "pull requests" : "pull request"} ${listOf(pulls.map((one) => `#${one.number}`))}`;
  const lines = [
    `### code-factory: this start was ${skipped ? "skipped" : "stopped"}`,
    "",
    `Reason: ${plain(decision.reason)}. No model was called. No branch and no pull request were written.`,
    "",
    skipped
      ? `${many ? "Earlier runs" : "An earlier run"} opened ${named} for ${forIssue}, and ${many ? "they are" : "it is"} still open.`
      : [`The factory could not find out whether an earlier run left a pull request open for ${forIssue}.`, startStop(decision.reason, { named, many, forIssue })].filter(Boolean).join(" "),
    "",
    // Only a confirmed pull request is said to be a run's. For any other, the run is what its branch name says.
    ...pulls.map((one) => `- Pull request #${one.number}, ${skipped ? "opened by run" : "on a branch that names run"} ${one.run_id}${one.draft === true ? ", a draft" : ""}`),
    `- This run: ${runUrl}`,
    "",
  ];
  const those = many ? "those pull requests" : "that pull request";
  const it = many ? "them" : "it";
  const untouched = `The factory did not change ${those}. It did not close ${it}, relabel ${it}, replace ${it} or carry on from ${it}.`;
  const startAgain = `To start a new run for this issue, merge or close ${it} first.`;
  if (skipped) lines.push(`${untouched} A person decides what happens to ${it}. ${startAgain}`);
  else if (pulls.length > 0) lines.push(untouched, "", `Next: a person decides what happens to ${those}. ${startAgain}`);
  else lines.push("Next: a person looks at the open pull requests for this issue, then starts a new run or does the task by hand.");
  if (rehearsal) lines.push("", "This start was a rehearsal. A rehearsal is not a run.");
  if (observation) {
    lines.push("", "<details><summary>This start, as one line for the metrics reader</summary>", "", "```json", JSON.stringify(observation), "```", "", "</details>");
  }
  return `${lines.join("\n")}\n`;
}

// Why the check before the first try could not tell. A reason this file does not know gets no sentence of its own.
function startStop(reason, { named, many, forIssue }) {
  const said = {
    lookup_failed: "The call that lists the open pull requests ended with an error. The run's log has the message.",
    list_not_readable: "The list of open pull requests came back in a form the factory does not read.",
    opener_not_verified: `${named.replace(/^p/, "P")} ${many ? "are open on branches" : "is open on a branch"} named the way the factory names its own for ${forIssue}, but the workflow's own account did not open ${many ? "them" : "it"}.`,
    start_not_known: "The run's own repo, issue, base branch or run number was not given in a form the factory reads.",
  };
  return said[reason] ?? "";
}

// "#1", "#1 and #2", "#1, #2 and #3"
function listOf(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

// The two reasons that mean the agent step stopped the try, and what each says.
const AGENT_STOPS = {
  agent_run_interrupted: "The agent run did not finish, or there is no proof that it did.",
  hand_over_not_accepted: "The agent's hand-over did not pass its check, or no check is on record.",
};

// What a person is told when the agent step stopped a try: what was written, and where the pull request stands.
// It says that nothing was written only when the apply job's own note says so.
function agentStopNote({ decision, facts, completion }) {
  const written = completion?.complete === false ? "Nothing from this try was written." : "The apply job left no note, so whether this try wrote anything is not known.";
  const stands = facts.head_commit ? `The pull request still ends at commit \`${shortCommit(facts.head_commit)}\`.` : "There is no pull request.";
  return `${AGENT_STOPS[decision.reason]} ${written} ${stands} This is never sent back to the agent.`;
}

// The gate's one reason for a change that is over a size limit, or that could not be measured or shown whole.
const SIZE_REASON = "change_not_reviewable_whole";

const count = (number) => (Number.isSafeInteger(number) ? String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "an unknown number of");

// Why the apply job stopped, from the sizes in its note. Numbers and fixed words only.
function sizeWhy(size) {
  const { transfer, review } = size ?? {};
  switch (size?.stopped_by) {
    case "transfer_refused_by_agent_job":
      return `the agent's job did not hand its patch over, because it was over the transfer ceiling${Number.isSafeInteger(transfer?.agent_job?.bytes) ? `. That job counted ${count(transfer.agent_job.bytes)} bytes, and the ceiling is ${count(transfer?.limit)}` : ""}`;
    case "transfer_over_ceiling":
      return `its patch is ${count(transfer?.bytes)} bytes, and the transfer ceiling is ${count(transfer?.limit)}`;
    case "file_not_shown":
      return `the reviewer's diff names ${count(review?.files_not_shown)} file(s) without showing what is in them, as it does for a binary file`;
    case "review_over_limit":
      return `it is ${count(review?.characters)} characters as the reviewer's diff, and the limit is ${count(review?.limit)}`;
    default:
      return "its size could not be measured";
  }
}

function sizeLine(size) {
  if (size.within_limits !== true) return `not within the limits: ${sizeWhy(size)}`;
  return `${count(size.review?.characters)} of ${count(size.review?.limit)} characters as the reviewer's diff. The patch is ${count(size.transfer?.bytes)} of ${count(size.transfer?.limit)} bytes`;
}

// What a person is told when the size of a change stopped a try. The apply job writes a branch only for a
// change it measured and found within both limits, so its note is the evidence that nothing was written.
function sizeStopNote(facts) {
  const stands = facts.head_commit ? `The pull request still ends at commit \`${shortCommit(facts.head_commit)}\`.` : "There is no pull request.";
  return `The whole change cannot be given to the reviewer: ${sizeWhy(facts.size)}. It was not cut short to fit. Nothing from this try was written. ${stands} This is never sent back to the agent. A person can split the task into smaller ones, or do it by hand.`;
}

function agentLine(agent) {
  if (!agent || typeof agent !== "object") return "not recorded";
  if (agent.job !== "success") return JOB_RESULTS.includes(agent.job) ? `its job did not end normally (${agent.job})` : "how its job ended is not known";
  if (agent.hand_over_accepted !== true) return agent.hand_over_accepted === false ? "hand-over not accepted" : "no hand-over check on record";
  if (agent.finished !== true) return agent.finished === false ? "did not finish" : "not known to have finished";
  return "finished";
}

const STAGE_WORDS = {
  agent: "the agent run",
  apply: "scan and apply",
  checks: "the repo's own checks",
  review: "the review",
  gate: "the policy gate",
  not_known: "a step that is not known",
};

const NEXT_WORDS = {
  merge_by_hand: "a person reads the pull request and merges it by hand.",
  decide_on_pull_request: "a person reads the pull request as it stands and decides what happens to it.",
  start_again_or_take_over: "no pull request is on record. A person reads the reason, then starts a new run or does the task by hand.",
  none: "nothing. A refusal ends the run.",
};

// A run whose last try left no answer. A first try's "try again" is named as what it is: not the final answer.
function noAnswerLine(record) {
  const last = record.last_decision;
  if (record.terminal?.reason !== "second_try_left_no_answer" || !last) return "The policy gate gave no answer. A person needs to look.";
  return `The second try left no answer from the policy gate. A person needs to look. The gate's last answer was "${ANSWER_WORDS[last.result]}" (${plain(last.reason)}), on try ${last.try}. That is not the final answer.`;
}

// Where the run ended, where the pull request stands, and what a person does next.
function endingLines(record) {
  const { terminal } = record;
  const lines = [];
  if (terminal) {
    const why = record.outcome ? "" : ` (${plain(terminal.reason)})`; // with an outcome, the reason is already in the line above
    lines.push(`Ended at: ${STAGE_WORDS[terminal.stage] ?? STAGE_WORDS.not_known}, on try ${terminal.try}${why}.`);
  }
  if (record.pull_request) {
    const head = record.last_published_commit ? ` Its last published commit on record is \`${shortCommit(record.last_published_commit)}\`.` : "";
    lines.push(`Pull request: #${record.pull_request}.${head}${secondTryNote(record)}`);
  } else {
    lines.push("No pull request was opened.");
  }
  if (terminal && NEXT_WORDS[terminal.next]) lines.push(`Next: ${NEXT_WORDS[terminal.next]}`);
  return lines;
}

// What a second try added to the pull request. "Nothing" is said only on evidence of one of the four
// things that keep the write step from running: work that is not complete, a key, no change at all,
// or a change that is not within the size limits.
function secondTryNote(record) {
  if (record.terminal?.try !== 2) return "";
  const apply = record.tries.find((entry) => entry.try === 2)?.apply;
  if (apply?.head_commit) return "";
  const kept = apply && (apply.completion?.complete === false || apply.scan?.key_found === true || apply.size?.within_limits === false || record.outcome?.reason === "no_change");
  return kept ? " The second try wrote nothing to it." : " Whether the second try wrote to it is not on record.";
}

function author(agent) {
  if (agent?.mode === "rehearsal") return "Rehearsal: no model was called. The change is a fixture.";
  // A model's name comes from the agent's machine. Only a name in the form of a model id is repeated.
  const models = Array.isArray(agent?.models) && agent.models.length ? agent.models.map(modelId).join(", ") : "model not recorded";
  return `Written by a coding agent (${models}).`;
}

// --- the factory check command, the commit it tested, and what the answer does not cover ---

const HEAD_LABEL = "Pull request head when the gate decided";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const CHECK_WORDS = { passed: "passed", failed: "failed", not_run: "not run", no_result: "no result", unknown: "unknown" };

// Only a result that was observed is given a commit. A commit that cannot be established is shown as unknown.
function checkLine(check) {
  const words = CHECK_WORDS[check.outcome] ?? CHECK_WORDS.unknown;
  if (!["passed", "failed"].includes(check.outcome)) return words;
  return check.tested_commit ? `${words}, for commit \`${shortCommit(check.tested_commit)}\`` : `${words}, tested commit unknown`;
}

function headLine(known) {
  if (known.pull_request.head_commit) return `\`${shortCommit(known.pull_request.head_commit)}\``;
  return known.pull_request.opened === false ? "none, no pull request was opened" : "unknown";
}

// The sentences under the facts. They say when the answer was taken, whether the check command tested the
// pull request's head, and that the repo's own CI is a separate thing the factory did not read.
// The same words follow a pass and a failure: nothing about that CI is worked out from the command's result.
// `declared` is what the settings declare about an architecture check. With one, its own sentences come
// before the last note, and the check command is no longer called the one command in the settings file.
function evidenceNotes(known, declared) {
  const check = factoryCheck(known);
  const { opened, head_commit: head, checks_page: page } = known.pull_request;
  const taken = known.decided_at ? `This answer is a snapshot, taken on ${utcWords(known.decided_at)}.` : "This answer is a snapshot. The time it was taken was not recorded.";
  const notes = [opened === false ? taken : `${taken} It does not cover a later push.`];
  if (["passed", "failed"].includes(check.outcome) && head) {
    if (!check.tested_commit) {
      notes.push("The commit the factory check command tested is unknown. Nothing shows that it tested the pull request head.");
    } else if (check.tested_commit !== head) {
      notes.push(`The factory check command tested \`${shortCommit(check.tested_commit)}\`. The pull request head was \`${shortCommit(head)}\` when the gate decided, and the command did not test that commit.`);
    }
  }
  notes.push(...statusNotes(known), ...architectureNotes({ declared, evidence: known }));
  const command = `The factory check command is ${declared === undefined ? "the one command in this repo's settings file" : "the command under `checks.run` in this repo's settings file"}. The factory runs it in a job of its own. It is not the repo's own CI.`;
  if (opened === false) notes.push(`${command} The factory did not read that CI. No pull request was opened, so there is no checks page to read.`);
  else notes.push(`${command} The factory did not read that CI, and this answer says nothing about it. Read it on the ${page ? `[pull request's checks page](${page})` : "pull request's checks page"}.`);
  return notes;
}

// "2026-12-27T12:04:48Z" -> "27 December 2026 at 12:04 UTC"
function utcWords(time) {
  const [, year, month, day, hour, minute] = time.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year} at ${hour}:${minute} UTC`;
}

function reviewLine(review) {
  if (!review) return "not run";
  // A note is repeated only when it is one of the review step's own. A model's name only in the form of a model id.
  if (!review.verdict) return `no verdict${review.note ? ` (${isOwnNote(review.note) ? review.note : "the note is not shown"})` : ""}`;
  const who = review.mode === "rehearsal" ? "rehearsal fixture" : review.model ? modelId(review.model) : "model not recorded";
  return `${plain(review.verdict)}, for commit \`${shortCommit(review.commit)}\` (${who})`;
}

function yesNo(value) {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "not known";
}
