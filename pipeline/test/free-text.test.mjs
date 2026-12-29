// Tests for the rule in docs/free-text.md: where the task's text, the agent's summary, the reviewer's
// words and the check command's output may go, and what the run record keeps.
// Run with: node --test pipeline/test/free-text.test.mjs   (needs bash, jq and GNU tail, sed, tr and env; opa for the gate)
//
// The marker is an inert made-up string. It is not a credential and does not look like one. A stand-in
// for the secret scanner finds it and nothing else. Each test puts the marker in a piece of free text and
// looks for it in every place that text must not reach: a job's log, a stored file, a comment, the next
// try's prompt and the run record.
// The checks job's steps are read out of the workflow file and run as they are written there.
// Nothing here calls a model, the network or GitHub. Everything is made up.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { allow, KINDS } from "../lib/allowlist.mjs";
import { feedbackFor, readDecision } from "../lib/decision.mjs";
import { DIAGNOSTIC_MAX, LEFT_OUT, plainText, readDiagnostic, readReviewWords, readSummary, RECORD_IN_COMMENT_MAX, reviewWithWords, screenedBlock, SUMMARY_MAX } from "../lib/free-text.mjs";
import { stamp } from "../lib/handover.mjs";
import { project, scorecard, scorecardMarkdown } from "../lib/metrics.mjs";
import { agentPrompt } from "../lib/prompt.mjs";
import { buildRecord, RECORD_VERSION } from "../lib/record.mjs";
import { closingComment, gateComment, prBody } from "../lib/render.mjs";
import { isOwnNote, NO_VERDICT, refusalNote } from "../lib/review.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(root, "pipeline", "bin", name);
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;
const PATH = `${dirname(process.execPath)}:${process.env.PATH}`;

const MARKER = "MADE-UP-MARKER-not-a-key";
const commit = "a".repeat(40);
const task = { number: 7, title: `Forecast shows the wrong day ${MARKER}`, body: `Monday shows Tuesday's values. ${MARKER}`, url: "https://github.com/example/service/issues/7", author: `someone-${MARKER}` };
const run = { id: 1, attempt: 1, url: "https://github.com/example/service/actions/runs/1" };
// What an ordinary compile failure and an ordinary test failure print. Made up.
const COMPILE_FAILURE = "[ERROR] /work/src/main/java/Forecast.java:[14,25] cannot find symbol\n  symbol:   variable tomorow\n  location: class Forecast\n[ERROR] BUILD FAILURE";
const TEST_FAILURE = "not ok 3 - a forecast for Monday shows Monday\n  expected: 'Monday'\n  actual: 'Tuesday'\n# fail 1";

const work = mkdtempSync(join(tmpdir(), "factory-free-text-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
let folders = 0;
const folder = () => {
  const made = join(work, `f${(folders += 1)}`);
  mkdirSync(made, { recursive: true });
  return made;
};
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

// Stand-ins for the secret scanner. Each takes the real scanner's options and reads what it is given.
// "finds" leaves a report in the real scanner's form, with one finding when the marker is in the text.
// The others are the ways a scanner can give no result.
const SCANNERS = {
  finds: `const found = text.includes(${JSON.stringify(MARKER)}); fs.writeFileSync(report, JSON.stringify(found ? [{ RuleID: "stand-in-rule" }] : []));`,
  fails: "process.exit(1);",
  fails_with_a_report: "fs.writeFileSync(report, '[]'); process.exit(1);",
  leaves_no_report: "",
  leaves_another_form: "fs.writeFileSync(report, JSON.stringify({ findings: [] }));",
  leaves_broken_json: "fs.writeFileSync(report, '[');",
};
function scannerIn(dir, kind = "finds") {
  const path = join(dir, "gitleaks");
  if (kind === "missing") return path;
  const script = [`#!${process.execPath}`, 'const fs = require("node:fs");', "const args = process.argv.slice(2);", 'const report = args[args.indexOf("--report-path") + 1];', 'const text = fs.readFileSync(0, "utf8");', SCANNERS[kind], ""].join("\n");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, script, { mode: 0o755 });
  return path;
}
const NO_RESULT = ["fails", "fails_with_a_report", "leaves_no_report", "leaves_another_form", "leaves_broken_json", "missing"];

// --- the workflow's own steps ---

const workflow = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
const JOBS = ["agent", "apply", "checks", "review", "gate"];
function stepsOf(job) {
  const from = workflow.indexOf(`\n  ${job}:\n`);
  const next = JOBS[JOBS.indexOf(job) + 1];
  const text = workflow.slice(from, next ? workflow.indexOf(`\n  ${next}:\n`) : workflow.length);
  return text.split(/^ {6}- /m).slice(1);
}
const namesOf = (job) => stepsOf(job).map((text) => /^name: (.*)$/m.exec(text)[1]);
function stepNamed(job, name) {
  const text = stepsOf(job).find((step) => step.startsWith(`name: ${name}\n`));
  assert.ok(text, `the ${job} job has no step named "${name}"`);
  return {
    text,
    condition: /^ {8}if: (.*)$/m.exec(text)?.[1] ?? null,
    carriesOn: /^ {8}continue-on-error: true$/m.test(text),
    commands: (text.split(/^ {8}run: \|\n/m)[1] ?? "").replace(/^ {10}/gm, ""),
  };
}
const RUN_STEP = "Run the check command from the settings file";
const SCREEN_STEP = "Screen the end of the output before it leaves this machine";
// The same screen for a repo's own architecture check command, which the same job runs first (pipeline/test/architecture-check.test.mjs).
const ARCHITECTURE_SCREEN_STEP = "Screen the end of the architecture output before it leaves this machine";

// Runs one step's lines the way the runner does when a workflow names no shell: bash -e.
function runLines(step, temp, env = {}) {
  const output = join(temp, "github-output.txt");
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", step.commands], { cwd: temp, encoding: "utf8", env: { PATH, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, ...env } });
  return { status: ran.status, log: `${ran.stdout}${ran.stderr}`, output: existsSync(output) ? readFileSync(output, "utf8") : "" };
}

// The checks job on a command that prints `printed` and ends with `exitCode`: the workflow's run step, then,
// when the command failed, its screen step. `scanner` is the stand-in the job would have installed.
function checksJob({ printed, exitCode = 1, scanner = "finds", screen = true }) {
  const temp = folder();
  writeFileSync(join(temp, "printed.txt"), printed);
  scannerIn(temp, scanner);
  const ran = runLines(stepNamed("checks", RUN_STEP), temp, { CHECKS_RUN: `cat "${join(temp, "printed.txt")}"; exit ${exitCode}` });
  assert.equal(ran.status, 0, ran.log);
  const afterRun = readJson(join(temp, "checks", "checks.json"));
  const failed = /^passed=false$/m.test(ran.output);
  const screened = failed && screen ? runLines(stepNamed("checks", SCREEN_STEP), temp) : null;
  // What the job uploads is the one folder. Everything else stays on its machine.
  const stored = readdirSync(join(temp, "checks")).map((name) => readFileSync(join(temp, "checks", name), "utf8")).join("\n");
  return { temp, afterRun, checks: readJson(join(temp, "checks", "checks.json")), stored, log: `${ran.log}${screened?.log ?? ""}`, screened };
}

// The gate's entry point on what the steps left, with the real policy.
const finished = { job: "success", hand_over_accepted: true, finished: true, complete: true };
function gate({ tryNumber = 1, checks, review = null, agent = null }) {
  const dir = folder();
  const input = join(dir, "in");
  writeJson(join(input, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  writeJson(join(input, "apply", "changed-files.json"), { files: ["src/Forecast.java"] });
  writeJson(join(input, "apply", "scan.json"), { key_found: false });
  writeJson(join(input, "apply", "completion.json"), finished);
  if (agent) writeJson(join(input, "change", "agent.json"), agent);
  if (checks) writeJson(join(input, "checks", "checks.json"), checks);
  if (review) writeJson(join(input, "review", "review.json"), review);
  const out = join(dir, "out");
  const log = execFileSync(process.execPath, [bin("gate.mjs"), "--try", String(tryNumber), "--in", input, "--policy", join(root, "policy"), "--head", commit, "--agent-job", "success", "--out", out], { encoding: "utf8", env: { PATH, OPA: opa, GITHUB_OUTPUT: "" } });
  const read = (name) => (existsSync(join(out, name)) ? readJson(join(out, name)) : null);
  return { dir, input, out, log, decision: read("decision.json"), feedback: read("feedback.json"), comment: readFileSync(join(out, "comment.md"), "utf8") };
}

// The second try's prompt, from the entry point the agent job calls.
function promptFrom(feedbackFile) {
  const dir = folder();
  writeJson(join(dir, "task.json"), { number: 7, title: "Forecast shows the wrong day", body: "Monday shows Tuesday's values.", url: task.url, author: "owner" });
  return execFileSync(process.execPath, [bin("prompt.mjs"), "--task", join(dir, "task.json"), "--try", "2", "--feedback", feedbackFile], { encoding: "utf8", env: { PATH } });
}

// One entry point, with what it printed.
function entry(name, args, env = {}) {
  const ran = spawnSync(process.execPath, [bin(name), ...args], { encoding: "utf8", env: { PATH, GITHUB_OUTPUT: "", ...env } });
  return { status: ran.status, log: `${ran.stdout}${ran.stderr}`, stdout: ran.stdout };
}

// --- the allowlist ---

test("the allowlist has a rule for six kinds of thing, and copies nothing it has no rule for", () => {
  assert.deepEqual(KINDS, ["task", "agent", "checks", "architecture", "author_test", "review"]);
  assert.throws(() => allow("notes", { text: "anything" }), /no rule for "notes"/);
  for (const kind of KINDS) for (const nothing of [null, undefined, "text", 7, [1]]) assert.equal(allow(kind, nothing), null);
});

test("of the task, the record keeps the issue's number and a link to it", () => {
  assert.deepEqual(allow("task", task), { issue: 7, url: task.url, left_out: ["author", "body", "title"] });
  // Only a link to that one issue is kept. Any other address is left out, and the block says so.
  for (const odd of [`https://github.com/example/service/issues/7?${MARKER}`, `https://github.com/example/${MARKER}/issues/8`, "http://github.com/example/service/issues/7", `javascript:${MARKER}`, 7]) {
    assert.deepEqual(allow("task", { ...task, url: odd }), { issue: 7, url: null, left_out: ["author", "body", "title", "url"] }, String(odd));
  }
  assert.deepEqual(allow("task", { number: "7", title: "T" }), { issue: null, url: null, left_out: ["title"] });
});

test("of the agent's result, the record keeps numbers, fixed words and ids, and names what it left out", () => {
  const limits = { max_turns: 40, cap_usd: 2, cli_version: "2.1.352" };
  const result = stamp({ mode: "model", finished: true, exit_code: 0, models: ["model-a"], turns: 6, spent_usd: 0.5, stopped_because: "completed", tool_calls_denied: 0, limits, summary: `Done. ${MARKER}`, note: MARKER }, { place: "github-hosted", baseCommit: commit });
  const kept = allow("agent", result);
  assert.deepEqual(kept, { hand_over_version: 1, place: "github-hosted", base_commit: commit, mode: "model", finished: true, exit_code: 0, models: ["model-a"], turns: 6, spent_usd: 0.5, stopped_because: "completed", tool_calls_denied: 0, limits, left_out: ["note", "summary"] });
  // A word in any other form is written as "other" or as not known. It is never copied.
  const odd = allow("agent", { hand_over_version: MARKER, place: MARKER, base_commit: MARKER, mode: MARKER, finished: MARKER, exit_code: MARKER, models: ["model-a", `a model ${MARKER}`], turns: MARKER, spent_usd: MARKER, stopped_because: `it stopped ${MARKER}`, tool_calls_denied: MARKER, limits: { max_turns: MARKER, cap_usd: MARKER, cli_version: `v ${MARKER}`, [MARKER]: MARKER }, [MARKER]: MARKER, more: { text: MARKER } });
  assert.deepEqual(odd, { hand_over_version: null, place: "other", base_commit: null, mode: "other", finished: null, exit_code: null, models: ["model-a", "other"], turns: null, spent_usd: null, stopped_because: "other", tool_calls_denied: null, limits: { max_turns: null, cap_usd: null, cli_version: "other" }, left_out: ["other"] });
  // A field that was not given is not made up, and an empty stop reason stays empty.
  assert.deepEqual(allow("agent", { mode: "rehearsal", finished: true, stopped_because: "", summary: "" }), { mode: "rehearsal", finished: true, stopped_because: "", left_out: [] });
  // What a short result file says about the early screen and the transfer is kept in its fixed form.
  assert.deepEqual(allow("agent", { early_screen: { result: "key_found", [MARKER]: MARKER } }).early_screen, { result: "key_found" });
  assert.deepEqual(allow("agent", { early_screen: { result: MARKER, reason: MARKER } }).early_screen, { result: "unknown", reason: null });
  assert.deepEqual(allow("agent", { transfer: { result: MARKER, bytes: 600000, limit: 500000, note: MARKER } }).transfer, { result: "refused", bytes: 600000, limit: 500000 });
  // What a shape does not do. It limits the form of a word, not what the word is: one made-up word of letters and
  // dashes has the form of a model id and of a version, so it is kept as one. The shapes are the metrics reader's.
  assert.deepEqual(allow("agent", { models: [MARKER], limits: { cli_version: MARKER } }), { models: [MARKER], limits: { cli_version: MARKER }, left_out: [] });
});

test("of the check command, the record keeps the result, the exit code and what became of the output", () => {
  const times = { started_at: "2026-12-28T10:00:00Z", finished_at: "2026-12-28T10:01:00Z" };
  assert.deepEqual(allow("checks", { passed: true, exit_code: 0, ...times }), { passed: true, exit_code: 0, output: { state: "none" }, left_out: [] });
  assert.deepEqual(allow("checks", { passed: false, exit_code: 1, ...times, diagnostic: { state: "kept", text: COMPILE_FAILURE, cut_bytes: 12 } }), { passed: false, exit_code: 1, output: { state: "passed_on", characters: COMPILE_FAILURE.length, cut_bytes: 12 }, left_out: [] });
  assert.deepEqual(allow("checks", { passed: false, exit_code: 1, diagnostic: { state: "left_out", reason: "possible_key" } }).output, { state: "left_out", reason: "possible_key" });
  // The form the checks job wrote before this rule: the end of the log, with nothing to say it was screened.
  assert.deepEqual(allow("checks", { passed: false, exit_code: 1, log_tail: `it failed ${MARKER}` }), { passed: false, exit_code: 1, output: { state: "left_out", reason: "not_screened" }, left_out: ["log_tail"] });
  assert.deepEqual(allow("checks", { passed: "yes", exit_code: MARKER, [MARKER]: MARKER }), { passed: null, exit_code: null, output: { state: "left_out", reason: "not_screened" }, left_out: ["other"] });
});

test("of the review, the record keeps the verdict, the commit, who gave it and the counts", () => {
  const review = { verdict: "changes_requested", commit, mode: "model", model: "model-r", tokens: { input: 1200, output: 300 }, summary: `No test. ${MARKER}`, problems: [{ file: "src/a", note: MARKER }], words: { state: "kept" } };
  const text = `No test. ${MARKER}\n\n- src/a: ${MARKER}`;
  assert.deepEqual(allow("review", review), { verdict: "changes_requested", commit, mode: "model", model: "model-r", tokens: { input: 1200, output: 300 }, note: null, words: { state: "passed_on", characters: text.length }, left_out: ["problems", "summary"] });
  // A note is kept only when it is one of the review step's own.
  assert.equal(allow("review", { verdict: null, note: NO_VERDICT.refused }).note, NO_VERDICT.refused);
  assert.deepEqual(allow("review", { verdict: MARKER, commit: MARKER, mode: MARKER, model: `a model ${MARKER}`, tokens: MARKER, note: `the reviewer said ${MARKER}`, [MARKER]: MARKER }), { verdict: null, commit: null, mode: null, model: "other", tokens: null, note: null, words: { state: "none" }, left_out: ["note", "other"] });
});

test("the review step's own notes are known by their words, and no other text passes as one", () => {
  const written = readFileSync(bin("review.mjs"), "utf8");
  const fixed = [...written.matchAll(/noVerdict\("([^"]+)"\)/g)].map((match) => match[1]);
  assert.equal(fixed.length, 5, "bin/review.mjs writes five fixed notes of its own");
  for (const note of [...fixed, ...Object.values(NO_VERDICT)]) assert.equal(isOwnNote(note), true, note);
  // The two notes that end in a short code: the one the library writes, and the one the entry point writes.
  assert.match(written, /noVerdict\(`the review request failed \(\$\{error\.name\}\)`\)/);
  for (const note of [refusalNote(429, { error: { code: "insufficient_quota" } }), refusalNote(500, null), "the review request failed (TimeoutError)", "the review request failed (TypeError)"]) assert.equal(isOwnNote(note), true, note);
  for (const other of [MARKER, `the reviewer said ${MARKER}`, `the reviewer's API answered 429 (${MARKER})`, `the review request failed (${MARKER})`, `${NO_VERDICT.refused} ${MARKER}`, "", null, 7]) assert.equal(isOwnNote(other), false, String(other));
});

// --- the record, the closing comment and the scorecard ---

// One run of two tries, with the marker in every piece of free text a step can leave behind.
const facts = (tries) => ({ tries, agent: { job: "success", hand_over_accepted: true, finished: true }, head_commit: commit, changed_files: ["src/Forecast.java"], scan: { key_found: false }, checks: { passed: tries === 2 }, settings: { tiers: { low: ["src/**"] } } });
const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.7.0", protections: [] });
function markedTries() {
  const agent = stamp({ mode: "model", finished: true, exit_code: 0, models: ["model-a", `model ${MARKER}`], turns: 3, spent_usd: 0.2, stopped_because: `stopped: ${MARKER}`, tool_calls_denied: 0, limits: { max_turns: 40, cap_usd: 2, cli_version: `version ${MARKER}` }, summary: `Done. ${MARKER}`, note: MARKER, [MARKER]: MARKER }, { place: "github-hosted", baseCommit: commit });
  const apply = { files: ["src/Forecast.java"], lines: { added: 2, removed: 1 }, scan: { key_found: false, findings: 0, rules: [] }, completion: finished, head_commit: commit, pull_request: 12 };
  return [
    { try: 1, agent, apply, checks: { passed: false, exit_code: 1, log_tail: MARKER, diagnostic: { state: "kept", text: `${COMPILE_FAILURE}\n${MARKER}`, cut_bytes: 0 } }, review: null, gate: { facts: facts(1), decision: answer("try_again", "checks_failed") } },
    { try: 2, agent, apply, checks: { passed: true, exit_code: 0 }, review: { verdict: "approve", commit, mode: "model", model: `model ${MARKER}`, tokens: { input: 900, output: 40 }, summary: `Fine. ${MARKER}`, problems: [{ file: MARKER, note: MARKER }], note: MARKER, words: { state: "kept" } }, gate: { facts: facts(2), decision: answer("would_merge", "low_risk_all_clear") } },
  ];
}
const markedRecord = () => buildRecord({ run, repo: "example/service", startedBy: "owner", factoryCommit: "f00", task, tries: markedTries() });

test("the marker in every free-text field reaches neither the record, the closing comment nor the scorecard", () => {
  assert.match(JSON.stringify(markedTries()), new RegExp(MARKER)); // it is in the inputs
  const record = markedRecord();
  assert.equal(record.record_version, RECORD_VERSION);
  const comment = closingComment({ record });
  const card = scorecard({ records: [record], observations: [], cutoff: "2026-12-28T00:00:00Z" });
  for (const [where, text] of Object.entries({ record: JSON.stringify(record), "closing comment": comment, scorecard: JSON.stringify(card), "scorecard summary": scorecardMarkdown(card) })) assert.equal(text.includes(MARKER), false, where);
  // The record says that something was there and was not kept, and what became of each piece of text.
  assert.deepEqual(record.task, { issue: 7, url: task.url, left_out: ["author", "body", "title"] });
  assert.deepEqual(record.tries[0].agent.left_out, ["note", "other", "summary"]);
  assert.deepEqual([record.tries[0].agent.models, record.tries[0].agent.stopped_because, record.tries[0].agent.limits.cli_version], [["model-a", "other"], "other", "other"]);
  assert.deepEqual(record.tries[0].checks, { passed: false, exit_code: 1, output: { state: "passed_on", characters: COMPILE_FAILURE.length + 1 + MARKER.length, cut_bytes: 0 }, left_out: ["log_tail"] });
  assert.deepEqual([record.tries[1].review.model, record.tries[1].review.note, record.tries[1].review.left_out], ["other", null, ["note", "problems", "summary"]]);
  // The metrics reader reads the record as it read the ones before it.
  assert.deepEqual([card.inputs.records.read, card.inputs.records.skipped, card.inputs.records.unique], [1, 0, 1]);
});

test("the facts the gate read and every answer it gave stay in the record as they were", () => {
  const record = markedRecord();
  assert.deepEqual(record.tries.map((entry) => entry.gate), [{ facts: facts(1), decision: answer("try_again", "checks_failed") }, { facts: facts(2), decision: answer("would_merge", "low_risk_all_clear") }]);
  assert.deepEqual(record.outcome, answer("would_merge", "low_risk_all_clear"));
  assert.deepEqual(record.terminal, { try: 2, stage: "gate", reason: "low_risk_all_clear", next: "merge_by_hand" });
  assert.deepEqual(project(record).tries.map((entry) => entry.facts), [facts(1), facts(2)]);
});

// The two public records of real runs. They are read here and never edited.
const PUBLIC = ["weather-13.json", "weather-15.json"].map((name) => readJson(join(here, "fixtures", "metrics", "public", name)));
function replay(gateFacts) {
  const file = join(folder(), "facts.json");
  writeJson(file, gateFacts);
  return readDecision(JSON.parse(execFileSync(opa, ["eval", "--format=json", "--data", join(root, "policy"), "--input", file, "data.factory.gate.decision"], { encoding: "utf8" })));
}

test("the public records of real runs replay to their recorded answers, before and after the record is built again", { skip: !hasOpa }, () => {
  const untouched = JSON.stringify(PUBLIC);
  let answers = 0;
  for (const recorded of PUBLIC) {
    // Built again from what the record holds of each step, through today's allowlist.
    const rebuilt = buildRecord({
      run: recorded.run,
      repo: recorded.repo,
      startedBy: "owner",
      factoryCommit: recorded.factory_commit,
      task: { number: recorded.task.issue, title: `A title ${MARKER}`, url: recorded.task.url },
      tries: recorded.tries.map((entry) => ({ try: entry.try, agent: { ...entry.agent, summary: MARKER }, apply: entry.apply && { ...entry.apply, files: entry.apply.changed_files }, checks: entry.checks, review: entry.review && { ...entry.review, summary: MARKER }, gate: entry.gate })),
    });
    assert.equal(rebuilt.record_version, RECORD_VERSION);
    assert.equal(JSON.stringify(rebuilt).includes(MARKER), false);
    assert.deepEqual(rebuilt.task, { issue: recorded.task.issue, url: recorded.task.url, left_out: ["title"] });
    for (const [at, entry] of recorded.tries.entries()) {
      const { result, reason, tier } = entry.gate.decision;
      // The facts are the same after the rebuild, and the policy gives the recorded answer for both.
      assert.deepEqual(rebuilt.tries[at].gate, entry.gate);
      for (const gateFacts of [entry.gate.facts, rebuilt.tries[at].gate.facts]) {
        const again = replay(gateFacts);
        assert.deepEqual([again.result, again.reason, again.tier], [result, reason, tier], `${recorded.repo} run ${recorded.run.id}`);
      }
      answers += 1;
    }
    // What the metrics reader takes from each try is the same from the old record and the rebuilt one.
    assert.deepEqual(project(rebuilt).tries, project(recorded).tries);
  }
  assert.equal(answers, 2);
  assert.equal(JSON.stringify(PUBLIC), untouched);
});

// --- reading a screened text on a later machine ---

test("the output of the check command is passed on only from a block that says its screen found nothing", () => {
  const kept = { passed: false, exit_code: 1, diagnostic: { state: "kept", text: COMPILE_FAILURE, cut_bytes: 0 } };
  assert.deepEqual(readDiagnostic(kept), { state: "kept", text: COMPILE_FAILURE, cut_bytes: 0 });
  // Text with nothing beside it to say it was screened is left out, in whatever form it comes.
  for (const unscreened of [{ passed: false, log_tail: COMPILE_FAILURE }, { passed: false }, { passed: false, diagnostic: COMPILE_FAILURE }, { passed: false, diagnostic: { text: COMPILE_FAILURE } }, { passed: false, diagnostic: { state: "clean", text: COMPILE_FAILURE } }, { passed: false, diagnostic: { state: "kept", text: 7 } }, { diagnostic: [COMPILE_FAILURE] }]) {
    assert.deepEqual(readDiagnostic(unscreened), { state: "left_out", reason: "not_screened" }, JSON.stringify(unscreened));
  }
  // A block that says the text was left out is believed, even with text beside it. A reason it does not know is not copied.
  assert.deepEqual(readDiagnostic({ passed: false, diagnostic: { state: "left_out", reason: "possible_key", text: MARKER } }), { state: "left_out", reason: "possible_key" });
  assert.deepEqual(readDiagnostic({ passed: false, diagnostic: { state: "left_out", reason: MARKER } }), { state: "left_out", reason: "not_screened" });
  // No text at all is not the same as text that was left out.
  for (const none of [null, { passed: true }, { passed: true, log_tail: "ok" }, { passed: false, diagnostic: { state: "none" } }]) assert.deepEqual(readDiagnostic(none), { state: "none" });
  // A block longer than the job writes keeps its end, and the count of what is not there grows by what was cut.
  const long = readDiagnostic({ passed: false, diagnostic: { state: "kept", text: `${"x".repeat(DIAGNOSTIC_MAX)}the last line`, cut_bytes: 100 } });
  assert.deepEqual([long.text.length, long.text.endsWith("the last line"), long.cut_bytes], [DIAGNOSTIC_MAX, true, 100 + "the last line".length]);
  // Colour codes and other control characters do not reach a prompt or a comment.
  assert.equal(readDiagnostic({ passed: false, diagnostic: { state: "kept", text: "\u001b[31mFAIL\u001b[0m a\u0007b\r\nnext" } }).text, "FAIL ab\nnext");
});

test("an answer from the scanner that is not 'clean' leaves the text out, and no answer is never clean", () => {
  assert.deepEqual(screenedBlock({ result: "clean" }, { text: "t" }), { state: "kept", text: "t" });
  assert.deepEqual(screenedBlock({ result: "key_found", rules: ["stand-in-rule"] }, { text: MARKER }), { state: "left_out", reason: "possible_key" });
  for (const unknown of [{ result: "unknown", reason: "scanner_failed" }, { result: "unknown" }, { result: "Clean" }, {}, null, undefined, "clean"]) assert.deepEqual(screenedBlock(unknown, { text: MARKER }), { state: "left_out", reason: "no_screen_result" }, JSON.stringify(unknown));
  // The review file as it is stored: the words stay only with a block that says "kept".
  const review = { verdict: "changes_requested", commit, summary: `No test. ${MARKER}`, problems: [{ file: "src/a", note: MARKER }] };
  assert.deepEqual(reviewWithWords(review, { state: "kept" }), { ...review, words: { state: "kept" } });
  for (const block of [{ state: "left_out", reason: "possible_key" }, { state: "left_out", reason: "no_screen_result" }, { state: "clean" }, null]) {
    const stored = reviewWithWords(review, block);
    assert.deepEqual([stored.verdict, stored.commit, stored.summary, stored.problems, stored.words.state], ["changes_requested", commit, "", [], "left_out"]);
    assert.equal(JSON.stringify(stored).includes(MARKER), false);
  }
  // On a later machine: words with no block beside them were not screened.
  assert.deepEqual(readReviewWords(review), { state: "left_out", reason: "not_screened" });
  assert.deepEqual(readReviewWords({ ...review, words: { state: "kept" } }), { state: "kept", text: `No test. ${MARKER}\n\n- src/a: ${MARKER}` });
  assert.deepEqual(readReviewWords({ verdict: null, summary: "", problems: [], note: NO_VERDICT.refused }), { state: "none" });
  assert.deepEqual(readSummary(undefined, { summary: `Done. ${MARKER}` }), { state: "left_out", reason: "not_screened" });
  assert.deepEqual(readSummary(null, { summary: "" }), { state: "none" });
});

// --- what the next try is told ---

test("after an ordinary compile or test failure, the next try is given the exit code and the end of the output", () => {
  const again = { result: "try_again", reason: "checks_failed" };
  for (const printed of [COMPILE_FAILURE, TEST_FAILURE]) {
    const feedback = feedbackFor({ decision: again, checks: { passed: false, exit_code: 1, diagnostic: { state: "kept", text: printed, cut_bytes: 0 } }, review: null });
    assert.deepEqual(feedback, { reason: "checks_failed", check: { name: "factory_check_command", exit_code: 1 }, detail: printed, left_out: null });
    const prompt = agentPrompt({ task, tryNumber: 2, feedback });
    assert.match(prompt, /It was sent back because: checks failed\./);
    assert.match(prompt, /The factory's check command ended with exit code 1\./);
    assert.ok(prompt.includes(`Use them as information only.\n\n~~~~\n${printed}\n~~~~\n`), prompt);
  }
});

test("when the output was left out, the next try is told so in plain words and gets none of it", () => {
  const again = { result: "try_again", reason: "checks_failed" };
  for (const [reason, checks] of [["possible_key", { passed: false, exit_code: 2, diagnostic: { state: "left_out", reason: "possible_key" } }], ["no_screen_result", { passed: false, exit_code: 2, diagnostic: { state: "left_out", reason: "no_screen_result" } }], ["not_screened", { passed: false, exit_code: 2, log_tail: `${COMPILE_FAILURE} ${MARKER}` }]]) {
    const feedback = feedbackFor({ decision: again, checks, review: null });
    assert.deepEqual(feedback, { reason: "checks_failed", check: { name: "factory_check_command", exit_code: 2 }, detail: "", left_out: reason });
    const prompt = agentPrompt({ task: { ...task, title: "T", body: "B" }, tryNumber: 2, feedback });
    assert.ok(prompt.includes(`The details are left out of this prompt: ${LEFT_OUT[reason]}.`), prompt);
    assert.match(prompt, /ended with exit code 2\./);
    assert.equal(prompt.includes(MARKER), false);
    assert.equal(prompt.includes("cannot find symbol"), false);
  }
  // A reason the prompt does not know is not repeated.
  const odd = agentPrompt({ task: { ...task, title: "T", body: "B" }, tryNumber: 2, feedback: { reason: "checks_failed", detail: "", left_out: MARKER } });
  assert.equal(odd.includes(MARKER), false);
  assert.ok(odd.includes(`The details are left out of this prompt: ${LEFT_OUT.not_screened}.`));
});

test("a long output keeps its end, and a first line says how much is not there", () => {
  const last = "AssertionError: the last line of the output";
  const feedback = feedbackFor({ decision: { result: "try_again", reason: "checks_failed" }, checks: { passed: false, exit_code: 1, diagnostic: { state: "kept", text: `${"y".repeat(DIAGNOSTIC_MAX - last.length - 1)}\n${last}`, cut_bytes: 123456 } }, review: null });
  assert.ok(feedback.detail.startsWith("[cut: 123456 bytes of earlier output]\n"));
  const prompt = agentPrompt({ task: { ...task, title: "T", body: "B" }, tryNumber: 2, feedback });
  // The prompt takes the detail whole: the line that says what was cut, and the end of the output.
  assert.ok(prompt.includes("[cut: 123456 bytes of earlier output]\n"));
  assert.ok(prompt.includes(`${last}\n~~~~\n`));
  assert.equal(prompt.includes("more characters]"), false);
});

test("the reviewer's objection reaches the next try and the comment only when its screen found nothing", () => {
  const objection = { result: "try_again", reason: "reviewer_objection" };
  const review = { verdict: "changes_requested", commit, mode: "model", model: "model-r", summary: "The new test does not fail on the old code.", problems: [{ file: "test/forecast.test.mjs", note: "It asserts nothing about Monday." }] };
  const kept = feedbackFor({ decision: objection, checks: { passed: true }, review: { ...review, words: { state: "kept" } } });
  assert.deepEqual(kept, { reason: "reviewer_objection", detail: "The new test does not fail on the old code.\n\n- test/forecast.test.mjs: It asserts nothing about Monday.", left_out: null });
  assert.ok(agentPrompt({ task, tryNumber: 2, feedback: kept }).includes("- test/forecast.test.mjs: It asserts nothing about Monday."));
  const comment = (said) => gateComment({ tryNumber: 1, decision: { ...objection, tier: "low", policy_version: "0.7.0" }, facts: facts(1), evidence: null, review: said, agent: null, completion: finished });
  assert.match(comment({ ...review, words: { state: "kept" } }), /<details><summary>The reviewer's notes\. They advise\. They do not decide\.<\/summary>\n\n~~~~\nThe new test does not fail on the old code\./);
  // Left out by the review job's screen, or never screened: nothing of the words is passed on, and both places say so.
  const marked = { ...review, summary: `${review.summary} ${MARKER}` };
  for (const [reason, said] of [["possible_key", reviewWithWords(marked, { state: "left_out", reason: "possible_key" })], ["no_screen_result", reviewWithWords(marked, { state: "left_out", reason: "no_screen_result" })], ["not_screened", marked]]) {
    const feedback = feedbackFor({ decision: objection, checks: { passed: true }, review: said });
    assert.deepEqual(feedback, { reason: "reviewer_objection", detail: "", left_out: reason });
    const prompt = agentPrompt({ task: { ...task, title: "T", body: "B" }, tryNumber: 2, feedback });
    const shown = comment(said);
    assert.ok(prompt.includes(`The details are left out of this prompt: ${LEFT_OUT[reason]}.`));
    assert.ok(shown.includes(`The reviewer's notes are not shown: ${LEFT_OUT[reason]}.`), shown);
    for (const text of [prompt, shown]) assert.equal(text.includes(MARKER) || text.includes("does not fail on the old code"), false);
  }
  // A model's name and a note go into the comment only in their fixed forms.
  const odd = comment({ verdict: null, summary: "", problems: [], note: `the reviewer said ${MARKER}` });
  assert.match(odd, /\| Reviewer \| no verdict \(the note is not shown\) \|/);
  assert.equal(comment({ verdict: "approve", commit, mode: "model", model: `a model ${MARKER}`, summary: "", problems: [] }).includes(MARKER), false);
  assert.match(comment({ verdict: null, summary: "", problems: [], note: NO_VERDICT.refused }), /\| Reviewer \| no verdict \(the reviewer refused to answer\) \|/);
});

// --- the checks job, with the workflow's own lines ---

test("the checks job prints nothing the command printed, and its result file holds none of it", () => {
  for (const exitCode of [0, 1]) {
    const job = checksJob({ printed: `${COMPILE_FAILURE}\nsecret-looking ${MARKER}\n`, exitCode, screen: false });
    assert.deepEqual(Object.keys(job.afterRun), ["passed", "exit_code", "started_at", "finished_at"]);
    assert.deepEqual([job.afterRun.passed, job.afterRun.exit_code], [exitCode === 0, exitCode]);
    for (const text of [job.log, job.stored]) assert.equal(text.includes(MARKER) || text.includes("cannot find symbol"), false, text);
    assert.match(job.log, exitCode === 0 ? /^The checks passed$/m : /^The checks failed$/m);
    assert.match(job.log, new RegExp(`^Exit code ${exitCode}\\. The command printed [0-9]+ bytes\\. They are not shown here\\.$`, "m"));
  }
});

test("after an ordinary failure the checks job keeps the end of the output, and the next try can read it", { skip: !hasOpa }, () => {
  for (const printed of [COMPILE_FAILURE, TEST_FAILURE]) {
    const job = checksJob({ printed: `${printed}\n` });
    assert.equal(job.screened.status, 0, job.screened.log);
    assert.deepEqual(job.checks.diagnostic, { state: "kept", text: printed, cut_bytes: 0 });
    // The log of the job still shows none of it.
    assert.equal(job.log.includes(printed.split("\n")[0]), false);
    assert.match(job.log, /^The end of the output: kept\. Nothing of it is shown here\.$/m);
    // The gate's entry point passes it on, and the agent job's entry point puts it in the second try's prompt.
    const gated = gate({ checks: job.checks });
    assert.equal(`${gated.decision.result} (${gated.decision.reason})`, "try_again (checks_failed)");
    assert.deepEqual(gated.feedback, { reason: "checks_failed", check: { name: "factory_check_command", exit_code: 1 }, detail: printed, left_out: null });
    const prompt = promptFrom(join(gated.out, "feedback.json"));
    assert.ok(prompt.includes(`~~~~\n${printed}\n~~~~\n`), prompt);
    assert.match(prompt, /The factory's check command ended with exit code 1\./);
  }
});

test("output the scanner flags is left out of the stored file, the log, the gate's files and the next prompt", { skip: !hasOpa }, () => {
  const job = checksJob({ printed: `${TEST_FAILURE}\nDATABASE_URL=${MARKER}\n` });
  assert.equal(job.screened.status, 0, job.screened.log);
  assert.deepEqual(job.checks, { ...job.afterRun, diagnostic: { state: "left_out", reason: "possible_key" } });
  assert.match(job.log, /^The end of the output: left out\. Nothing of it is shown here\.$/m);
  const gated = gate({ checks: job.checks });
  assert.deepEqual(gated.feedback, { reason: "checks_failed", check: { name: "factory_check_command", exit_code: 1 }, detail: "", left_out: "possible_key" });
  const prompt = promptFrom(join(gated.out, "feedback.json"));
  assert.ok(prompt.includes(`The details are left out of this prompt: ${LEFT_OUT.possible_key}.`));
  const gateFiles = readdirSync(gated.out).map((name) => readFileSync(join(gated.out, name), "utf8")).join("\n");
  for (const [where, text] of Object.entries({ "the job's log": job.log, "the stored result": job.stored, "the gate's log": gated.log, "the gate's files": gateFiles, "the next prompt": prompt })) {
    assert.equal(text.includes(MARKER) || text.includes("expected: 'Monday'"), false, where);
  }
  // Only the one folder is uploaded, and the files the screen worked on are gone from the machine.
  assert.deepEqual(readdirSync(join(job.temp, "checks")), ["checks.json"]);
  for (const name of ["checks-end.txt", "checks-end-report.json", "checks-screened.json"]) assert.equal(existsSync(join(job.temp, name)), false, name);
});

test("a scanner that gives no result leaves the output out: no result is never read as a clean one", () => {
  for (const scanner of NO_RESULT) {
    const job = checksJob({ printed: `${COMPILE_FAILURE}\n${MARKER}\n`, scanner });
    assert.equal(job.screened.status, 0, `${scanner}: ${job.screened.log}`);
    assert.deepEqual(job.checks.diagnostic, { state: "left_out", reason: "no_screen_result" }, scanner);
    for (const text of [job.log, job.stored]) assert.equal(text.includes(MARKER) || text.includes("cannot find symbol"), false, scanner);
  }
  // If the screen step itself stops, the result file is as the run step left it: no text, and nothing that says "kept".
  const stopped = checksJob({ printed: COMPILE_FAILURE, screen: false });
  rmSync(join(stopped.temp, "checks.log"));
  const ran = runLines(stepNamed("checks", SCREEN_STEP), stopped.temp);
  assert.notEqual(ran.status, 0);
  assert.deepEqual(readJson(join(stopped.temp, "checks", "checks.json")), stopped.afterRun);
  assert.deepEqual(readDiagnostic(stopped.afterRun), { state: "left_out", reason: "not_screened" });
});

test("the checks job keeps the end of a long output, takes out colour codes, and says how much is not there", () => {
  const long = checksJob({ printed: `${"z".repeat(20000)}\n${TEST_FAILURE}\n` });
  assert.equal(long.checks.diagnostic.state, "kept");
  assert.ok(long.checks.diagnostic.text.endsWith(TEST_FAILURE));
  assert.equal(long.checks.diagnostic.text.length, DIAGNOSTIC_MAX - 1); // the last line break is not kept
  assert.equal(long.checks.diagnostic.cut_bytes, 20000 + 1 + TEST_FAILURE.length + 1 - DIAGNOSTIC_MAX);
  // The scanner reads the text after the colour codes are gone, so a code inside the marker does not hide it.
  const [front, back] = [MARKER.slice(0, 8), MARKER.slice(8)];
  assert.deepEqual(checksJob({ printed: `\u001b[31mFAIL\u001b[0m ${front}\u001b[1m${back}\n` }).checks.diagnostic, { state: "left_out", reason: "possible_key" });
  assert.deepEqual(checksJob({ printed: "\u001b[31mFAIL\u001b[0m src/a.test.mjs\u0007\r\n  expected 3, got 4\n" }).checks.diagnostic, { state: "kept", text: "FAIL src/a.test.mjs\n  expected 3, got 4", cut_bytes: 11 });
  // A colour code ends at its own last character. The words after it stay, capitals and brackets included.
  const coded = "\u001b[KERROR: Build failed [x] {y}\n\u001b[2K\u001b[1;31mFAIL\u001b[0m Test A\n";
  assert.equal(checksJob({ printed: coded }).checks.diagnostic.text, "ERROR: Build failed [x] {y}\nFAIL Test A");
  assert.equal(plainText(coded), "ERROR: Build failed [x] {y}\nFAIL Test A\n");
  // Characters the shell could act on are kept as plain text, and a character cut in half does not break the file.
  const odd = "::error::made up\n$(echo hi) `id` \"quoted\" 'single' \\back";
  assert.equal(checksJob({ printed: `${odd}\n` }).checks.diagnostic.text, odd);
  const halved = checksJob({ printed: `${"é".repeat(4000)}\nthe last line\n` }).checks.diagnostic;
  assert.deepEqual([halved.state, halved.text.endsWith("éé\nthe last line"), halved.cut_bytes > 2000], ["kept", true, true]);
  // A command that failed and printed nothing, or only blank lines, leaves no text and says so.
  for (const printed of ["", "\n \n\t\n"]) assert.deepEqual(checksJob({ printed }).checks.diagnostic, { state: "none" });
  // A command that passed has none of its output screened or kept.
  const passed = checksJob({ printed: `all good ${MARKER}\n`, exitCode: 0 });
  assert.equal(passed.screened, null);
  assert.deepEqual(readDiagnostic(passed.checks), { state: "none" });
});

test("the workflow holds each screen to the same scanner options, and stores a text only after its screen", () => {
  // The scanner is started the same way in all five places: no settings from the repo, no allow comments, no values in the report.
  const options = "stdin --no-banner --redact --ignore-gitleaks-allow --exit-code 0 --report-format json --report-path";
  const asWritten = (source) => source.replace(/[",\\\n]/g, " ").replace(/\s+/g, " ");
  for (const lines of [stepNamed("apply", "Scan the added lines for keys").commands, stepNamed("checks", SCREEN_STEP).commands, stepNamed("checks", ARCHITECTURE_SCREEN_STEP).commands]) {
    assert.ok(asWritten(lines).includes(`env --ignore-environment $RUNNER_TEMP/gitleaks ${options}`), lines);
  }
  for (const name of ["early-screen.mjs", "screen-text.mjs"]) {
    const source = readFileSync(bin(name), "utf8");
    assert.ok(asWritten(source).includes(options), name);
    assert.match(source, /env: \{\}/, name);
  }
  // The checks job cuts the output to the length the library reads, and no longer prints or stores it unscreened.
  assert.ok(stepNamed("checks", SCREEN_STEP).commands.includes(`tail --bytes=${DIAGNOSTIC_MAX} "$log" | LC_ALL=C sed `));
  assert.equal(/tail --lines|log_tail|--rawfile/.test(workflow), false);
  // The steps of the checks job after its commands run only after a failed command, and none of them can fail the job.
  // The architecture check command has a screen of its own, which runs after that command did not end with exit
  // status 0. The scanner is fetched when either screen will run.
  const order = namesOf("checks");
  assert.deepEqual(order.slice(order.indexOf(RUN_STEP)), [RUN_STEP, "Install the secret scanner", ARCHITECTURE_SCREEN_STEP, SCREEN_STEP, "Keep the result"]);
  const failedCheck = "steps.run.outputs.passed == 'false'";
  const failedArchitecture = "steps.architecture.outputs.exit_code != '' && steps.architecture.outputs.exit_code != '0'";
  const conditions = { "Install the secret scanner": `${failedCheck} || (${failedArchitecture})`, [ARCHITECTURE_SCREEN_STEP]: failedArchitecture, [SCREEN_STEP]: failedCheck };
  for (const [name, condition] of Object.entries(conditions)) {
    const step = stepNamed("checks", name);
    assert.deepEqual([step.condition, step.carriesOn], [`\${{ ${condition} }}`, true], name);
  }
  // The checks job still holds none of the factory's files.
  assert.equal(stepsOf("checks").some((text) => text.includes("actions/home") || text.includes("pipeline/bin/")), false);
  // The review job screens the reviewer's words after the verdict is written and before the file is stored.
  const review = namesOf("review");
  assert.deepEqual(review.slice(review.indexOf("Ask for a verdict on this exact commit")), ["Ask for a verdict on this exact commit", "Install the secret scanner", "Screen the reviewer's words before they leave this machine", "Keep the verdict"]);
  const screenReview = stepNamed("review", "Screen the reviewer's words before they leave this machine");
  // A failed screen stops the job, so the file is not stored unscreened. The stored step has no condition of its own.
  assert.deepEqual([screenReview.condition, screenReview.carriesOn, stepNamed("review", "Keep the verdict").text.includes("if:")], [null, false, false]);
  assert.equal(screenReview.text.includes("secrets."), false);
  // The apply job screens the summary before the one step that writes on GitHub, and hands that step the note.
  const apply = namesOf("apply");
  assert.ok(apply.indexOf("Install the secret scanner") < apply.indexOf("Screen the agent's summary before it is shown"));
  assert.ok(apply.indexOf("Screen the agent's summary before it is shown") < apply.indexOf("Write the branch and the pull request"));
  assert.ok(stepNamed("apply", "Write the branch and the pull request").commands.includes('--summary "$RUNNER_TEMP/summary.json"'));
  // The screen's note is written outside the folder the apply job uploads.
  assert.ok(stepNamed("apply", "Screen the agent's summary before it is shown").commands.includes('--out "$RUNNER_TEMP/summary.json"'));
  assert.match(stepNamed("apply", "Keep what this step found").text, /path: \$\{\{ runner\.temp \}\}\/apply\n/);
});

// --- the review job's screen, with its entry point ---

function screenReview(review, scanner = "finds") {
  const dir = folder();
  const file = join(dir, "review", "review.json");
  writeJson(file, review);
  const ran = entry("screen-text.mjs", ["review", "--scanner", scannerIn(dir, scanner), "--result", file]);
  return { ...ran, file, stored: readFileSync(file, "utf8"), review: readJson(file) };
}

test("the reviewer's words stay in the stored file only when the scanner found nothing in them", { skip: !hasOpa }, () => {
  const review = { verdict: "changes_requested", summary: "The new test does not fail on the old code.", problems: [{ file: "test/forecast.test.mjs", note: "It asserts nothing about Monday." }], mode: "model", model: "model-r", tokens: { input: 900, output: 40 }, commit };
  const clean = screenReview(review);
  assert.equal(clean.status, 0, clean.log);
  assert.deepEqual(clean.review, { ...review, words: { state: "kept" } });
  assert.match(clean.log, /^state=kept$/m);
  assert.equal(clean.log.includes("does not fail"), false); // the words are not printed
  // The marker in the summary, or in one problem's note, right after a line break: the words are taken out of the file.
  for (const marked of [{ ...review, summary: `${review.summary}\n${MARKER}` }, { ...review, problems: [{ file: "src/a", note: `see\n${MARKER}` }] }]) {
    const screened = screenReview(marked);
    assert.equal(screened.status, 0, screened.log);
    assert.deepEqual(screened.review, { ...review, summary: "", problems: [], words: { state: "left_out", reason: "possible_key" } });
    for (const text of [screened.log, screened.stored]) assert.equal(text.includes(MARKER), false);
    // The verdict still counts. The comment and the next try are told that the words were left out.
    const gated = gate({ checks: { passed: true, exit_code: 0 }, review: screened.review });
    assert.equal(`${gated.decision.result} (${gated.decision.reason})`, "try_again (reviewer_objection)");
    assert.deepEqual(gated.feedback, { reason: "reviewer_objection", detail: "", left_out: "possible_key" });
    assert.ok(gated.comment.includes(`The reviewer's notes are not shown: ${LEFT_OUT.possible_key}.`));
    const prompt = promptFrom(join(gated.out, "feedback.json"));
    for (const text of [gated.comment, gated.log, JSON.stringify(gated.feedback), prompt]) assert.equal(text.includes(MARKER), false);
  }
  for (const scanner of NO_RESULT) {
    const screened = screenReview({ ...review, summary: `${review.summary} ${MARKER}` }, scanner);
    assert.equal(screened.status, 0, `${scanner}: ${screened.log}`);
    assert.deepEqual(screened.review.words, { state: "left_out", reason: "no_screen_result" }, scanner);
    for (const text of [screened.log, screened.stored]) assert.equal(text.includes(MARKER), false, scanner);
  }
  // A review with no verdict has no words. Its own note stays.
  const none = screenReview({ verdict: null, summary: "", problems: [], note: NO_VERDICT.refused, mode: "model", commit });
  assert.deepEqual([none.review.words, none.review.note], [{ state: "none" }, NO_VERDICT.refused]);
  // A review file that cannot be read stops the step, so the next step stores nothing.
  const dir = folder();
  writeFileSync(join(dir, "review.json"), `{ "summary": "${MARKER}`);
  const broken = entry("screen-text.mjs", ["review", "--scanner", scannerIn(dir), "--result", join(dir, "review.json")]);
  assert.notEqual(broken.status, 0);
  assert.equal(broken.log.includes(MARKER), false);
});

// --- the agent's summary, the pull request and an oversized summary ---

// The apply job's side: its screen of the summary, then the words of the pull request, by the two entry points.
function pullRequestBody(summary, { scanner = "finds", screen = true } = {}) {
  const dir = folder();
  const result = stamp({ mode: "model", finished: true, models: ["model-a"], summary }, { place: "github-hosted", baseCommit: commit });
  writeJson(join(dir, "agent.json"), result);
  writeJson(join(dir, "task.json"), { number: 7, title: "Forecast shows the wrong day", body: "", url: task.url, author: "owner" });
  const screened = screen ? entry("screen-text.mjs", ["summary", "--scanner", scannerIn(dir, scanner), "--agent", join(dir, "agent.json"), "--out", join(dir, "summary.json")]) : null;
  if (screened) assert.equal(screened.status, 0, screened.log);
  const words = entry("words.mjs", ["pr-body", "--task", join(dir, "task.json"), "--agent", join(dir, "agent.json"), "--try", "1", "--summary", join(dir, "summary.json")], { GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "example/service", GITHUB_RUN_ID: "1" });
  assert.equal(words.status, 0, words.log);
  return { body: words.stdout, log: screened?.log ?? "", result };
}

test("the pull request shows the agent's summary only when the apply job's own screen found nothing in it", () => {
  const clean = pullRequestBody("Changed the day lookup. Added a test for Monday. @someone ~~~~");
  assert.match(clean.body, /<details><summary>The agent's own summary\. It was screened for keys\. Nothing has checked what it says\.<\/summary>\n\n~~~~~\nChanged the day lookup\. Added a test for Monday\. @someone ~~~~\n~~~~~\n\n<\/details>/);
  assert.equal(clean.log.includes("Changed the day lookup"), false); // the summary is not printed
  const marked = pullRequestBody(`Changed the day lookup.\n${MARKER}`);
  assert.ok(marked.body.includes(`The agent's own summary is not shown: ${LEFT_OUT.possible_key}.`), marked.body);
  for (const scanner of NO_RESULT) {
    const unknown = pullRequestBody(`Changed the day lookup. ${MARKER}`, { scanner });
    assert.ok(unknown.body.includes(`The agent's own summary is not shown: ${LEFT_OUT.no_screen_result}.`), scanner);
    assert.equal(`${unknown.body}${unknown.log}`.includes(MARKER), false, scanner);
  }
  // With no note from the screen, as when its step failed, the summary is not shown either.
  const unscreened = pullRequestBody(`Changed the day lookup. ${MARKER}`, { screen: false });
  assert.ok(unscreened.body.includes(`The agent's own summary is not shown: ${LEFT_OUT.not_screened}.`));
  for (const text of [marked.body, marked.log, unscreened.body]) assert.equal(text.includes(MARKER) || text.includes("Changed the day lookup"), false);
  // No summary at all: nothing is said about one.
  assert.equal(pullRequestBody("").body.includes("summary"), false);
  // A model's name goes into the description only in the form of a model id.
  assert.match(prBody({ task, agent: { mode: "model", models: ["model-a", `a model ${MARKER}`] }, runUrl: run.url }), /Written by a coding agent \(model-a, other\)\./);
});

test("an oversized summary is cut with a line that says so, and breaks neither the pull request nor the record", () => {
  const last = "THE-LAST-WORDS-OF-THE-SUMMARY";
  const oversized = `${"A summary that goes on. ".repeat(20000)}${last}`;
  assert.ok(oversized.length > 400000);
  const { body, result } = pullRequestBody(oversized);
  // GitHub takes 65,536 characters in a description. The summary is cut to its start, and the last line inside the fence says how much is gone.
  assert.ok(body.length < 5000, String(body.length));
  assert.ok(body.includes(`\n[cut: ${oversized.length - SUMMARY_MAX} more characters]\n~~~~\n\n</details>\n`), body.slice(-300));
  assert.equal(body.includes(last), false);
  // A summary that the agent's job already clipped is shown with that job's own line, and is not cut a second time.
  const clipped = `${"b".repeat(3000)}\n[cut: 12 more characters]`;
  assert.ok(pullRequestBody(clipped).body.includes(`${clipped}\n~~~~\n`));
  // The record holds none of it, and is the same size with it as without it.
  const tries = (summary) => [{ try: 1, agent: { ...result, summary }, apply: { files: ["src/a"], completion: finished, head_commit: commit, pull_request: 12 }, checks: { passed: true, exit_code: 0 }, review: { verdict: "approve", commit, mode: "model", model: "model-r", summary: oversized, problems: [], words: { state: "kept" } }, gate: { facts: facts(2), decision: answer("would_merge", "low_risk_all_clear") } }];
  const record = buildRecord({ run, repo: "example/service", startedBy: "owner", factoryCommit: "f00", task: { ...task, body: oversized }, tries: tries(oversized) });
  const text = JSON.stringify(record, null, 2);
  assert.ok(text.length < 5000, String(text.length));
  assert.deepEqual(JSON.parse(text), record);
  assert.equal(text.includes("goes on"), false);
  assert.deepEqual(record.tries[0].agent.left_out, ["summary"]);
});

test("the closing comment shows the record whole or not at all, and the stored record is always whole", () => {
  // The record grows with the facts the gate read: here, a change that touches more and more files.
  const recordWith = (files) => {
    const many = { ...facts(1), changed_files: Array.from({ length: files }, (_, at) => `src/module-${at}/Forecast.java`) };
    return buildRecord({ run, repo: "example/service", startedBy: "owner", factoryCommit: "f00", task, tries: [{ try: 1, agent: { mode: "model", finished: true }, apply: { files: [], completion: finished }, gate: { facts: many, decision: answer("needs_person", "higher_risk_tier") } }] });
  };
  const jsonIn = (comment) => /```json\n([\s\S]*?)\n```/.exec(comment)?.[1] ?? null;
  // Small: shown with its line breaks, as before.
  const small = recordWith(3);
  assert.match(closingComment({ record: small }), /<details><summary>The record of this run<\/summary>\n\n```json\n\{\n  "record_version": 13,/);
  assert.deepEqual(JSON.parse(jsonIn(closingComment({ record: small }))), small);
  // Too long with line breaks: shown on one line, and still whole.
  const medium = recordWith(1200);
  assert.ok(JSON.stringify(medium, null, 2).length > RECORD_IN_COMMENT_MAX && JSON.stringify(medium).length <= RECORD_IN_COMMENT_MAX);
  const oneLine = closingComment({ record: medium });
  assert.match(oneLine, /<details><summary>The record of this run, on one line to fit\. It is whole\.<\/summary>/);
  assert.deepEqual(JSON.parse(jsonIn(oneLine)), medium);
  // Too long for that: not shown, never cut, and the comment says where the whole record is.
  const large = recordWith(4000);
  assert.ok(JSON.stringify(large).length > RECORD_IN_COMMENT_MAX);
  const without = closingComment({ record: large });
  assert.equal(jsonIn(without), null);
  assert.equal(without.includes("[cut:"), false);
  assert.match(without, /The record of this run is too long to show here, so it is not shown\. It was not cut short\. The whole record is the file `record\.json`, stored with this run under the name `factory-record`\./);
  assert.match(without, /^### code-factory: needs a person\n\nReason: higher risk tier\./);
  for (const comment of [closingComment({ record: small }), oneLine, without]) assert.ok(comment.length < 65536, String(comment.length));
  // The record job's entry point writes the whole record to its file, whatever the comment shows.
  const dir = folder();
  writeJson(join(dir, "in", "task", "task.json"), { number: 7, title: task.title, url: task.url });
  writeJson(join(dir, "in", "try-1", "change", "agent.json"), stamp({ mode: "model", finished: true, summary: `Done. ${MARKER}` }, { place: "github-hosted", baseCommit: commit }));
  writeJson(join(dir, "in", "try-1", "apply", "completion.json"), finished);
  writeJson(join(dir, "in", "try-1", "gate", "facts.json"), large.tries[0].gate.facts);
  writeJson(join(dir, "in", "try-1", "gate", "decision.json"), answer("needs_person", "higher_risk_tier"));
  const ran = entry("record.mjs", ["--in", join(dir, "in"), "--out", join(dir, "out"), "--factory-commit", ""], { GITHUB_RUN_ID: "1", GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "example/service", GITHUB_ACTOR: "owner" });
  assert.equal(ran.status, 0, ran.log);
  const stored = readJson(join(dir, "out", "record.json"));
  assert.deepEqual(stored.tries[0].gate.facts.changed_files.length, 4000);
  assert.equal(jsonIn(readFileSync(join(dir, "out", "comment.md"), "utf8")), null);
  for (const name of ["record.json", "comment.md"]) assert.equal(readFileSync(join(dir, "out", name), "utf8").includes(MARKER), false, name);
  assert.equal(ran.log.includes(MARKER), false);
});
