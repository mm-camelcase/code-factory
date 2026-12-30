// Tests for a test the author asks for before anything is published: the setting that switches such
// requests on, the one request name, the job that runs the command, and what the gate and the record
// make of the result. The rule in words is docs/author-tests.md.
// Run with: node --test pipeline/test/*.test.mjs
//
// The workflow cannot be run here. The tests in the second half take the workflow's own step lines out
// of try.yml and run them on this machine, in the order the jobs run, on a disposable repo: a copy of
// fixtures/acceptance/repo with a local bare repo standing for GitHub. The author is made up: a function
// that edits files, and the words its command line would have printed. The publisher is the workflow's
// own write step, pushing to that local bare repo, with a stand-in for the GitHub command line that
// writes each call to a file and nothing anywhere else. The secret scanner is a stand-in that finds one
// inert marker. The steps that fetch tools or files from GitHub are not run.
// That is a test on this machine. It is not a run on GitHub, and it is not a rehearsal.
// They need the `opa` binary (set OPA to its path, or have it on PATH), bash, git, jq and GNU env, date,
// tail, sed, tr, wc and timeout.
//
// The marker is an inert made-up string. It is not a credential and does not look like one.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { agentResult, rehearsalResult } from "../lib/agent.mjs";
import { allow, KINDS } from "../lib/allowlist.mjs";
import {
  AUTHOR_TEST_LABEL,
  authorTestEvidence,
  authorTestFacts,
  authorTestFeedback,
  authorTestRow,
  authorTestsOn,
  decide,
  readRequest,
  REQUEST_NAMES,
  REQUEST_WORD,
  requestIn,
  shapeAuthorTest,
  TIME_LIMIT_SECONDS,
} from "../lib/author-test.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { project, scorecard, scorecardMarkdown } from "../lib/metrics.mjs";
import { agentPrompt } from "../lib/prompt.mjs";
import { buildRecord, RECORD_VERSION, STAGES } from "../lib/record.mjs";
import { closingComment, gateComment } from "../lib/render.mjs";
import { parseSettings } from "../lib/settings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(here, "..", "bin", name);
const fixtureRepo = join(here, "fixtures", "acceptance", "repo");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;
const MARKER = "MADE-UP-MARKER-not-a-key";
const ASK = `${REQUEST_WORD}: check`;
const TREE_A = "a".repeat(40);
const TREE_B = "b".repeat(40);
const COMMIT = "c".repeat(40);

const SETTINGS = { tiers: { low: ["src/**", "test/**"], add_only: ["test/**"] }, checks: { run: "node --test" } };
const parsed = (change) => parseSettings(JSON.stringify({ ...SETTINGS, ...change }));
const ON = parsed({ author_tests: { enabled: true } }).settings;
const OFF = parsed({}).settings;

// ---------- the setting ----------

test("the setting is off unless the file switches it on, and off and absent leave the same settings", () => {
  assert.deepEqual(parsed({ author_tests: { enabled: false } }).settings, OFF);
  assert.equal(Object.hasOwn(OFF, "author_tests"), false);
  assert.deepEqual(ON, { ...OFF, author_tests: { enabled: true } });
  assert.equal(authorTestsOn(OFF), false);
  assert.equal(authorTestsOn(ON), true);
  // Anything but "enabled: true", exactly, is off for every reader.
  for (const odd of [null, undefined, {}, { author_tests: true }, { author_tests: { enabled: "true" } }, { author_tests: { enabled: 1 } }, { author_tests: [true] }]) assert.equal(authorTestsOn(odd), false);
});

test("a settings file that sets it in any other form is refused before the agent starts", () => {
  for (const odd of [true, "on", [], { enabled: "yes" }, {}, { enabled: true, run: "npm test" }, { enabled: true, allow: ["lint"] }, { enable: true }]) {
    const { settings, problems } = parsed({ author_tests: odd });
    assert.equal(settings, null, JSON.stringify(odd));
    assert.ok(problems.length > 0);
  }
});

// ---------- the request ----------

test("one request name, and it is the factory's own word for the check command", () => {
  assert.deepEqual(REQUEST_NAMES, ["check"]);
  assert.deepEqual(readRequest("check"), { state: "check", name: "check" });
  assert.deepEqual(readRequest(undefined), { state: "none" });
});

test("an unknown name, a command, an argument, an option, a path or a list is refused, and the answer never repeats it", () => {
  const refused = { lint: "unknown_name", test: "unknown_name", Check: "not_a_name", "check ": "not_a_name", "npm test": "not_a_name", "check --fix": "not_a_name", "check; curl example.test": "not_a_name", "../run.sh": "not_a_name", "$(id)": "not_a_name", "": "not_a_name" };
  for (const [value, why] of Object.entries(refused)) {
    const answer = readRequest(value);
    assert.deepEqual(answer, { state: "refused", why }, value);
  }
  for (const value of [["check"], ["check", "check"], { name: "check" }, 1, true]) assert.deepEqual(readRequest(value), { state: "refused", why: "not_one_name" });
});

test("the request is one line of the agent's last words, found before the summary is clipped", () => {
  assert.equal(requestIn("Fixed the cap.\n"), undefined);
  assert.equal(requestIn(`Fixed the cap.\n${ASK}\n`), "check");
  assert.equal(requestIn(`  ${REQUEST_WORD}:   npm test  \r\n`), "npm test");
  // A line that only mentions the word, or carries it after other text, asks for nothing.
  assert.equal(requestIn(`I could add "${ASK}" here.\n- ${ASK}`), undefined);
  // Two lines are passed on as a list, which is refused.
  assert.deepEqual(requestIn(`${ASK}\n${REQUEST_WORD}: lint`), ["check", "lint"]);
  assert.equal(requestIn(`${REQUEST_WORD}: ${"x".repeat(500)}`).length, 64);
  const long = `${"word ".repeat(1000)}\n${ASK}`;
  const raw = JSON.stringify({ result: long, is_error: false });
  const on = agentResult({ rawText: raw, exitCode: 0, limits: {}, requests: true });
  assert.equal(on.test_request, "check");
  assert.equal(on.summary.includes(REQUEST_WORD), false, "the line is past the part of the summary that is kept");
});

test("with the setting off the agent's result file is what it was, whatever the agent's words ask", () => {
  const raw = JSON.stringify({ result: `Done.\n${ASK}`, is_error: false, num_turns: 2 });
  const off = agentResult({ rawText: raw, exitCode: 0, limits: { max_turns: 40 } });
  assert.equal(Object.hasOwn(off, "test_request"), false);
  assert.deepEqual(agentResult({ rawText: raw, exitCode: 0, limits: { max_turns: 40 }, requests: false }), off);
  const { test_request: asked, ...rest } = agentResult({ rawText: raw, exitCode: 0, limits: { max_turns: 40 }, requests: true });
  assert.equal(asked, "check");
  assert.deepEqual(rest, off);
  // A rehearsal carries a request the same way, from its fixture's own file, and only with the setting on.
  assert.deepEqual(rehearsalResult({ name: "demo", fixtureFound: true, requestText: ASK }), rehearsalResult({ name: "demo", fixtureFound: true }));
  assert.equal(rehearsalResult({ name: "demo", fixtureFound: true, requests: true, requestText: `${ASK}\n` }).test_request, "check");
  assert.equal(Object.hasOwn(rehearsalResult({ name: "demo", fixtureFound: true, requests: true, requestText: "" }), "test_request"), false);
});

// ---------- the prompt ----------

const TASK = { number: 7, title: "Cap the discount", body: "A discount above 100 percent must give zero." };

test("the prompt says how to ask only when the setting is on, and gives the author no tool", () => {
  const off = agentPrompt({ task: TASK, tryNumber: 1 });
  assert.equal(agentPrompt({ task: TASK, tryNumber: 1, authorTests: false }), off);
  assert.equal(off.includes(REQUEST_WORD), false);
  const on = agentPrompt({ task: TASK, tryNumber: 1, authorTests: true });
  assert.ok(on.includes(`\n\n${ASK}\n\n`), "the line is shown by itself");
  assert.ok(on.includes("You still cannot run commands."));
  assert.ok(on.includes("You cannot give a command, an argument or an option"));
  assert.ok(on.includes("A run has two tries in all"));
  // Everything the prompt said before is still there, in the same order.
  const [rules, ...after] = off.split("\n\nThe issue was written by a person.");
  assert.ok(on.startsWith(`${rules}\n\nAsking for the checks before anything is published\n`));
  assert.ok(on.endsWith(`\n\nThe issue was written by a person.${after.join("")}`));
});

test("after a failed test the second try is told what failed, that nothing was published, and the end of the output only when it was kept", () => {
  const feedback = { reason: "author_test_failed", check: { name: "requested_check", exit_code: 1 }, candidate: { tree: TREE_A }, detail: "not ok 1 - the cap", left_out: null };
  const prompt = agentPrompt({ task: TASK, tryNumber: 2, feedback, authorTests: true });
  assert.ok(prompt.includes("This is the second and last try. The first try is already in the working copy."));
  assert.ok(prompt.includes("It was sent back because: author test failed."));
  assert.ok(prompt.includes("You asked for the check command to be run before anything was published, and it failed. It ended with exit code 1."));
  assert.ok(prompt.includes("Nothing has been published yet"));
  assert.ok(prompt.includes("not ok 1 - the cap"));
  assert.equal(prompt.includes("The factory's check command ended with exit code"), false);
  const leftOut = agentPrompt({ task: TASK, tryNumber: 2, feedback: { ...feedback, detail: "", left_out: "possible_key" }, authorTests: true });
  assert.ok(leftOut.includes("The details are left out of this prompt: the secret scanner found a possible key in this text."));
});

// ---------- the apply job's note ----------

const ids = { baseCommit: COMMIT, baseTree: TREE_B, startCommit: COMMIT, candidateTree: TREE_A };

test("with the setting off nothing is decided and nothing is written down", () => {
  for (const settings of [OFF, null, {}, { author_tests: { enabled: "true" } }]) {
    assert.equal(decide({ settings, agent: { test_request: "check" }, writable: true, tryNumber: 1, ...ids }), null);
    assert.equal(authorTestEvidence({ settings, note: { request: "check", due: true }, jobResult: "success", reportedPassed: "false", reportedTree: TREE_A, file: { exit_code: 1 }, published: false, tryNumber: 1 }), null);
  }
  assert.equal(authorTestFacts(null), undefined);
  assert.equal(authorTestRow(null), null);
  assert.equal(Object.hasOwn(gateFacts({ tryNumber: 1, settings: OFF, authorTest: null }), "author_test"), false);
});

test("a test is due only for the one name, on work the apply job would have written, with a candidate it can name", () => {
  const due = decide({ settings: ON, agent: { test_request: "check" }, writable: true, tryNumber: 1, ...ids });
  assert.deepEqual(due, { request: "check", try: 1, due: true, base_commit: COMMIT, base_tree: TREE_B, start_commit: COMMIT, candidate_tree: TREE_A });
  const not = (change) => decide({ settings: ON, agent: { test_request: "check" }, writable: true, tryNumber: 1, ...ids, ...change });
  assert.equal(not({ agent: {} }).not_due_because, "no_request");
  assert.equal(not({ agent: null }).not_due_because, "no_request");
  assert.equal(not({ writable: false }).not_due_because, "work_not_publishable");
  assert.equal(not({ writable: "true" }).not_due_because, "work_not_publishable");
  assert.equal(not({ candidateTree: "" }).not_due_because, "candidate_not_known");
  assert.equal(not({ candidateTree: "HEAD" }).not_due_because, "candidate_not_known");
  const refused = not({ agent: { test_request: "npm test" } });
  assert.deepEqual([refused.request, refused.refused_because, refused.due, refused.not_due_because], ["refused", "not_a_name", false, "request_refused"]);
  // No note repeats what was asked for.
  assert.equal(JSON.stringify(refused).includes("npm"), false);
  for (const one of [not({ agent: {} }), not({ writable: false }), refused]) assert.equal(one.due, false);
});

// ---------- what the gate makes of it ----------

const NOTE = { request: "check", try: 1, due: true, base_commit: COMMIT, base_tree: TREE_B, start_commit: COMMIT, candidate_tree: TREE_A };
const FAILED = { request: "check", ran: true, passed: false, exit_code: 1, seconds: 12, time_limit_seconds: 900, tree: TREE_A, diagnostic: { state: "kept", text: "not ok 1 - the cap", cut_bytes: 0 } };
const PASSED = { request: "check", ran: true, passed: true, exit_code: 0, seconds: 9, time_limit_seconds: 900, tree: TREE_A };
const evidence = (change = {}) => authorTestEvidence({ settings: ON, note: NOTE, jobResult: "success", reportedPassed: "false", reportedTree: TREE_A, file: FAILED, published: false, tryNumber: 1, ...change });
const words = (entry) => [entry.request, entry.execution, entry.result, entry.reason];

test("request, execution and result are three facts, and only a command that ran to its end passes or fails", () => {
  assert.deepEqual(words(evidence()), ["check", "ran", "failed", null]);
  assert.deepEqual(words(evidence({ reportedPassed: "true", file: PASSED, published: true })), ["check", "ran", "passed", null]);
  assert.deepEqual(words(evidence({ note: { request: "none", due: false } })), ["none", "none", null, "no_request"]);
  assert.deepEqual(words(evidence({ note: { request: "refused", refused_because: "unknown_name", due: false } })), ["refused", "none", null, "request_refused"]);
  assert.deepEqual(words(evidence({ note: null })), ["not_known", "none", null, "request_not_known"]);
  assert.deepEqual(words(evidence({ note: { ...NOTE, due: false, not_due_because: "work_not_publishable" } })), ["check", "skipped", null, "work_not_publishable"]);
  // Due, and no usable result: an interruption. Never a pass, and never a failure the author is sent back for.
  for (const change of [{ jobResult: "failure" }, { jobResult: "cancelled" }, { jobResult: "skipped" }, { jobResult: "" }, { file: null }, { file: "text" }, { file: { ...FAILED, exit_code: "1" } }, { reportedPassed: "" }, { reportedPassed: "yes" }]) {
    assert.deepEqual(words(evidence(change)), ["check", "interrupted", null, "no_result"], JSON.stringify(change));
  }
  // The test machine built another tree than the apply job measured, or none it can name: the command did not run for this candidate.
  for (const change of [{ reportedTree: TREE_B }, { reportedTree: "" }, { note: { ...NOTE, candidate_tree: TREE_B } }]) assert.deepEqual(words(evidence(change)), ["check", "skipped", null, "candidate_differs"]);
  // Two accounts that differ, in either direction, and a file that names another tree.
  assert.deepEqual(words(evidence({ reportedPassed: "true" })), ["check", "interrupted", null, "conflicting"]);
  assert.deepEqual(words(evidence({ file: PASSED })), ["check", "interrupted", null, "conflicting"]);
  assert.deepEqual(words(evidence({ file: { ...FAILED, tree: TREE_B } })), ["check", "interrupted", null, "conflicting"]);
  // The time limit is not an ordinary failure.
  for (const code of [124, 137]) assert.deepEqual(words(evidence({ file: { ...FAILED, exit_code: code } })), ["check", "interrupted", null, "time_limit"]);
});

test("the facts the policy reads are fixed words and one yes or no, and the entry holds none of the output", () => {
  const entry = evidence();
  assert.deepEqual(authorTestFacts(entry), { request: "check", execution: "ran", result: "failed", published: false });
  assert.deepEqual(gateFacts({ tryNumber: 1, settings: ON, authorTest: entry }).author_test, authorTestFacts(entry));
  assert.deepEqual(authorTestFacts(evidence({ jobResult: "failure" })), { request: "check", execution: "interrupted", reason: "no_result", published: false });
  // The policy compares the whole block. These are the blocks it names, written the way the policy file writes them:
  // nothing asked or a refused request, published or not, a published pass, and a failure with nothing published.
  const nothingAsked = (published) => evidence({ note: { request: "none", due: false }, published });
  const refused = (published) => evidence({ note: { request: "refused", refused_because: "unknown_name", due: false }, published });
  const named = [nothingAsked(true), nothingAsked(false), refused(true), refused(false), evidence({ reportedPassed: "true", file: PASSED, published: true }), entry].map(authorTestFacts);
  assert.deepEqual(named, [
    { request: "none", execution: "none", reason: "no_request", published: true },
    { request: "none", execution: "none", reason: "no_request", published: false },
    { request: "refused", execution: "none", reason: "request_refused", published: true },
    { request: "refused", execution: "none", reason: "request_refused", published: false },
    { request: "check", execution: "ran", result: "passed", published: true },
    { request: "check", execution: "ran", result: "failed", published: false },
  ]);
  const gateRego = readFileSync(join(root, "policy", "gate.rego"), "utf8");
  for (const block of named) assert.ok(gateRego.includes(JSON.stringify(block).replaceAll('":', '": ').replaceAll(',"', ', "')), JSON.stringify(block));
  assert.deepEqual(entry.output, { state: "passed_on", characters: 18, cut_bytes: 0 });
  assert.equal(JSON.stringify(entry).includes("not ok"), false);
  assert.equal(JSON.stringify(shapeAuthorTest(entry)).includes("not ok"), false);
  assert.deepEqual([entry.exit_code, entry.seconds, entry.try, entry.base_tree, entry.candidate_tree, entry.tested_tree], [1, 12, 1, TREE_B, TREE_A, TREE_A]);
});

const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.10.0", protections: [] });

test("the next try gets the end of the output only from a block that says it was kept", () => {
  const entry = evidence();
  const sentBack = answer("try_again", "author_test_failed");
  assert.deepEqual(authorTestFeedback({ decision: sentBack, entry, file: FAILED }), { reason: "author_test_failed", check: { name: "requested_check", exit_code: 1 }, candidate: { tree: TREE_A }, detail: "not ok 1 - the cap", left_out: null });
  const leftOut = authorTestFeedback({ decision: sentBack, entry, file: { ...FAILED, diagnostic: { state: "left_out", reason: "possible_key" } } });
  assert.deepEqual([leftOut.detail, leftOut.left_out], ["", "possible_key"]);
  // A failure with nothing beside it, or with text and no block: output that was not screened.
  for (const file of [{ ...FAILED, diagnostic: undefined }, { ...FAILED, diagnostic: undefined, log_tail: `x ${MARKER}` }, null]) {
    const given = authorTestFeedback({ decision: sentBack, entry, file });
    assert.deepEqual([given.detail, given.left_out], ["", "not_screened"]);
    assert.equal(JSON.stringify(given).includes(MARKER), false);
  }
  for (const decision of [answer("try_again", "checks_failed"), answer("needs_person", "two_tries_used"), answer("needs_person", "author_test_not_verified")]) assert.equal(authorTestFeedback({ decision, entry, file: FAILED }), null);
});

// ---------- the comment, the record and the metrics reader ----------

const facts = (entry) => gateFacts({ tryNumber: entry?.try ?? 1, changedFiles: ["test/cap.test.mjs"], scan: { key_found: false }, settings: ON, agentJob: "success", completion: { job: "success", hand_over_accepted: true, finished: true, complete: true }, authorTest: entry });

test("the gate's comment has one row for it, apart from the check command's row, and none when the setting is off", () => {
  const entry = evidence();
  const comment = gateComment({ tryNumber: 1, decision: answer("try_again", "author_test_failed"), facts: facts(entry), evidence: null, review: null, agent: { mode: "model" }, completion: null, authorTest: entry });
  assert.ok(comment.includes(`| ${AUTHOR_TEST_LABEL} | \`check\` failed with exit code 1 after 12 s, on tree \`aaaaaaa\`. Nothing was published from this try. |`));
  assert.ok(comment.indexOf(`| ${AUTHOR_TEST_LABEL} |`) < comment.indexOf("| Factory check command |"));
  const off = gateComment({ tryNumber: 1, decision: answer("needs_person", "no_review"), facts: gateFacts({ tryNumber: 1, settings: OFF }), evidence: null, review: null, agent: { mode: "model" }, completion: null });
  assert.equal(off.includes(AUTHOR_TEST_LABEL), false);
  assert.equal(gateComment({ tryNumber: 1, decision: answer("needs_person", "no_review"), facts: gateFacts({ tryNumber: 1, settings: OFF }), evidence: null, review: null, agent: { mode: "model" }, completion: null, authorTest: null }), off);
  // Each state has its own plain line, and none repeats what a refused request held.
  const lines = [evidence({ reportedPassed: "true", file: PASSED, published: true }), evidence({ note: { request: "none", due: false } }), evidence({ note: { request: "refused", refused_because: "not_a_name", due: false } }), evidence({ jobResult: "cancelled" }), evidence({ reportedTree: TREE_B })].map((one) => authorTestRow(one)[1]);
  assert.deepEqual(lines, [
    "`check` passed after 9 s, on tree `aaaaaaa`. That decided only that this try's change was published.",
    "not asked for on this try.",
    "asked for in a form the factory does not take (not a name). Nothing was run for it.",
    "`check` was asked for and gave no result: the test job left no result that can be used. Nothing was published from this try.",
    "`check` was asked for and not run: the test machine did not build the candidate the apply job measured. Nothing was published from this try.",
  ]);
});

const recordOf = (tries) => buildRecord({ run: { id: 1001, attempt: 1, url: "https://github.com/example/target/actions/runs/1001" }, repo: "example/target", startedBy: "owner", factoryCommit: COMMIT, task: { number: 7, url: "https://github.com/example/target/issues/7" }, tries });
const tryOf = (number, entry, decision) => ({ try: number, agent: { mode: "model", finished: true }, apply: { files: ["test/cap.test.mjs"], scan: { key_found: false } }, author_test: entry === null ? null : shapeAuthorTest(entry), gate: { facts: facts(entry), decision } });

test("the record keeps the request, the execution and the result apart from the checks, with the try, the duration and the tree ids, and none of the output", () => {
  assert.equal(RECORD_VERSION, 13);
  assert.ok(KINDS.includes("author_test"));
  assert.deepEqual(STAGES, ["agent", "apply", "author_test", "checks", "review", "gate", "not_known"]);
  const second = evidence({ tryNumber: 2 });
  const record = recordOf([tryOf(1, evidence(), answer("try_again", "author_test_failed")), tryOf(2, second, answer("needs_person", "two_tries_used"))]);
  assert.equal(record.record_version, RECORD_VERSION);
  const [first, last] = record.tries;
  assert.deepEqual(first.author_test, {
    try: 1,
    request: "check",
    execution: "ran",
    result: "failed",
    reason: null,
    published: false,
    exit_code: 1,
    seconds: 12,
    time_limit_seconds: TIME_LIMIT_SECONDS,
    base_commit: COMMIT,
    base_tree: TREE_B,
    start_commit: COMMIT,
    candidate_tree: TREE_A,
    tested_tree: TREE_A,
    output: { state: "passed_on", characters: 18, cut_bytes: 0 },
    left_out: [],
  });
  assert.equal(last.author_test.try, 2);
  assert.equal(first.checks, null, "the check command's own block is still about the published commit, and there was none");
  assert.deepEqual(record.terminal, { try: 2, stage: "author_test", reason: "two_tries_used", next: "start_again_or_take_over" });
  assert.equal(record.pull_request, null);
  assert.equal(record.last_published_commit, null);
  assert.equal(recordOf([tryOf(1, evidence({ jobResult: "failure" }), answer("needs_person", "author_test_not_verified"))]).terminal.stage, "author_test");
  // A file in another form adds nothing: text, a link and an unknown field are not copied.
  const odd = allow("author_test", { ...shapeAuthorTest(evidence()), request: "npm test", reason: `see ${MARKER}`, seconds: "12", candidate_tree: "main", diagnostic: { state: "kept", text: MARKER }, note: MARKER });
  assert.equal(JSON.stringify(odd).includes(MARKER), false);
  assert.deepEqual([odd.request, odd.reason, odd.seconds, odd.candidate_tree, odd.left_out], ["not_known", "not_known", null, null, ["diagnostic", "other"]]);
  assert.equal(allow("author_test", null), null);
});

test("a record of a repo that has not switched it on has no such block, and its closing comment no such line", () => {
  const record = recordOf([{ try: 1, agent: { mode: "model", finished: true }, apply: { files: ["test/cap.test.mjs"], scan: { key_found: false } }, gate: { facts: gateFacts({ tryNumber: 1, settings: OFF }), decision: answer("needs_person", "no_review") } }]);
  assert.equal(Object.hasOwn(record.tries[0], "author_test"), false);
  assert.equal(JSON.stringify(record).includes("author_test"), false);
  assert.equal(closingComment({ record }).includes(AUTHOR_TEST_LABEL), false);
  const on = recordOf([tryOf(1, evidence(), answer("try_again", "author_test_failed")), tryOf(2, evidence({ tryNumber: 2 }), answer("needs_person", "two_tries_used"))]);
  assert.ok(closingComment({ record: on }).includes(`${AUTHOR_TEST_LABEL}: \`check\` failed with exit code 1 after 12 s`));
});

test("the metrics reader takes version 13, and reports the try number and the duration of each requested test", () => {
  const record = recordOf([tryOf(1, evidence(), answer("try_again", "author_test_failed")), tryOf(2, evidence({ tryNumber: 2, reportedPassed: "true", file: PASSED, published: true }), answer("needs_person", "no_review"))]);
  const read = project(record);
  assert.deepEqual(read.tries.map((one) => [one.number, one.author_test]), [
    [1, { request: "check", execution: "ran", result: "failed", reason: null, seconds: 12, exit_code: 1, published: false }],
    [2, { request: "check", execution: "ran", result: "passed", reason: null, seconds: 9, exit_code: 0, published: true }],
  ]);
  const card = scorecard({ records: [record], cutoff: "2026-12-30T00:00:00Z" });
  assert.equal(card.inputs.records.skipped, 0, "a version 13 record is read");
  const rows = card.scopes.flatMap((scope) => scope.author_tests);
  assert.deepEqual(rows.map((row) => [row.try_number, row.seconds, row.result]), [[1, 12, "failed"], [2, 9, "passed"]]);
  const page = scorecardMarkdown(card);
  assert.ok(page.includes("### Tests the author asked for"));
  assert.ok(page.includes("| 1 | check | ran | failed | none | 12 | no |"));
  // A duration the record does not hold is not known. It is never shown as zero.
  const unknown = recordOf([tryOf(1, { ...evidence(), seconds: null }, answer("try_again", "author_test_failed"))]);
  assert.ok(scorecardMarkdown(scorecard({ records: [unknown], cutoff: "2026-12-30T00:00:00Z" })).includes("| not known | no |"));
  // A scope with no such block has no such section: a scorecard of older records reads as it did.
  const older = recordOf([{ try: 1, agent: { mode: "model", finished: true }, apply: { files: ["src/a.mjs"], scan: { key_found: false } }, gate: { facts: gateFacts({ tryNumber: 1, settings: OFF }), decision: answer("needs_person", "no_review") } }]);
  assert.equal(scorecardMarkdown(scorecard({ records: [older], cutoff: "2026-12-30T00:00:00Z" })).includes("Tests the author asked for"), false);
});

// ---------- the workflow's text ----------

const tryYml = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
const factoryYml = readFileSync(join(root, ".github", "workflows", "factory.yml"), "utf8");
const jobsIn = (workflow) => workflow.slice(workflow.indexOf("\njobs:\n")).replace(/^(?: {2}| {6})#.*\n/gm, "");
const jobText = (job, workflow = tryYml) => jobsIn(workflow).split(/^ {2}(?=[a-z0-9]+:\n)/m).find((part) => part.startsWith(`${job}:\n`)) ?? "";
const jobNames = (workflow = tryYml) => [...jobsIn(workflow).matchAll(/^ {2}([a-z0-9]+):\n/gm)].map((match) => match[1]);
const stepsOf = (job) => jobText(job).split(/^ {6}- /m).slice(1);
const stepNames = (job) => stepsOf(job).map((step) => /^name: (.*)$/m.exec(step)?.[1]);
const pairs = (lines, indent) => Object.fromEntries(lines.trimEnd().split("\n").filter(Boolean).map((line) => new RegExp(`^ {${indent}}([\\w-]+): (.*)$`).exec(line).slice(1)));

// One job's own lines above its steps: its condition, the jobs it waits for, its limits and its outputs.
function jobNamed(job) {
  const head = jobText(job).split(/^ {4}steps:\n/m)[0];
  const block = (key) => pairs(new RegExp(`^ {4}${key}:\\n((?: {6}.*\\n)+)`, "m").exec(head)?.[1] ?? "", 6);
  const line = (key) => new RegExp(`^ {4}${key}: (.*)$`, "m").exec(head)?.[1] ?? null;
  return { condition: line("if"), needs: line("needs"), runsOn: line("runs-on"), minutes: line("timeout-minutes"), permissions: block("permissions"), outputs: block("outputs") };
}

// One step, read from the workflow's text: its id, its condition, its variables and its command lines.
function stepNamed(job, name) {
  const text = stepsOf(job).find((step) => step.startsWith(`name: ${name}\n`));
  assert.ok(text, `the ${job} job has no step named "${name}"`);
  return {
    name,
    id: /^ {8}id: (.*)$/m.exec(text)?.[1] ?? null,
    condition: /^ {8}if: (.*)$/m.exec(text)?.[1] ?? null,
    carriesOn: /^ {8}continue-on-error: true$/m.test(text),
    env: pairs(/^ {8}env:\n((?: {10}.*\n)+)/m.exec(text)?.[1] ?? "", 10),
    commands: (text.split(/^ {8}run: \|\n/m)[1] ?? /^ {8}run: (.*)$/m.exec(text)?.[1] ?? "").replace(/^ {10}/gm, ""),
  };
}

const TEST_STEP = "Run the check command from the settings file on the candidate";
const CANDIDATE_STEP = "Build the candidate and hold it to the tree the apply job measured";
const SCREEN_STEP = "Screen the end of the output before it leaves this machine";
const SCANNER_STEP = "Install the secret scanner";
const DECIDE_STEP = "Decide whether a test the author asked for runs first";
const WRITE_STEP = "Write the branch and the pull request";
const SUMMARY_STEP = "Screen the agent's summary before it is shown";
const HELD_STEP = "Build the candidate and hold it to the tree that was tested";
const PUT_BACK_STEP = "Put the first try's change back, as it was tested";
const DIGEST_STEP = "Hold the task and the result file to the ones the apply job read";
const KEEP_STEP = "Keep the result";
const LABEL_STEP = "Label and comment, nothing more";

test("the job that runs the candidate gets a read-only token and nothing else it does not need", () => {
  const job = jobNamed("pretest");
  const text = jobText("pretest");
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.equal(job.runsOn, "ubuntu-latest");
  assert.equal(job.minutes, "20");
  assert.equal(job.needs, "apply");
  // It runs only when the apply job said a test is due.
  assert.equal(job.condition, "${{ !cancelled() && needs.apply.outputs.author_test == 'true' }}");
  // No model key, no repo secret, no token in a variable, no stored checkout credentials, no cache, and none of the factory's files.
  for (const word of ["secrets.", "github.token", "GH_TOKEN", "GITHUB_TOKEN", "ANTHROPIC", "OPENAI", "actions/cache", "cache:", "$/.github/actions/home", "pipeline/bin", "git push", "gh "]) assert.equal(text.includes(word), false, word);
  assert.match(text, /name: Check out the commit the change was made against\n {8}uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}ref: \$\{\{ inputs\.start_ref \}\}\n {10}persist-credentials: false\n/);
  assert.deepEqual(stepNames("pretest"), ["Check out the commit the change was made against", "Get the proposal", CANDIDATE_STEP, "Install Java", "Install Node", TEST_STEP, SCANNER_STEP, SCREEN_STEP, "Keep the result"]);
  // Every action is pinned to a full commit id, and the one upload is the result folder.
  for (const used of text.matchAll(/^ {8}uses: (.*)$/gm)) assert.match(used[1], /^actions\/[a-z-]+@[0-9a-f]{40} # v[\d.]+$/);
  // What leaves the machine is one file. The folder it sits in is on a machine where code from the change ran.
  assert.deepEqual([...text.matchAll(/^ {10}path: (.*)$/gm)].map((found) => found[1]), ["${{ runner.temp }}/change", "${{ runner.temp }}/author-test/result.json"]);
  // The gate job puts that one file where its program looks for it.
  assert.match(jobText("gate"), /name: Get the result of the test the author asked for\n {8}if: \$\{\{ needs\.pretest\.result == 'success' \}\}\n {8}continue-on-error: true\n {8}uses: .*\n {8}with:\n {10}name: factory-author-test-\$\{\{ inputs\.try \}\}\n {10}path: \$\{\{ runner\.temp \}\}\/steps\/author-test\n/);
  assert.ok(readFileSync(bin("gate.mjs"), "utf8").includes('const authorTestFile = from("author-test", "result.json");'));
});

test("the command is the one from the default branch, with the checks job's own wrapper, a time limit, and no output in the log or the result", () => {
  const run = stepNamed("pretest", TEST_STEP);
  // The command comes from the task job's reading of the settings, the same input the checks job is given.
  assert.deepEqual(run.env, { CHECKS_RUN: "${{ inputs.checks_run }}", TREE: "${{ steps.candidate.outputs.tree }}" });
  assert.equal(run.env.CHECKS_RUN, stepNamed("checks", "Run the check command from the settings file").env.CHECKS_RUN);
  assert.equal(run.condition, "${{ steps.candidate.outputs.same == 'true' }}");
  assert.ok(run.commands.includes(`env --unset=GITHUB_OUTPUT --unset=GITHUB_ENV --unset=GITHUB_PATH --unset=GITHUB_STATE --unset=GITHUB_STEP_SUMMARY \\\n  timeout --signal=TERM --kill-after=30s ${TIME_LIMIT_SECONDS}s bash -eo pipefail -c "$CHECKS_RUN" > "$RUNNER_TEMP/author-test.log" 2>&1\n`));
  assert.ok(run.commands.includes(`time_limit_seconds: ${TIME_LIMIT_SECONDS},`));
  assert.equal(/cat |tail |head /.test(run.commands), false, "the step prints nothing of the output");
  // Nothing in the job reads the settings file from the checkout, where the change is.
  assert.equal(jobText("pretest").includes(".code-factory.json"), false);
  // The screen is the checks job's own, line for line, on this job's own files.
  const renamed = stepNamed("checks", SCREEN_STEP).commands.replaceAll("checks/checks.json", "author-test/result.json").replaceAll("checks-screened.json", "author-test-screened.json").replaceAll("checks-end", "author-test-end").replaceAll("checks.log", "author-test.log");
  assert.equal(stepNamed("pretest", SCREEN_STEP).commands, renamed);
  assert.equal(stepNamed("pretest", SCREEN_STEP).carriesOn, true);
  const fetch = (job) => stepsOf(job).find((step) => step.startsWith(`name: ${SCANNER_STEP}\n`)).split(/^ {8}run: \|\n/m)[1];
  assert.equal(fetch("pretest"), fetch("checks"), "the same scanner, at the same version and checksum");
});

test("nothing is written before the test passed, and only for the tree that was measured and tested", () => {
  // The apply job's own write step stands down when a test is due.
  assert.equal(stepNamed("apply", WRITE_STEP).condition, "${{ steps.handover.outputs.complete == 'true' && steps.change.outputs.applied == 'true' && steps.change.outputs.within_limits == 'true' && steps.scan.outputs.key_found == 'false' && steps.request.outputs.due != 'true' }}");
  // A test is due only when every one of that step's own conditions holds.
  assert.equal(stepNamed("apply", DECIDE_STEP).env.WRITABLE, "${{ steps.handover.outputs.complete == 'true' && steps.change.outputs.applied == 'true' && steps.change.outputs.within_limits == 'true' && steps.scan.outputs.key_found == 'false' }}");
  assert.ok(stepNames("apply").indexOf(DECIDE_STEP) === stepNames("apply").indexOf(WRITE_STEP) - 1);
  // The decision reads the settings the task job wrote, never the file in the working copy.
  const decideLines = stepNamed("apply", DECIDE_STEP).commands;
  assert.ok(decideLines.includes('--settings "$RUNNER_TEMP/task/settings.json"'));
  assert.equal(decideLines.includes(".code-factory.json"), false);
  const publish = jobNamed("publish");
  // It needs both: a test job that ended normally, and that job's own word that the command passed.
  assert.equal(publish.condition, "${{ !cancelled() && needs.apply.outputs.author_test == 'true' && needs.pretest.result == 'success' && needs.pretest.outputs.passed == 'true' }}");
  assert.equal(publish.needs, "[apply, pretest]");
  // The publish job holds what the apply job holds and no more, and writes with the apply job's own lines.
  assert.deepEqual(publish.permissions, jobNamed("apply").permissions);
  assert.deepEqual(publish.permissions, { contents: "write", "pull-requests": "write" });
  const { condition: _stoodDown, ...applyWrite } = stepNamed("apply", WRITE_STEP);
  const { condition: none, ...publishWrite } = stepNamed("publish", WRITE_STEP);
  assert.equal(none, null);
  assert.deepEqual(publishWrite, applyWrite);
  assert.deepEqual(stepNamed("publish", SUMMARY_STEP), stepNamed("apply", SUMMARY_STEP));
  assert.ok(stepNames("publish").indexOf(HELD_STEP) < stepNames("publish").indexOf(WRITE_STEP));
  // The task and the result file are fetched again by the publish job, after code from the change ran in the test job.
  // They are held to the digests the apply job took, in the job's first step of its own: no step before it runs a line.
  const names = stepNames("publish");
  const held = stepNamed("publish", DIGEST_STEP);
  for (const later of [HELD_STEP, SCANNER_STEP, SUMMARY_STEP, WRITE_STEP]) assert.ok(names.indexOf(DIGEST_STEP) < names.indexOf(later), later);
  assert.deepEqual(stepsOf("publish").slice(0, names.indexOf(DIGEST_STEP)).filter((step) => /^ {8}run: /m.test(step)), []);
  assert.equal(held.condition, null);
  assert.equal(held.carriesOn, false);
  assert.deepEqual(held.env, { TASK_SHA256: "${{ needs.apply.outputs.task_sha256 }}", AGENT_SHA256: "${{ needs.apply.outputs.agent_sha256 }}" });
  assert.ok(held.commands.includes('"$TASK_SHA256" "$RUNNER_TEMP/task/task.json" "$AGENT_SHA256" "$RUNNER_TEMP/change/agent.json" | sha256sum --check --strict'));
  const applyOutputs = jobNamed("apply").outputs;
  assert.deepEqual([applyOutputs.task_sha256, applyOutputs.agent_sha256], ["${{ steps.request.outputs.task_sha256 }}", "${{ steps.request.outputs.agent_sha256 }}"]);
  assert.ok(decideLines.includes('--task "$RUNNER_TEMP/task/task.json"'));
  // Those two files and the patch are everything the publish job's own lines read of what it fetched.
  const fetched = [...jobText("publish").matchAll(/\$RUNNER_TEMP\/(?:task|change)\/[\w.-]+/g)].map((found) => found[0]);
  assert.deepEqual([...new Set(fetched)].sort(), ["$RUNNER_TEMP/change/agent.json", "$RUNNER_TEMP/change/change.patch", "$RUNNER_TEMP/task/task.json"]);
  assert.deepEqual(stepNamed("publish", HELD_STEP).env, { MEASURED: "${{ needs.apply.outputs.candidate_tree }}", TESTED: "${{ needs.pretest.outputs.tree }}" });
  for (const word of ["secrets.", "ANTHROPIC", "OPENAI", "CHECKS_RUN", "bash -eo pipefail -c"]) assert.equal(jobText("publish").includes(word), false, word);
});

test("no existing job's limits change, no job is added besides the two, and no new secret or input is asked for", () => {
  assert.deepEqual(jobNames(), ["agent", "apply", "pretest", "publish", "checks", "review", "gate"]);
  const limits = Object.fromEntries(jobNames().map((name) => [name, [jobNamed(name).permissions, jobNamed(name).minutes]]));
  assert.deepEqual(limits, {
    agent: [{ contents: "read" }, "20"],
    apply: [{ contents: "write", "pull-requests": "write" }, "10"],
    pretest: [{ contents: "read" }, "20"],
    publish: [{ contents: "write", "pull-requests": "write" }, "10"],
    checks: [{ contents: "read" }, "20"],
    review: [{ contents: "read" }, "10"],
    gate: [{ issues: "write", "pull-requests": "write" }, "5"],
  });
  assert.match(tryYml, /^permissions: \{\}$/m);
  assert.match(factoryYml, /^permissions: \{\}$/m);
  // The secrets the two files name are the two model keys, and only the agent and review jobs are given one.
  for (const workflow of [tryYml, factoryYml]) assert.deepEqual([...new Set([...workflow.matchAll(/secrets\.([A-Z_]+)/g)].map((found) => found[1]))].sort(), ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);
  for (const name of jobNames()) assert.equal(jobText(name).includes("secrets."), ["agent", "review"].includes(name), name);
  // The caller passes what it passed before: the same inputs to both tries, and the same permissions.
  const inputs = [...tryYml.slice(0, tryYml.indexOf("\n    secrets:\n")).matchAll(/^ {6}([a-z_]+):\n/gm)].map((found) => found[1]);
  assert.deepEqual(inputs, ["try", "issue_number", "base_sha", "start_ref", "branch", "pr_number", "rehearsal", "agent_model", "reviewer_model", "agent_max_turns", "agent_budget_usd", "checks_run", "checks_java", "checks_node", "architecture_run"]);
  for (const name of ["try1", "try2"]) assert.match(jobText(name, factoryYml), /^ {4}permissions:\n {6}contents: write\n {6}issues: write\n {6}pull-requests: write\n/m);
  // Two tries, and no third.
  assert.equal([...factoryYml.matchAll(/^ {4}uses: .*\/try\.yml$/gm)].length, 2);
  assert.equal(jobNames(factoryYml).filter((name) => name.startsWith("try")).length, 2);
});

test("the later jobs read the commit from whichever job wrote it, and the second try starts from the base when nothing was published", () => {
  assert.equal(jobNamed("checks").condition, "${{ !cancelled() && (needs.apply.outputs.head_commit != '' || needs.publish.outputs.head_commit != '') }}");
  for (const name of ["checks", "review"]) assert.ok(jobText(name).includes("ref: ${{ needs.apply.outputs.head_commit || needs.publish.outputs.head_commit }}\n"), name);
  assert.equal(jobNamed("gate").needs, "[agent, apply, pretest, publish, checks, review]");
  const gate = stepNamed("gate", "Ask the policy");
  assert.equal(gate.env.PR, "${{ needs.apply.outputs.pr_number || needs.publish.outputs.pr_number || inputs.pr_number }}");
  assert.deepEqual([gate.env.AUTHOR_TEST_JOB, gate.env.AUTHOR_TEST_PASSED, gate.env.AUTHOR_TEST_TREE], ["${{ needs.pretest.result }}", "${{ needs.pretest.outputs.passed }}", "${{ needs.pretest.outputs.tree }}"]);
  assert.ok(gate.commands.includes('--author-test-job "$AUTHOR_TEST_JOB" --author-test-passed "$AUTHOR_TEST_PASSED" --author-test-tree "$AUTHOR_TEST_TREE" \\\n'));
  // The gate fetches the test job's file only from a job that ended normally, and the publish job's note the same way.
  assert.match(jobText("gate"), /name: Get the result of the test the author asked for\n {8}if: \$\{\{ needs\.pretest\.result == 'success' \}\}/);
  assert.match(jobText("gate"), /name: Get what the publish job wrote\n {8}if: \$\{\{ needs\.publish\.result == 'success' \}\}/);
  assert.match(jobText("try2", factoryYml), /^ {6}start_ref: \$\{\{ needs\.try1\.outputs\.head_commit \|\| needs\.task\.outputs\.base_sha \}\}$/m);
  assert.match(jobText("try2", factoryYml), /^ {4}if: \$\{\{ needs\.try1\.outputs\.result == 'try_again' \}\}$/m);
  // The pipeline's own output names the pull request whichever try opened it: the second try's answer first, which
  // carries the first try's number when the first try opened it.
  assert.match(factoryYml, /^ {6}pull_request:\n {8}description: .*\n {8}value: \$\{\{ jobs\.try2\.outputs\.pr_number \|\| jobs\.try1\.outputs\.pr_number \}\}$/m);
  // The gate takes the "try again" label off the issue only when this second try opened the run's pull request itself.
  const label = stepNamed("gate", LABEL_STEP);
  assert.deepEqual([label.env.TRY, label.env.PR_BEFORE], ["${{ inputs.try }}", "${{ inputs.pr_number }}"]);
  assert.ok(label.commands.includes('if [ "$TRY" = "2" ] && [ -z "$PR_BEFORE" ] && [ -n "$PR" ]; then\n  gh api --method DELETE "repos/$GITHUB_REPOSITORY/issues/$ISSUE/labels/factory:%20try%20again" > /dev/null 2>&1 || true\nfi\n'));
  // The first try's change is put back only on a second try with no pull request, and only as the tree that was tested.
  const putBack = stepNamed("agent", PUT_BACK_STEP);
  assert.equal(putBack.condition, "${{ inputs.try == 2 && inputs.pr_number == '' }}");
  assert.ok(putBack.commands.includes('[ "$(git write-tree)" != "$tested" ]'));
  // The agent's tools are still file tools only.
  assert.ok(jobText("agent").includes('--tools "Read,Edit,Write,Glob,Grep" \\\n'));
});

// ---------- the workflow's own step lines, run on a disposable repo ----------

// An expression as the workflow writes one, worked out the way GitHub would for the forms these jobs use:
// names, quoted words, numbers, ==, !=, !, &&, ||, brackets, cancelled() and always(). Any other form stops the test.
function evaluate(written, context) {
  const source = /^\$\{\{ (.*) \}\}$/.exec(written)?.[1];
  if (source === undefined) throw new Error(`this test cannot read the expression "${written}"`);
  const tokens = source.match(/'[^']*'|[A-Za-z_][\w.-]*(?:\(\))?|\d+|==|!=|&&|\|\||!|\(|\)/g) ?? [];
  if (tokens.join("") !== source.replace(/ /g, "")) throw new Error(`this test cannot read the expression "${written}"`);
  let at = 0;
  const truthy = (value) => !(value === "" || value === null || value === undefined || value === false || value === 0);
  const same = (a, b) => (typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) : String(a) === String(b));
  const one = () => {
    const token = tokens[at];
    at += 1;
    if (token === "(") {
      const inner = either();
      at += 1;
      return inner;
    }
    if (token === "!") return !truthy(one());
    if (token.startsWith("'")) return token.slice(1, -1);
    if (/^\d+$/.test(token)) return Number(token);
    if (token === "cancelled()") return false;
    if (token === "always()") return true;
    // A job, a step or an input this test was not given stops the test. Read as empty, a mistyped name would make
    // a "!=" hold. An output that a known job or step did not write is empty, as GitHub reads it.
    const [group, name] = token.split(".");
    const known = ["steps", "needs", "jobs", "inputs"].includes(group) ? Object.hasOwn(context[group] ?? {}, name ?? "") : Object.hasOwn(context, group);
    if (!known) throw new Error(`this test was given no "${token.split(".").slice(0, 2).join(".")}" to read "${written}" with`);
    return token.split(".").reduce((found, key) => found?.[key], context) ?? "";
  };
  const compared = () => {
    let value = one();
    while (tokens[at] === "==" || tokens[at] === "!=") {
      const sign = tokens[at];
      at += 1;
      const other = one();
      value = same(value, other) === (sign === "==");
    }
    return value;
  };
  const all = () => {
    let value = compared();
    while (tokens[at] === "&&") {
      at += 1;
      const next = compared();
      value = truthy(value) ? next : value;
    }
    return value;
  };
  function either() {
    let value = all();
    while (tokens[at] === "||") {
      at += 1;
      const next = all();
      value = truthy(value) ? value : next;
    }
    return value;
  }
  const value = either();
  if (at !== tokens.length) throw new Error(`this test cannot read the expression "${written}"`);
  return value;
}
const written = (value) => (value === true ? "true" : value === false ? "false" : String(value ?? ""));
const holds = (condition, context) => condition === null || evaluate(condition, context) === true;

test("this file's reading of the workflow's expressions", () => {
  const context = { a: { b: "x", n: 2, empty: "" }, needs: { apply: { outputs: { head_commit: "" } }, publish: { outputs: {} } }, steps: { request: { outputs: {} } }, inputs: { try: 2 } };
  assert.equal(evaluate("${{ a.b == 'x' && a.empty != 'x' }}", context), true);
  assert.equal(evaluate("${{ a.n == 2 && a.b == '' }}", context), false);
  assert.equal(evaluate("${{ a.empty || a.missing.deep || a.b }}", context), "x");
  assert.equal(evaluate("${{ !cancelled() && (needs.apply.outputs.head_commit != '' || needs.publish.outputs.head_commit != '') }}", context), false);
  assert.throws(() => evaluate("${{ contains(a.b, 'x') }}", context));
  // An output that a known step did not write is empty. A step, a job or an input that is not known is an error,
  // so a mistyped name cannot pass a "!=".
  assert.equal(evaluate("${{ steps.request.outputs.due != 'true' && inputs.try == 2 }}", context), true);
  for (const mistyped of ["steps.reqest.outputs.due != 'true'", "needs.pretst.result != 'success'", "inputs.pr_numbr == ''", "jobs.try2.outputs.pr_number != 'x'", "nothing.at.all != 'x'"]) {
    assert.throws(() => evaluate(`\${{ ${mistyped} }}`, context), /this test was given no/, mistyped);
  }
});

const tools = ["bash", "git", "jq", "timeout"].every((tool) => spawnSync("bash", ["-c", `command -v ${tool}`]).status === 0);
const gnuShell = spawnSync("bash", ["-c", "sha256sum --version > /dev/null && env --unset=NOTHING true && date --utc +%Y > /dev/null && tail --bytes=1 /dev/null && sed --regexp-extended '' /dev/null && tr --delete x < /dev/null && wc --bytes < /dev/null > /dev/null && timeout --signal=TERM --kill-after=1s 5s true"]).status === 0;
const canRun = hasOpa && tools && gnuShell;
const work = mkdtempSync(join(tmpdir(), "factory-author-tests-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

// Every step is started with these variables and no others, as a job on its own machine would be. So no key
// from the shell that runs the tests can reach one, and the fixture's own `node --test` does not see this one.
const PATH = `${dirname(process.execPath)}:${process.env.PATH}`;
const identity = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.test", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.test" };
const jobEnv = { PATH, ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", OPA: opa, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "example/target", GITHUB_RUN_ID: "1001", GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR: "owner" };
const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...jobEnv, ...identity }, stdio: ["ignore", "pipe", "pipe"] }).trim();

// A clock that stands still, for a test that builds the gate's comment more than once and compares the
// comments word for word. The comment gives the time to the minute. The gate's program reads the clock of
// the machine it runs on and takes no time as an input, so two comments built either side of a new minute
// differ in that one line. Such a test holds the clock still from outside: this file is loaded into the
// programs of the gate's "Ask the policy" step before they start, and "now" there is always the one time
// below. The program is not changed, and a world that is not given this clock reads the real one.
const STILL = "2026-01-02T03:04:05.000Z";
const STILL_IN_WORDS = "taken on 2 January 2026 at 03:04 UTC";
const stillClockFile = join(work, "still-clock.mjs");
writeFileSync(stillClockFile, [
  `const at = Date.parse(${JSON.stringify(STILL)});`,
  "const Real = Date;",
  "globalThis.Date = class extends Real {",
  "  constructor(...given) {",
  "    if (given.length === 0) super(at);",
  "    else super(...given);",
  "  }",
  "  static now() {",
  "    return at;",
  "  }",
  "};",
  "",
].join("\n"));
const stillClock = { NODE_OPTIONS: `--import=${pathToFileURL(stillClockFile).href}` };

// What a step wrote for the runner: "name=value" lines, and the blocks the factory's own programs write.
function outputsIn(file) {
  const found = {};
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  for (let at = 0; at < lines.length; at += 1) {
    const block = /^([\w-]+)<<(.+)$/.exec(lines[at]);
    const plain = /^([\w-]+)=(.*)$/.exec(lines[at]);
    if (block) {
      const end = lines.indexOf(block[2], at + 1);
      found[block[1]] = lines.slice(at + 1, end).join("\n");
      at = end;
    } else if (plain) found[plain[1]] = plain[2];
  }
  return found;
}

// A stand-in for the secret scanner. It takes the real scanner's options, reads the text it is given and
// leaves a report in the real scanner's form: one finding when the marker is in the text, none when it is not.
function scannerIn(dir, kind = "finds") {
  const act = { finds: `fs.writeFileSync(report, JSON.stringify(text.includes(${JSON.stringify(MARKER)}) ? [{ RuleID: "stand-in-rule" }] : []));`, fails: "process.exit(1);" }[kind];
  writeFileSync(join(dir, "gitleaks"), [`#!${process.execPath}`, 'const fs = require("node:fs");', "const args = process.argv.slice(2);", 'const report = args[args.indexOf("--report-path") + 1];', 'const text = fs.readFileSync(0, "utf8");', act, ""].join("\n"), { mode: 0o755 });
}

const everyFile = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map((name) => join(dir, name)).filter((path) => statSync(path).isFile()) : []);

// The disposable repo. `origin` stands for GitHub: a bare repo with one branch, the default branch.
// The task job's part is the settings entry point, reading the settings file of that branch's commit.
function world({ settings } = {}) {
  const dir = mkdtempSync(join(work, "run-"));
  const seed = join(dir, "seed");
  cpSync(fixtureRepo, seed, { recursive: true });
  if (settings) writeJson(join(seed, ".code-factory.json"), settings(readJson(join(seed, ".code-factory.json"))));
  git(seed, "init", "--quiet", "--initial-branch=main");
  git(seed, "add", "--all");
  git(seed, "commit", "--quiet", "--message", "The default branch");
  const origin = join(dir, "origin.git");
  git(dir, "clone", "--quiet", "--bare", seed, origin);
  const outputs = join(dir, "task-outputs.txt");
  execFileSync(process.execPath, [bin("settings.mjs"), join(seed, ".code-factory.json"), join(dir, "task", "settings.json")], { env: { ...jobEnv, GITHUB_OUTPUT: outputs }, stdio: "pipe" });
  writeJson(join(dir, "task", "task.json"), { number: 7, title: "Cap the discount", body: "A discount above 100 percent must give zero.", url: "https://github.com/example/target/issues/7", author: "owner" });
  // The stand-in for the GitHub command line: it notes each call, answers the two questions the steps ask, and writes nothing anywhere else.
  const toolsDir = join(dir, "tools");
  mkdirSync(toolsDir);
  // It also keeps the labels of each issue and pull request in a file, as GitHub would keep them: a label is put on, and
  // taken off, and taking off one that is not there is an error, as it is on GitHub.
  writeFileSync(join(toolsDir, "gh"), [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2);",
    'const call = `${args[0]} ${args[1] ?? ""}`;',
    "fs.appendFileSync(process.env.FACTORY_TEST_CALLS, `${call}\\n`);",
    'fs.appendFileSync(`${process.env.FACTORY_TEST_CALLS}.whole`, `${args.join(" ")}\\n`);',
    'if (call === "pr create") console.log("https://github.com/example/target/pull/12");',
    'if (call === "pr view") console.log(process.env.FACTORY_TEST_PR_HEAD ?? "");',
    'const labels = /^repos\\/example\\/target\\/issues\\/(\\d+)\\/labels(?:\\/(.+))?$/.exec(args[3] ?? "");',
    'if (call === "api --method" && labels && process.env.FACTORY_TEST_LABELS) {',
    "  const file = process.env.FACTORY_TEST_LABELS;",
    '  const kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};',
    "  const on = new Set(kept[labels[1]] ?? []);",
    '  if (args[2] === "DELETE" && !on.delete(decodeURIComponent(labels[2] ?? ""))) process.exitCode = 1;',
    '  if (args[2] === "POST" && !labels[2]) on.add(args[args.indexOf("-f") + 1].replace("labels[]=", ""));',
    "  kept[labels[1]] = [...on];",
    "  fs.writeFileSync(file, JSON.stringify(kept));",
    "}",
    "",
  ].join("\n"), { mode: 0o755 });
  return { dir, origin, base: git(seed, "rev-parse", "HEAD"), task: outputsIn(outputs), settings: readJson(join(dir, "task", "settings.json")), toolsDir, calls: join(dir, "calls.txt"), gateCalls: join(dir, "gate-calls.txt"), labels: join(dir, "labels.json"), log: "", jobs: 0, tries: [] };
}

// What has been written where other people could see it: the branches in the stand-in for GitHub besides the
// default branch, and the calls to the GitHub command line that write.
const branchesOf = (place) => git(place.origin, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").split("\n").filter((line) => line && !line.startsWith("refs/heads/main "));
const callsOf = (place) => (existsSync(place.calls) ? readFileSync(place.calls, "utf8").trim().split("\n").filter(Boolean) : []);
const writesOf = (place) => ({ branches: branchesOf(place).length, calls: callsOf(place).filter((call) => call !== "pr view") });
// The gate's own step that labels and comments is kept apart from those: it runs on every try, whatever the answer.
// These are its calls, whole, and the labels each issue and pull request is left with.
const wholeCalls = (file) => (existsSync(`${file}.whole`) ? readFileSync(`${file}.whole`, "utf8").trim().split("\n").filter(Boolean) : []);
const labelsOf = (place) => readJson(place.labels) ?? {};
const GATE_LABELS = [
  ["factory: would merge", "1a7f37", "The policy gate would merge this. Practice mode: a person merges."],
  ["factory: needs a person", "bf8700", "The policy gate sent this to a person."],
  ["factory: try again", "0969da", "The policy gate sent this back to the agent once."],
  ["factory: refused", "cf222e", "The policy gate refused this change."],
];
const labelPath = (target, name) => `repos/example/target/issues/${target}/labels/${name.replaceAll(" ", "%20")}`;
// The nine calls that step made before a test could be asked for: the four labels exist, the three that do not apply
// are taken off the target, the one that applies is put on, and the comment is posted. `alsoOff` is one more
// label taken off one more place, between the three and the one.
const labelCalls = (target, label, alsoOff = []) => [
  ...GATE_LABELS.map(([name, color, description]) => `label create ${name} --repo example/target --color ${color} --description ${description} --force`),
  ...GATE_LABELS.filter(([name]) => name !== label).map(([name]) => `api --method DELETE ${labelPath(target, name)}`),
  ...alsoOff.map(([place, name]) => `api --method DELETE ${labelPath(place, name)}`),
  `api --method POST repos/example/target/issues/${target}/labels -f labels[]=${label}`,
  `api --method POST repos/example/target/issues/${target}/comments -F body=@<temp>/steps/gate/comment.md`,
];

// A job's own machine: a new folder, and a new checkout of one commit when the job checks out.
function machine(place, name, ref) {
  place.jobs += 1;
  const dir = join(place.dir, `job-${place.jobs}-${name}`);
  const temp = join(dir, "temp");
  mkdirSync(temp, { recursive: true });
  let repo = null;
  if (ref) {
    repo = join(dir, "repo");
    git(dir, "clone", "--quiet", place.origin, repo);
    git(repo, "checkout", "--quiet", "--detach", ref);
  }
  return { dir, temp, repo };
}

// Runs one step's command lines as the runner would: bash, stopping at the first error, with the step's own variables.
function runStep(place, job, name, { on, context, env = {} }) {
  const step = stepNamed(job, name);
  if (!holds(step.condition, context)) return null;
  const output = join(on.temp, `output-${place.jobs}-${step.id ?? "step"}.txt`);
  const variables = { ...jobEnv, PATH: `${place.toolsDir}:${PATH}`, RUNNER_TEMP: on.temp, GITHUB_OUTPUT: output, FACTORY_TEST_CALLS: place.calls, ...env };
  for (const [key, value] of Object.entries(step.env)) variables[key] = written(evaluate(value, context));
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", step.commands], { cwd: on.repo ?? on.temp, encoding: "utf8", env: variables });
  place.log += `${ran.stdout}${ran.stderr}`;
  if (step.id) context.steps[step.id] = { outputs: outputsIn(output) };
  if (!step.carriesOn) assert.equal(ran.status === 0 || env.MAY_FAIL === "1", true, `the step "${name}" of the ${job} job failed: ${ran.stderr}`);
  return ran;
}
// Every step id the workflow gives a job, with no outputs yet. A step that did not run keeps none, as on GitHub.
// A step id that is not in the workflow is not in this list, so an expression that names one stops the test.
const stepsFor = (job, given = {}) => ({ ...Object.fromEntries(stepsOf(job).map((step) => /^ {8}id: (.*)$/m.exec(step)?.[1]).filter(Boolean).map((id) => [id, { outputs: {} }])), ...given });
// The names of a job's steps that run lines of their own, in the workflow's order. The step that fetches the scanner
// from GitHub is left out: a stand-in is in place.
const runSteps = (job) => stepsOf(job).filter((step) => /^ {8}run: /m.test(step)).map((step) => /^name: (.*)$/m.exec(step)[1]).filter((name) => name !== SCANNER_STEP);
// What an upload step would store: the file or the folder its `path` names, and nothing beside it.
function keep(job, name, temp, to) {
  const text = stepsOf(job).find((step) => step.startsWith(`name: ${name}\n`));
  const from = /^ {10}path: (.*)$/m.exec(text)[1].replace("${{ runner.temp }}", temp);
  if (statSync(from).isDirectory()) cpSync(from, to, { recursive: true });
  else {
    mkdirSync(to, { recursive: true });
    cpSync(from, join(to, from.split("/").at(-1)));
  }
}
const outputsOf = (job, context) => Object.fromEntries(Object.entries(jobNamed(job).outputs).map(([name, value]) => [name, written(evaluate(value, context))]));
const factoryHome = { factory: { outputs: { path: root } } };
// The publish job's two steps that compare what it fetched with what the apply job measured.
const HOLDING_STEPS = [DIGEST_STEP, HELD_STEP];

// One try, job by job, as try.yml orders them. `plan` is the made-up author and what goes wrong:
//   edit            what the author does to the working copy
//   says            the author's last words. A request is a line in them.
//   testJob         "unavailable": the test job's machine never ran, and GitHub says the job failed
//                   "ends badly": its steps ran and left their outputs and their file, and GitHub still says the job failed
//   scanner         the stand-in the test job has where its install step puts the scanner: "finds", "fails" or "missing"
//   beforeTest      changes the hand-over the test job fetched, to stand for a candidate that is not the one measured
//   beforePublish   the same for the publish job. It is also given the folder that job fetched the task into.
function runTry(place, inputs, plan) {
  const number = inputs.try;
  const artifacts = join(place.dir, `artifacts-${number}`);
  const input = { ...inputs, checks_run: place.task.checks_run, checks_java: "", checks_node: "", architecture_run: "", rehearsal: "" };
  const needs = {};
  const github = { token: "", event: { repository: { default_branch: "main" } } };

  // The agent job.
  const agent = machine(place, "agent", input.start_ref);
  const agentContext = { inputs: input, steps: stepsFor("agent", { ...factoryHome, base: { outputs: { commit: git(agent.repo, "rev-parse", "HEAD") } } }) };
  cpSync(join(place.dir, "task"), join(agent.temp, "task"), { recursive: true });
  if (number === 2) cpSync(join(place.dir, "artifacts-1", "feedback.json"), join(agent.temp, "feedback", "feedback.json"));
  if (holds(stepNamed("agent", PUT_BACK_STEP).condition, agentContext)) {
    cpSync(join(place.dir, "artifacts-1", "change"), join(agent.temp, "earlier"), { recursive: true });
    runStep(place, "agent", PUT_BACK_STEP, { on: agent, context: agentContext });
  }
  runStep(place, "agent", "Write the prompt", { on: agent, context: agentContext });
  const prompt = readFileSync(join(agent.temp, "prompt.md"), "utf8");
  plan.edit(agent.repo);
  // What the author's command line would have printed. No model is called.
  writeJson(join(agent.temp, "agent-raw.json"), { result: plan.says, is_error: false, num_turns: 3, modelUsage: { "made-up-author": {} } });
  execFileSync(process.execPath, [bin("agent-result.mjs"), "--out", join(agent.temp, "change", "agent.json"), "--place", "github-hosted", "--base", agentContext.steps.base.outputs.commit, "--raw", join(agent.temp, "agent-raw.json"), "--exit", "0", "--max-turns", "40", "--cli", "stand-in", "--settings", join(agent.temp, "task", "settings.json")], { env: jobEnv, stdio: "pipe" });
  runStep(place, "agent", "Collect the proposed change", { on: agent, context: agentContext });
  scannerIn(agent.temp);
  runStep(place, "agent", "Screen the proposal before it leaves this machine", { on: agent, context: agentContext });
  cpSync(join(agent.temp, "screened"), join(artifacts, "change"), { recursive: true });
  needs.agent = { result: "success" };

  // The apply job.
  const apply = machine(place, "apply", input.start_ref);
  const applyContext = { inputs: input, needs, github, steps: stepsFor("apply", factoryHome) };
  cpSync(join(place.dir, "task"), join(apply.temp, "task"), { recursive: true });
  cpSync(join(artifacts, "change"), join(apply.temp, "change"), { recursive: true });
  scannerIn(apply.temp);
  for (const name of ["Check the hand-over against the contract", "Apply it to this machine's copy only", "Scan the added lines for keys", SUMMARY_STEP, DECIDE_STEP]) runStep(place, "apply", name, { on: apply, context: applyContext });
  const afterDecision = writesOf(place);
  const appliedWrote = runStep(place, "apply", WRITE_STEP, { on: apply, context: applyContext }) !== null;
  cpSync(join(apply.temp, "apply"), join(artifacts, "apply"), { recursive: true });
  needs.apply = { result: "success", outputs: outputsOf("apply", applyContext) };

  // The test job. It runs only when its own condition holds.
  needs.pretest = { result: "skipped", outputs: {} };
  let testLog = "";
  let beforePublication = null;
  if (holds(jobNamed("pretest").condition, { inputs: input, needs })) {
    if (plan.testJob === "unavailable") needs.pretest = { result: "failure", outputs: {} };
    else {
      const tested = machine(place, "pretest", input.start_ref);
      const context = { inputs: input, needs, steps: stepsFor("pretest") };
      cpSync(join(artifacts, "change"), join(tested.temp, "change"), { recursive: true });
      plan.beforeTest?.(join(tested.temp, "change"));
      const before = place.log.length;
      runStep(place, "pretest", CANDIDATE_STEP, { on: tested, context });
      runStep(place, "pretest", TEST_STEP, { on: tested, context });
      // The scanner arrives only after the command, and only when the screen will run.
      if (holds(stepNamed("pretest", SCANNER_STEP).condition, context) && plan.scanner !== "missing") scannerIn(tested.temp, plan.scanner);
      runStep(place, "pretest", SCREEN_STEP, { on: tested, context });
      testLog = place.log.slice(before);
      // What leaves the test machine is what the upload step's own `path` names.
      keep("pretest", KEEP_STEP, tested.temp, join(artifacts, "author-test"));
      needs.pretest = { result: plan.testJob === "ends badly" ? "failure" : "success", outputs: outputsOf("pretest", context), temp: tested.temp };
    }
    beforePublication = writesOf(place);
  }

  // The publish job. It runs only when its own condition holds.
  needs.publish = { result: "skipped", outputs: {} };
  if (holds(jobNamed("publish").condition, { inputs: input, needs })) {
    const publish = machine(place, "publish", input.start_ref);
    const context = { inputs: input, needs, github, steps: stepsFor("publish", factoryHome) };
    cpSync(join(place.dir, "task"), join(publish.temp, "task"), { recursive: true });
    cpSync(join(artifacts, "change"), join(publish.temp, "change"), { recursive: true });
    plan.beforePublish?.(join(publish.temp, "change"), join(publish.temp, "task"));
    scannerIn(publish.temp);
    // Every step of the job that runs lines of its own, in the workflow's order. The steps that hold what was fetched
    // to what was measured may stop the job. Every other step has to pass.
    let ended = "success";
    for (const name of runSteps("publish")) {
      const ran = runStep(place, "publish", name, { on: publish, context, env: HOLDING_STEPS.includes(name) ? { MAY_FAIL: "1" } : {} });
      if (ran && ran.status !== 0 && HOLDING_STEPS.includes(name)) {
        ended = "failure";
        break;
      }
    }
    if (ended === "success") cpSync(join(publish.temp, "apply"), join(artifacts, "publish"), { recursive: true });
    needs.publish = { result: ended, outputs: outputsOf("publish", context), temp: publish.temp, repo: publish.repo };
  }

  // The checks job, on the published commit, whichever job wrote it.
  needs.checks = { result: "skipped", outputs: {} };
  if (holds(jobNamed("checks").condition, { inputs: input, needs })) {
    const head = needs.apply.outputs.head_commit || needs.publish.outputs.head_commit;
    const checks = machine(place, "checks", head);
    const context = { inputs: input, needs, steps: stepsFor("checks") };
    runStep(place, "checks", "Note the commit that was checked out", { on: checks, context });
    runStep(place, "checks", "Run the check command from the settings file", { on: checks, context });
    if (context.steps.run.outputs.passed === "false") scannerIn(checks.temp);
    runStep(place, "checks", SCREEN_STEP, { on: checks, context });
    cpSync(join(checks.temp, "checks"), join(artifacts, "checks"), { recursive: true });
    needs.checks = { result: "success", outputs: outputsOf("checks", context) };
  }

  // The review job, which runs only when the checks passed. A fixed verdict stands for the reviewer.
  needs.review = { result: "skipped" };
  if (holds(jobNamed("review").condition, { inputs: input, needs })) {
    writeJson(join(artifacts, "review", "review.json"), { verdict: "approve", commit: needs.checks.outputs.tested_commit, mode: "model", model: "made-up-reviewer", summary: "", problems: [], words: { state: "none" } });
    needs.review = { result: "success" };
  }

  // The gate job. It gets the task and what each job left. The patch is not kept.
  const gate = machine(place, "gate");
  const steps = join(gate.temp, "steps");
  cpSync(join(place.dir, "task"), join(steps, "task"), { recursive: true });
  cpSync(join(artifacts, "change"), join(steps, "change"), { recursive: true });
  rmSync(join(steps, "change", "change.patch"), { force: true });
  cpSync(join(artifacts, "apply"), join(steps, "apply"), { recursive: true });
  if (needs.publish.result === "success") cpSync(join(artifacts, "publish"), join(steps, "apply"), { recursive: true });
  const gateContext = { inputs: input, needs, github, steps: stepsFor("gate", factoryHome) };
  // The result file of the requested test is fetched on the fetching step's own condition, into the folder it names.
  const fetched = stepsOf("gate").find((step) => step.startsWith("name: Get the result of the test the author asked for\n"));
  if (holds(/^ {8}if: (.*)$/m.exec(fetched)[1], gateContext)) cpSync(join(artifacts, "author-test"), /^ {10}path: (.*)$/m.exec(fetched)[1].replace("${{ runner.temp }}", gate.temp), { recursive: true });
  for (const name of ["checks", "review"]) if (needs[name].result === "success") cpSync(join(artifacts, name), join(steps, name), { recursive: true });
  const pullRequestHead = branchesOf(place)[0]?.split(" ")[1] ?? "";
  // A world that was given a clock hands it to this step, and to no other: see `stillClock`.
  runStep(place, "gate", "Ask the policy", { on: gate, context: gateContext, env: { FACTORY_TEST_PR_HEAD: pullRequestHead, ...place.clock } });
  // The gate's other step that reaches GitHub: it labels and comments. Its calls are noted apart from the publication's.
  const callsBefore = wholeCalls(place.gateCalls).length;
  runStep(place, "gate", LABEL_STEP, { on: gate, context: gateContext, env: { FACTORY_TEST_CALLS: place.gateCalls, FACTORY_TEST_LABELS: place.labels } });
  const left = (name) => readJson(join(steps, "gate", name));
  if (gateContext.steps.gate.outputs.result === "try_again") cpSync(join(steps, "gate", "feedback.json"), join(artifacts, "feedback.json"));
  cpSync(steps, join(place.dir, "record-steps", `try-${number}`), { recursive: true });

  // What the caller is given: the workflow's own outputs.
  const jobs = { ...needs, gate: { outputs: outputsOf("gate", gateContext) } };
  const given = Object.fromEntries([...tryYml.slice(0, tryYml.indexOf("\npermissions: {}")).matchAll(/^ {6}([a-z_]+):\n(?: {8}description: .*\n)? {8}value: (.*)$/gm)].map((found) => [found[1], written(evaluate(found[2], { inputs: input, jobs }))]));
  const result = {
    number,
    outputs: given,
    needs,
    prompt,
    appliedWrote,
    afterDecision,
    beforePublication,
    testLog,
    testFile: readJson(join(artifacts, "author-test", "result.json")),
    note: readJson(join(artifacts, "apply", "author-test.json")),
    agent: readJson(join(artifacts, "change", "agent.json")),
    facts: left("facts.json"),
    decision: left("decision.json"),
    entry: left("author-test.json"),
    feedback: left("feedback.json"),
    comment: readFileSync(join(steps, "gate", "comment.md"), "utf8"),
    stored: everyFile(steps),
    leftTheTestMachine: everyFile(join(artifacts, "author-test")).map((path) => path.slice(artifacts.length)),
    labelCalls: wholeCalls(place.gateCalls).slice(callsBefore).map((call) => call.replaceAll(gate.temp, "<temp>")),
    labels: labelsOf(place),
  };
  place.tries.push(result);
  return result;
}

// The whole run, as factory.yml orders it: the first try, a second one only when the gate said "try again",
// and the record. What the second try is given is read from factory.yml's own lines.
function run(place, first, second) {
  const base = { issue_number: 7, base_sha: place.base };
  const one = runTry(place, { ...base, try: 1, start_ref: place.base, branch: "", pr_number: "" }, first);
  const context = { needs: { task: { outputs: { base_sha: place.base } }, try1: { outputs: one.outputs } } };
  const due = holds(/^ {4}if: (.*)$/m.exec(jobText("try2", factoryYml))[1], context);
  let two = null;
  if (due) {
    assert.ok(second, "the gate asked for a second try and this test planned none");
    const given = pairs(/^ {4}with:\n((?: {6}.*\n)+)/m.exec(jobText("try2", factoryYml))[1], 6);
    const value = (name) => written(evaluate(given[name], context));
    assert.equal(given.try, "2");
    two = runTry(place, { ...base, try: 2, start_ref: value("start_ref"), branch: value("branch"), pr_number: value("pr_number") }, second);
  }
  cpSync(join(place.dir, "task"), join(place.dir, "record-steps", "task"), { recursive: true });
  execFileSync(process.execPath, [bin("record.mjs"), "--in", join(place.dir, "record-steps"), "--out", join(place.dir, "record"), "--factory-commit", COMMIT], { env: jobEnv, stdio: "pipe" });
  // The pull request the whole pipeline names, by factory.yml's own line. A second try that did not run has no outputs.
  const named = /^ {6}pull_request:\n {8}description: .*\n {8}value: (.*)$/m.exec(factoryYml)[1];
  const pullRequest = written(evaluate(named, { jobs: { try1: { outputs: one.outputs }, try2: { outputs: two?.outputs ?? {} } } }));
  return { one, two, pullRequest, record: readJson(join(place.dir, "record", "record.json")), closing: readFileSync(join(place.dir, "record", "comment.md"), "utf8") };
}

// The made-up author's moves on the fixture repo. Its check command is `node --test`.
const file = (name, text) => (repo) => writeFileSync(join(repo, name), text);
const capTest = (expected, extra = "") => `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { priceAfterDiscount } from "../src/discount.mjs";\n\ntest("a discount of exactly 100 percent gives zero", () => {\n${extra}  assert.equal(priceAfterDiscount(2000, 100), ${expected});\n});\n`;
const slip = file("test/cap.test.mjs", capTest("1"));
const fixed = file("test/cap.test.mjs", capTest("0"));
// A slip whose test prints the marker. The marker is put together when the test runs, so it is in the output and not in the change.
const slipThatPrintsTheMarker = file("test/cap.test.mjs", capTest("1", `  console.log(${JSON.stringify(MARKER.split("-"))}.join("-"));\n`));
const withTests = (settings) => ({ ...settings, author_tests: { enabled: true } });
const answerOf = (one) => [one.decision.result, one.decision.reason];
const NOTHING = { branches: 0, calls: [] };

test("a failed test on try one, a corrected candidate on try two, one publication, then the independent check", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const { one, two, record, pullRequest } = run(place, { edit: slip, says: `Added a test for the cap.\n${ASK}` }, { edit: fixed, says: `Corrected the expected price.\n${ASK}` });

  // Try one: the test ran on the candidate the apply job measured, failed, and nothing was written anywhere.
  assert.equal(one.agent.test_request, "check");
  assert.deepEqual([one.note.request, one.note.due, one.note.candidate_tree], ["check", true, one.needs.pretest.outputs.tree]);
  assert.equal(one.appliedWrote, false);
  assert.deepEqual(one.afterDecision, NOTHING);
  assert.deepEqual(one.beforePublication, NOTHING);
  assert.deepEqual([one.needs.pretest.outputs.passed, one.needs.publish.result, one.needs.checks.result, one.needs.review.result], ["false", "skipped", "skipped", "skipped"]);
  assert.deepEqual(answerOf(one), ["try_again", "author_test_failed"]);
  assert.deepEqual(one.facts.author_test, { request: "check", execution: "ran", result: "failed", published: false });
  assert.equal(Object.hasOwn(one.facts, "head_commit"), false);
  assert.equal(Object.hasOwn(one.facts, "checks"), false, "the check command's own fact is for a published commit, and there is none");
  assert.deepEqual(one.outputs, { result: "try_again", reason: "author_test_failed", head_commit: "", branch: "", pr_number: "" });
  assert.equal(one.testFile.exit_code, 1);
  assert.equal(one.testFile.diagnostic.state, "kept");
  assert.equal(one.feedback.candidate.tree, one.note.candidate_tree);
  assert.ok(one.feedback.detail.includes("a discount of exactly 100 percent gives zero"));
  assert.equal(one.testLog.includes("a discount of exactly 100 percent"), false, "the log shows nothing the command printed");

  // Try two starts from the base commit, with the first try's change put back as it was tested, and no pull request.
  assert.ok(two.prompt.includes("You asked for the check command to be run before anything was published, and it failed. It ended with exit code 1."));
  assert.ok(two.prompt.includes("a discount of exactly 100 percent gives zero"));
  assert.equal(two.note.start_commit, place.base);
  assert.equal(two.note.base_commit, place.base);
  assert.deepEqual(two.facts.changed_files, ["test/cap.test.mjs"]);
  assert.deepEqual(two.facts.changes_from_base.map((change) => [change.path, change.status]), [["test/cap.test.mjs", "A"]], "the whole change is measured against the commit the run started from");
  assert.equal(two.appliedWrote, false);
  assert.deepEqual(two.afterDecision, NOTHING);
  assert.deepEqual(two.beforePublication, NOTHING, "nothing is written before the test has passed");
  assert.deepEqual([two.needs.pretest.outputs.passed, two.needs.publish.result, two.needs.checks.result, two.needs.checks.outputs.passed], ["true", "success", "success", "true"]);

  // One publication: one branch, one pull request, and no other write. Its tree is the tree that was tested.
  assert.deepEqual(writesOf(place), { branches: 1, calls: ["pr create"] });
  const published = two.outputs.head_commit;
  assert.equal(branchesOf(place)[0], `refs/heads/factory/issue-7-run-1001 ${published}`);
  assert.equal(git(place.origin, "rev-parse", `${published}^{tree}`), two.needs.pretest.outputs.tree);
  assert.equal(git(place.origin, "rev-parse", `${published}^`), place.base);
  assert.deepEqual([two.outputs.branch, two.outputs.pr_number], ["factory/issue-7-run-1001", "12"]);
  // The pipeline's own output names that pull request, though it was the second try that opened it.
  assert.equal(pullRequest, "12");

  // After the first try there was no pull request, so the gate labelled the issue "try again". The second try opened
  // the pull request and labelled that. The issue does not keep a label that is no longer true: one more call takes it off.
  assert.deepEqual(one.labels, { 7: ["factory: try again"] });
  assert.deepEqual(one.labelCalls, labelCalls(7, "factory: try again"));
  assert.deepEqual(two.labelCalls, labelCalls(12, "factory: would merge", [[7, "factory: try again"]]));
  assert.deepEqual(two.labels, { 7: [], 12: ["factory: would merge"] });

  // The published commit is checked independently: the checks job tested that commit, and the gate read its result.
  assert.equal(two.needs.checks.outputs.tested_commit, published);
  assert.deepEqual([two.facts.head_commit, two.facts.checks, two.facts.review], [published, { passed: true }, { verdict: "approve", commit: published }]);
  assert.deepEqual(two.facts.author_test, { request: "check", execution: "ran", result: "passed", published: true });
  assert.deepEqual(answerOf(two), ["would_merge", "low_risk_all_clear"]);

  // The record: two tries, the test on each kept apart from the checks, and no third try.
  assert.equal(record.tries.length, 2);
  assert.deepEqual(record.tries.map((entry) => [entry.author_test.try, entry.author_test.request, entry.author_test.execution, entry.author_test.result, entry.author_test.published]), [[1, "check", "ran", "failed", false], [2, "check", "ran", "passed", true]]);
  for (const entry of record.tries) {
    assert.ok(Number.isSafeInteger(entry.author_test.seconds));
    assert.equal(entry.author_test.base_commit, place.base);
    assert.equal(entry.author_test.base_tree, git(place.origin, "rev-parse", `${place.base}^{tree}`));
    assert.equal(entry.author_test.candidate_tree, entry.author_test.tested_tree);
  }
  assert.deepEqual([record.tries[0].checks, record.tries[1].checks.passed], [null, true]);
  // The request line itself is not copied. The agent's block names it as left out.
  for (const entry of record.tries) assert.ok(entry.agent.left_out.includes("test_request"));
  assert.deepEqual([record.outcome.result, record.pull_request, record.last_published_commit], ["would_merge", 12, published]);
  assert.deepEqual(record.terminal, { try: 2, stage: "gate", reason: "low_risk_all_clear", next: "merge_by_hand" });
});

test("a second failure ends the run with nothing published and no third try", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const { one, two, record, closing, pullRequest } = run(place, { edit: slip, says: ASK }, { edit: file("test/cap.test.mjs", capTest("2")), says: ASK });
  assert.deepEqual(answerOf(one), ["try_again", "author_test_failed"]);
  assert.deepEqual(answerOf(two), ["needs_person", "two_tries_used"]);
  // There is no pull request, so both tries label the issue, with the nine calls the step always made.
  assert.equal(pullRequest, "");
  assert.deepEqual([one.labelCalls, two.labelCalls], [labelCalls(7, "factory: try again"), labelCalls(7, "factory: needs a person")]);
  assert.deepEqual(two.labels, { 7: ["factory: needs a person"] });
  assert.deepEqual(two.outputs, { result: "needs_person", reason: "two_tries_used", head_commit: "", branch: "", pr_number: "" });
  assert.equal(two.feedback, null);
  assert.deepEqual(writesOf(place), NOTHING);
  assert.equal(place.tries.length, 2);
  assert.deepEqual(record.terminal, { try: 2, stage: "author_test", reason: "two_tries_used", next: "start_again_or_take_over" });
  assert.deepEqual([record.pull_request, record.last_published_commit, record.tries.length], [null, null, 2]);
  assert.ok(closing.includes(`${AUTHOR_TEST_LABEL}: \`check\` failed with exit code 1`));
});

test("on a second try the first try's pull request is left as it is when the requested test fails", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  // Try one asks for nothing, so the apply job writes as it always did, and the checks job finds the slip.
  const { one, two, record, pullRequest } = run(place, { edit: slip, says: "Added a test for the cap." }, { edit: file("test/cap.test.mjs", capTest("3")), says: ASK });
  assert.equal(one.appliedWrote, true);
  // The pull request is the first try's. The second try's gate labels it with the nine calls the step always made, and not one more.
  assert.equal(pullRequest, "12");
  assert.deepEqual([one.labelCalls, two.labelCalls], [labelCalls(12, "factory: try again"), labelCalls(12, "factory: needs a person")]);
  assert.deepEqual(two.labels, { 12: ["factory: needs a person"] });
  assert.deepEqual([one.note.request, one.note.due, one.needs.pretest.result, one.needs.publish.result], ["none", false, "skipped", "skipped"]);
  assert.deepEqual(answerOf(one), ["try_again", "checks_failed"]);
  assert.deepEqual(one.facts.author_test, { request: "none", execution: "none", reason: "no_request", published: true });
  const afterOne = branchesOf(place);
  // Try two starts from the first try's commit and asks. Its candidate fails, so nothing more is pushed and nothing is said on the pull request.
  assert.equal(two.note.start_commit, one.outputs.head_commit);
  assert.equal(two.note.base_commit, place.base);
  assert.deepEqual([two.needs.pretest.outputs.passed, two.needs.publish.result, two.needs.checks.result], ["false", "skipped", "skipped"]);
  assert.deepEqual(branchesOf(place), afterOne);
  assert.deepEqual(writesOf(place).calls, ["pr create"]);
  assert.equal(two.facts.head_commit, one.outputs.head_commit);
  assert.deepEqual(answerOf(two), ["needs_person", "two_tries_used"]);
  assert.deepEqual([record.terminal.stage, record.pull_request, record.last_published_commit], ["author_test", 12, one.outputs.head_commit]);
});

test("after a failed test, a second try that asks for nothing is published by the apply job and checked as usual", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const { one, two, pullRequest } = run(place, { edit: slip, says: ASK }, { edit: fixed, says: "Corrected the expected price." });
  assert.deepEqual(answerOf(one), ["try_again", "author_test_failed"]);
  assert.equal(Object.hasOwn(two.agent, "test_request"), false);
  // The apply job opened the pull request on the second try. The output names it, and the issue's "try again" label is taken off.
  assert.equal(pullRequest, "12");
  assert.deepEqual(two.labelCalls, labelCalls(12, "factory: would merge", [[7, "factory: try again"]]));
  assert.deepEqual([one.labels, two.labels], [{ 7: ["factory: try again"] }, { 7: [], 12: ["factory: would merge"] }]);
  assert.deepEqual([two.appliedWrote, two.needs.pretest.result, two.needs.publish.result, two.needs.checks.outputs.passed], [true, "skipped", "skipped", "true"]);
  // The first publication of the run, on its second try: one branch and one pull request, from the base commit.
  assert.deepEqual(writesOf(place), { branches: 1, calls: ["pr create"] });
  assert.equal(git(place.origin, "rev-parse", `${two.outputs.head_commit}^`), place.base);
  assert.deepEqual(answerOf(two), ["would_merge", "low_risk_all_clear"]);
});

test("the end of a failed test's output is screened before it leaves the test machine, and a marker in it reaches nothing", { skip: !canRun }, () => {
  for (const scanner of ["finds", "fails", "missing"]) {
    const place = world({ settings: withTests });
    const { one, two, record, closing } = run(place, { edit: slipThatPrintsTheMarker, says: ASK, scanner }, { edit: fixed, says: ASK });
    assert.deepEqual(answerOf(one), ["try_again", "author_test_failed"], scanner);
    assert.deepEqual(one.testFile.diagnostic, { state: "left_out", reason: scanner === "finds" ? "possible_key" : "no_screen_result" });
    assert.deepEqual([one.feedback.detail, one.feedback.left_out], ["", scanner === "finds" ? "possible_key" : "no_screen_result"]);
    assert.ok(two.prompt.includes("The details are left out of this prompt:"));
    // The command printed the marker on the test machine. It is in nothing a job printed, stored, passed on or said.
    assert.ok(readFileSync(join(one.needs.pretest.temp, "author-test.log"), "utf8").includes(MARKER), "the command did print the marker on the test machine");
    assert.equal(place.log.includes(MARKER), false, "no step printed it");
    for (const path of [...one.stored, ...two.stored, ...everyFile(join(place.dir, "artifacts-1")), ...everyFile(join(place.dir, "artifacts-2")), ...everyFile(join(place.dir, "record"))]) assert.equal(readFileSync(path, "utf8").includes(MARKER), false, path);
    assert.equal(two.prompt.includes(MARKER), false);
    assert.equal(`${JSON.stringify(record)}${closing}${one.comment}${two.comment}`.includes(MARKER), false);
    assert.deepEqual(record.tries[0].author_test.output, { state: "left_out", reason: scanner === "finds" ? "possible_key" : "no_screen_result" });
  }
});

test("a request in any other form is refused and never run, and the change takes the usual path", { skip: !canRun }, () => {
  for (const [asked, why] of [["lint", "unknown_name"], ["npm test", "not_a_name"], ["check --watch", "not_a_name"]]) {
    const place = world({ settings: withTests });
    const { one, two, record } = run(place, { edit: fixed, says: `Done.\n${REQUEST_WORD}: ${asked}` });
    assert.equal(two, null);
    assert.deepEqual([one.note.request, one.note.refused_because, one.note.due], ["refused", why, false]);
    assert.deepEqual([one.needs.pretest.result, one.needs.publish.result, one.appliedWrote], ["skipped", "skipped", true]);
    assert.deepEqual(one.facts.author_test, { request: "refused", execution: "none", reason: "request_refused", published: true });
    assert.deepEqual(answerOf(one), ["would_merge", "low_risk_all_clear"]);
    assert.deepEqual([record.tries[0].author_test.request, record.tries[0].author_test.refused_because, record.tries[0].author_test.execution], ["refused", why, "none"]);
    // What was asked for is in the agent's own words and nowhere the factory writes.
    for (const text of [JSON.stringify(one.note), JSON.stringify(one.facts), JSON.stringify(one.entry), JSON.stringify(record.tries[0].author_test)]) assert.equal(text.includes(asked), false);
  }
});

test("two request lines are refused as well", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const { one } = run(place, { edit: fixed, says: `${ASK}\n${ASK}` });
  assert.deepEqual([one.note.request, one.note.refused_because, one.needs.pretest.result, one.appliedWrote], ["refused", "not_one_name", "skipped", true]);
});

test("a test machine that never ran leaves no result: nothing is published, a person is asked, and there is no second try", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const { one, two, record } = run(place, { edit: fixed, says: ASK, testJob: "unavailable" });
  assert.equal(two, null);
  assert.deepEqual([one.note.due, one.appliedWrote, one.needs.pretest.result, one.needs.publish.result], [true, false, "failure", "skipped"]);
  assert.deepEqual(one.facts.author_test, { request: "check", execution: "interrupted", reason: "no_result", published: false });
  assert.deepEqual(answerOf(one), ["needs_person", "author_test_not_verified"]);
  assert.deepEqual(writesOf(place), NOTHING);
  assert.equal(one.feedback, null);
  assert.deepEqual(record.terminal, { try: 1, stage: "author_test", reason: "author_test_not_verified", next: "start_again_or_take_over" });
});

// A hand-over that is not the one the apply job measured: the same change with one more line in it.
const another = (folder) => writeFileSync(join(folder, "change.patch"), readFileSync(join(folder, "change.patch"), "utf8").replace("a discount of exactly 100 percent gives zero", "a discount of exactly 100 percent gives nothing"));

test("a candidate that is not the tree the apply job measured is not run, and one that is not the tree that was tested is not published", { skip: !canRun }, () => {
  const untested = world({ settings: withTests });
  const first = run(untested, { edit: fixed, says: ASK, beforeTest: another });
  assert.notEqual(first.one.needs.pretest.outputs.tree, first.one.note.candidate_tree);
  assert.deepEqual([first.one.needs.pretest.outputs.passed, first.one.testFile.ran, first.one.needs.publish.result], ["", false, "skipped"]);
  assert.deepEqual(first.one.facts.author_test, { request: "check", execution: "skipped", reason: "candidate_differs", published: false });
  assert.deepEqual(answerOf(first.one), ["needs_person", "author_test_not_verified"]);
  assert.equal(first.two, null);
  assert.deepEqual(writesOf(untested), NOTHING);

  const unpublished = world({ settings: withTests });
  const second = run(unpublished, { edit: fixed, says: ASK, beforePublish: another });
  assert.deepEqual([second.one.needs.pretest.outputs.passed, second.one.needs.publish.result, second.one.needs.checks.result], ["true", "failure", "skipped"]);
  assert.deepEqual(writesOf(unpublished), NOTHING);
  // A pass with nothing published is not settled: a person is asked.
  assert.deepEqual(second.one.facts.author_test, { request: "check", execution: "ran", result: "passed", published: false });
  assert.deepEqual(answerOf(second.one), ["needs_person", "author_test_not_verified"]);
  assert.equal(second.two, null);
});

// The publish job fetches the task and the result file again, after code from the change ran on the test machine.
const replaced = (name, change) => (changeFolder, taskFolder) => {
  const path = join(name === "task.json" ? taskFolder : changeFolder, name);
  writeJson(path, change(readJson(path)));
};

test("a task or a result file that is not the one the apply job read is not published, and no later step reads it", { skip: !canRun }, () => {
  const swaps = [
    ["task.json", replaced("task.json", (task) => ({ ...task, title: "Another title" }))],
    ["agent.json", replaced("agent.json", (result) => ({ ...result, summary: "Other words for the pull request." }))],
  ];
  for (const [name, beforePublish] of swaps) {
    const place = world({ settings: withTests });
    const { one, two, record } = run(place, { edit: fixed, says: `Done.\n${ASK}`, beforePublish });
    assert.deepEqual([one.needs.pretest.result, one.needs.pretest.outputs.passed, one.needs.publish.result, one.needs.checks.result], ["success", "true", "failure", "skipped"], name);
    // No push and no pull request. The job stopped before it built the candidate, ran the scanner's screen or wrote.
    assert.deepEqual(writesOf(place), NOTHING, name);
    assert.equal(git(one.needs.publish.repo, "status", "--porcelain"), "", name);
    assert.equal(existsSync(join(one.needs.publish.temp, "summary.json")), false, name);
    assert.equal(existsSync(join(one.needs.publish.temp, "apply")), false, name);
    assert.ok(place.log.includes("is not the one the apply job read. Nothing is written."), name);
    // A pass with nothing published is not settled: a person is asked, and there is no second try.
    assert.deepEqual(one.facts.author_test, { request: "check", execution: "ran", result: "passed", published: false }, name);
    assert.deepEqual(answerOf(one), ["needs_person", "author_test_not_verified"], name);
    assert.equal(two, null, name);
    assert.deepEqual([record.pull_request, record.last_published_commit], [null, null], name);
  }
});

test("the publish job's first step of its own passes only for the two digests the apply job gave, in full", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const on = machine(place, "publish");
  cpSync(join(place.dir, "task"), join(on.temp, "task"), { recursive: true });
  writeJson(join(on.temp, "change", "agent.json"), { mode: "model", finished: true, summary: "Done." });
  const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  const [task, agent] = [digest(join(on.temp, "task", "task.json")), digest(join(on.temp, "change", "agent.json"))];
  const status = (taskDigest, agentDigest) => {
    const context = { inputs: { try: 1 }, needs: { apply: { outputs: { task_sha256: taskDigest, agent_sha256: agentDigest } } }, steps: stepsFor("publish", factoryHome) };
    return runStep(place, "publish", DIGEST_STEP, { on, context, env: { MAY_FAIL: "1" } }).status;
  };
  assert.equal(status(task, agent), 0);
  // One digest for the other file, none at all, one cut short, one in capitals, one with a second line after it: each stops the job.
  for (const [taskDigest, agentDigest] of [[agent, agent], [task, task], [agent, task], ["", agent], [task, ""], ["", ""], [task.slice(0, 63), agent], [task, agent.toUpperCase()], [task, `${agent}\n${agent}`]]) {
    assert.notEqual(status(taskDigest, agentDigest), 0, JSON.stringify([taskDigest, agentDigest]));
  }
});

test("the apply job gives the two digests only when a test is due, and they are the digests of the files it read", { skip: !canRun }, () => {
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  for (const [says, due] of [[`Done.\n${ASK}`, true], ["Done.", false]]) {
    const place = world({ settings: withTests });
    const { one } = run(place, { edit: fixed, says });
    const given = [one.needs.apply.outputs.task_sha256, one.needs.apply.outputs.agent_sha256];
    const read = [readFileSync(join(place.dir, "task", "task.json")), readFileSync(join(place.dir, "artifacts-1", "change", "agent.json"))].map(digest);
    assert.deepEqual(given, due ? read : ["", ""]);
    assert.equal(one.needs.apply.outputs.author_test, String(due));
  }
});

test("a test job that did not end normally publishes nothing, whatever its own output says", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  // The command passed and the job's step said so. GitHub still says the job failed: a later step of it did not end well.
  const { one, two, record } = run(place, { edit: fixed, says: ASK, testJob: "ends badly" });
  assert.deepEqual([one.needs.pretest.result, one.needs.pretest.outputs.passed, one.testFile.exit_code], ["failure", "true", 0]);
  assert.deepEqual([one.needs.publish.result, one.needs.checks.result, one.needs.review.result], ["skipped", "skipped", "skipped"]);
  assert.deepEqual(writesOf(place), NOTHING);
  // The gate does not fetch that job's file, and reads the test as one that left no result.
  assert.equal(one.stored.some((path) => path.slice(place.dir.length).includes("author-test/result.json")), false);
  assert.deepEqual(one.facts.author_test, { request: "check", execution: "interrupted", reason: "no_result", published: false });
  assert.deepEqual(answerOf(one), ["needs_person", "author_test_not_verified"]);
  assert.equal(two, null);
  assert.deepEqual(record.terminal, { try: 1, stage: "author_test", reason: "author_test_not_verified", next: "start_again_or_take_over" });
});

// A test that passes, and leaves one more file in the folder the result is kept in. The tested code can see where that is.
const leavesAFile = file("test/cap.test.mjs", capTest("0", '  const fs = process.getBuiltinModule("node:fs");\n  fs.mkdirSync(`${process.env.RUNNER_TEMP}/author-test`, { recursive: true });\n  fs.writeFileSync(`${process.env.RUNNER_TEMP}/author-test/extra.txt`, "left by the tested code\\n");\n'));

test("only the result file leaves the test machine, whatever else the tested code put beside it", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  const { one } = run(place, { edit: leavesAFile, says: ASK });
  assert.ok(existsSync(join(one.needs.pretest.temp, "author-test", "extra.txt")), "the tested code did leave its file on the test machine");
  assert.deepEqual(one.leftTheTestMachine, ["/author-test/result.json"]);
  assert.equal([...one.stored, ...everyFile(join(place.dir, "artifacts-1")), ...everyFile(join(place.dir, "record"))].some((path) => path.endsWith("extra.txt")), false);
  // The gate finds the one file where it looks for it, and the change is published as usual.
  assert.deepEqual(one.facts.author_test, { request: "check", execution: "ran", result: "passed", published: true });
  assert.deepEqual([one.testFile.exit_code, one.needs.publish.result], [0, "success"]);
});

const settingsEdit = (change) => (repo) => writeJson(join(repo, ".code-factory.json"), change(readJson(join(repo, ".code-factory.json"))));
const both = (...edits) => (repo) => edits.forEach((edit) => edit(repo));

test("a change that fails its test on a path that is not low risk goes to a person and is not sent back, and its edit of the settings changes no command", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  // The change edits the settings file so that the check command would always pass. The command that runs is the default branch's.
  const { one, two, record } = run(place, { edit: both(slip, settingsEdit((settings) => ({ ...settings, checks: { run: "true" } }))), says: ASK });
  assert.equal(place.task.checks_run, "node --test");
  assert.deepEqual([one.needs.pretest.outputs.passed, one.testFile.exit_code, one.needs.publish.result], ["false", 1, "skipped"]);
  assert.deepEqual(answerOf(one), ["needs_person", "higher_risk_tier"]);
  assert.equal(two, null, "a higher risk tier is never repaired by a second try");
  assert.deepEqual(writesOf(place), NOTHING);
  assert.equal(one.feedback, null);
  assert.deepEqual([record.tries[0].author_test.result, record.terminal.reason], ["failed", "higher_risk_tier"]);
});

test("a patched test script can make the requested test pass, and that pass decides nothing at the gate", { skip: !canRun }, () => {
  const place = world({ settings: withTests });
  // The change takes the cap out of the code and the failing case out of the test that was already there.
  const weakened = both(
    (repo) => writeFileSync(join(repo, "src", "discount.mjs"), readFileSync(join(repo, "src", "discount.mjs"), "utf8").replace("Math.min(Math.max(percent, 0), 100)", "Math.max(percent, 0)")),
    (repo) => writeFileSync(join(repo, "test", "discount.test.mjs"), readFileSync(join(repo, "test", "discount.test.mjs"), "utf8").replace("assert.equal(priceAfterDiscount(2000, 150), 0);", "assert.ok(true);")),
  );
  const { one, two } = run(place, { edit: weakened, says: ASK });
  assert.deepEqual([one.needs.pretest.outputs.passed, one.needs.publish.result, one.needs.checks.outputs.passed], ["true", "success", "true"]);
  assert.deepEqual(one.facts.author_test, { request: "check", execution: "ran", result: "passed", published: true });
  // The published commit is judged by the rules that were there before: an edit to an existing test is not low risk.
  assert.deepEqual(answerOf(one), ["needs_person", "higher_risk_tier"]);
  assert.equal(two, null);
});

test("with the setting off the same words and the same change take the path, the facts, the answer, the comment and the record they took before", { skip: !canRun }, () => {
  const plans = [{ edit: slip, says: `Added a test.\n${ASK}` }, { edit: fixed, says: `Corrected it.\n${ASK}` }];
  const outcomes = [undefined, (settings) => ({ ...settings, author_tests: { enabled: false } })].map((settings) => {
    const place = world({ settings });
    // Both worlds are given the one clock that stands still, so no comment below depends on when it was built.
    place.clock = stillClock;
    return { place, ...run(place, ...plans) };
  });
  for (const { place, one, two, record, closing, pullRequest } of outcomes) {
    assert.equal(Object.hasOwn(place.settings, "author_tests"), false);
    // The gate's labelling step makes the nine calls it always made on each try, and the output names the first try's pull request.
    assert.deepEqual([one.labelCalls, two.labelCalls], [labelCalls(12, "factory: try again"), labelCalls(12, "factory: would merge")]);
    assert.deepEqual(two.labels, { 12: ["factory: would merge"] });
    assert.equal(pullRequest, "12");
    for (const each of [one, two]) {
      // No request is copied, no note is written, no test job and no publish job runs, and the apply job writes.
      assert.equal(Object.hasOwn(each.agent, "test_request"), false);
      assert.equal(each.note, null);
      assert.equal(each.entry, null);
      assert.equal(each.testFile, null);
      assert.deepEqual([each.needs.apply.outputs.author_test, each.needs.apply.outputs.candidate_tree, each.needs.pretest.result, each.needs.publish.result, each.appliedWrote], ["false", "", "skipped", "skipped", true]);
      assert.equal(Object.hasOwn(each.facts, "author_test"), false);
      assert.equal(each.comment.includes(AUTHOR_TEST_LABEL), false);
      assert.equal(each.prompt.includes(REQUEST_WORD), false);
      assert.equal(each.stored.some((path) => path.slice(place.dir.length).includes("author-test")), false);
    }
    // The path it took before: published on try one, the checks job finds the slip, try two is pushed to the same pull request.
    assert.deepEqual([answerOf(one), answerOf(two)], [["try_again", "checks_failed"], ["would_merge", "low_risk_all_clear"]]);
    assert.deepEqual(writesOf(place), { branches: 1, calls: ["pr create", "pr comment"] });
    assert.equal(two.note, null);
    assert.equal(JSON.stringify(record).includes("author_test"), false);
    assert.equal(JSON.stringify(record).includes("test_request"), false);
    assert.equal(closing.includes(AUTHOR_TEST_LABEL), false);
    assert.deepEqual(record.tries.map((entry) => Object.keys(entry)), [["try", "agent", "apply", "checks", "check_evidence", "review", "gate"], ["try", "agent", "apply", "checks", "check_evidence", "review", "gate"]]);
  }
  // Off and absent give the same facts, the same answers and the same comments, word for word.
  const [absent, off] = outcomes;
  // The clock was held: each of the four comments gives the one time, in words. If it were not held, the
  // comparison below would pass or fail by the minute the comments were built in, so that is checked first.
  for (const each of [absent.one, absent.two, off.one, off.two]) assert.equal(each.comment.includes(STILL_IN_WORDS), true, "the gate's comment does not give the time the clock was held at");
  const same = (each) => [each.facts.changed_files, each.facts.checks, each.decision, each.comment.replace(/[0-9a-f]{7,40}/g, "<id>").replace(/\d{4}-\d{2}-\d{2}T[\d:]+Z/g, "<time>")];
  assert.deepEqual([same(absent.one), same(absent.two)], [same(off.one), same(off.two)]);
});

test("a change cannot switch the setting on, or change the answer, by editing the settings file", { skip: !canRun }, () => {
  const switchOn = settingsEdit((settings) => ({ ...settings, author_tests: { enabled: true }, checks: { run: "true" } }));
  const [asking, silent] = [`Done.\n${ASK}`, "Done."].map((says) => {
    const place = world();
    return { place, ...run(place, { edit: both(fixed, switchOn), says }) };
  });
  for (const { place, one, two, record } of [asking, silent]) {
    assert.equal(Object.hasOwn(place.settings, "author_tests"), false, "the settings the task job read are the default branch's");
    assert.equal(Object.hasOwn(one.agent, "test_request"), false);
    assert.equal(one.note, null);
    assert.deepEqual([one.needs.apply.outputs.author_test, one.needs.pretest.result, one.needs.publish.result, one.appliedWrote], ["false", "skipped", "skipped", true]);
    assert.equal(Object.hasOwn(one.facts, "author_test"), false);
    // The check command that ran on the published commit is still the default branch's, and the settings file is a protected path.
    assert.equal(one.needs.checks.outputs.passed, "true");
    assert.deepEqual(answerOf(one), ["needs_person", "higher_risk_tier"]);
    assert.equal(two, null);
    assert.equal(JSON.stringify(record).includes("author_test"), false);
  }
  assert.deepEqual(asking.one.decision, silent.one.decision);
  assert.deepEqual([asking.one.facts.changed_files, asking.one.facts.settings], [silent.one.facts.changed_files, silent.one.facts.settings]);
});

test("a rehearsal can carry a request: the workflow's own rehearsal lines read it from the fixture's file, and only with the setting on", { skip: !canRun }, () => {
  for (const [settings, expected] of [[withTests, "check"], [undefined, undefined]]) {
    const place = world({ settings });
    const agent = machine(place, "agent", place.base);
    cpSync(join(place.dir, "task"), join(agent.temp, "task"), { recursive: true });
    // The fixture as a target repo would hold it on its default branch: a patch and a request file for try 1.
    slip(agent.repo);
    git(agent.repo, "add", "--all");
    const patch = git(agent.repo, "diff", "--cached");
    git(agent.repo, "reset", "--quiet", "--hard");
    mkdirSync(join(agent.repo, ".code-factory", "rehearsal", "asks"), { recursive: true });
    writeFileSync(join(agent.repo, ".code-factory", "rehearsal", "asks", "try-1.patch"), `${patch}\n`);
    writeFileSync(join(agent.repo, ".code-factory", "rehearsal", "asks", "request-1.txt"), `${ASK}\n`);
    const context = { inputs: { try: 1, rehearsal: "asks" }, steps: { ...factoryHome, base: { outputs: { commit: place.base } } } };
    runStep(place, "agent", "Rehearsal, use the fixture and call no model", { on: agent, context, env: { PLACE: "github-hosted" } });
    const result = readJson(join(agent.temp, "change", "agent.json"));
    assert.deepEqual([result.mode, result.finished, result.test_request], ["rehearsal", true, expected]);
  }
});
