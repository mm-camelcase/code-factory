// The acceptance suite. It starts from a made-up task, a proposed patch and a fixed stand-in for each
// model answer. It works out the gate's facts with the pipeline's own entry points, asks the real
// policy, and compares the answer with an expectation that is kept in another file.
// Run with: node --test pipeline/test/acceptance.test.mjs   (needs git, bash, jq and opa)
//
// Real: the files in pipeline/bin/ that the workflow calls, in the workflow's order, and policy/.
// Stand-ins: the author (a patch, and the result its command line would print), the reviewer's API
// (a fixed answer from a file), the secret scanner (a script that finds one made-up marker) and
// GitHub (one local repo: no push, no pull request, no label, no comment).
// The check command has no file in pipeline/bin/: the workflow runs it in its own step lines.
// Here it is run the same way, and its result is written in the same form.
// When the command fails, the workflow's own lines screen the end of its output before it is stored.
// Those lines are read out of the workflow file and run as they are written there.
//
// It tests the harness with fixed inputs. It says nothing about how often a live model is right.
// The fixtures and what each file is for: pipeline/test/fixtures/acceptance/README.md
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ANSWER_WORDS, RESULTS } from "../lib/decision.mjs";
import { METRICS_VERSION } from "../lib/metrics.mjs";
import { RECORD_VERSION } from "../lib/record.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(root, "pipeline", "bin", name);
const fixture = (...parts) => join(here, "fixtures", "acceptance", ...parts);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

// The proposals and the expectations are two files. Nothing below copies one into the other.
const CASES = readJson(fixture("cases.json")).cases;
const EXPECTED = readJson(fixture("expectations.json"));

// Made up. The repo does not exist, and no link is opened.
const SERVER = "https://github.com";
const REPO = "example/acceptance-fixture";
const PLACE = "github-hosted";
// An inert made-up marker. It is not a credential and does not look like one. The scanner stand-in finds it.
const MARKER = "MADE-UP-MARKER-not-a-key";
// When the fixture labels were written down, and the time the scorecard is made for. Fixed, so the scorecard is the same every time.
const LABELLED_AT = "2026-12-28T00:00:00Z";
const CUTOFF = "2026-12-28T23:59:59Z";
const REVIEWER_STAND_IN = pathToFileURL(fixture("stand-ins", "reviewer-api.mjs")).href;
// The entry points the workflow calls on the way to the gate's answer and the record.
const WORKFLOW_ENTRY_POINTS = ["settings.mjs", "task.mjs", "prompt.mjs", "agent-result.mjs", "early-screen.mjs", "handover.mjs", "change.mjs", "scan.mjs", "screen-text.mjs", "author-test.mjs", "words.mjs", "review.mjs", "gate.mjs", "record.mjs"];

const work = mkdtempSync(join(tmpdir(), "factory-acceptance-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

// Every program is started with these variables and no others. So no key from the shell that runs
// the tests can reach one, and git reads no settings of the user or the machine.
const PATH = `${dirname(process.execPath)}:${process.env.PATH}`;
const baseEnv = {
  PATH,
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};
const jobEnv = { ...baseEnv, OPA: opa, GITHUB_OUTPUT: "", GITHUB_SERVER_URL: SERVER, GITHUB_REPOSITORY: REPO, GITHUB_ACTOR: "fixture-owner" };

function start(program, args, { cwd, env = baseEnv, input } = {}) {
  const ran = spawnSync(program, args, { cwd, env, input, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(ran.error, undefined, `${program} could not be started: ${ran.error?.message}`);
  return { status: ran.status, stdout: ran.stdout, printed: `${ran.stdout}${ran.stderr}` };
}

function git(dir, ...args) {
  const ran = start("git", args, { cwd: dir });
  assert.equal(ran.status, 0, `git ${args.join(" ")} failed: ${ran.printed}`);
  return ran.stdout;
}

const commitAt = (dir) => git(dir, "rev-parse", "HEAD").toString().trim();

// A job's own checkout: the files of one commit and nothing left over from the job before.
function checkout(dir, commit) {
  git(dir, "reset", "--quiet", "--hard");
  git(dir, "clean", "--quiet", "--force", "-d", "-x");
  git(dir, "checkout", "--quiet", "--detach", commit);
}

// Runs one file of pipeline/bin/ as the workflow does: in its own process, with the options the workflow gives it.
function step(name, args, { cwd, env = {}, nodeOptions = [] } = {}) {
  const ran = start(process.execPath, [...nodeOptions, bin(name), ...args], { cwd, env: { ...jobEnv, ...env } });
  assert.equal(ran.status, 0, `${name} failed: ${ran.printed}`);
  return ran.stdout.toString();
}

// A step output. With no GITHUB_OUTPUT file the entry points print each one as "name=value".
const output = (printed, name) => printed.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1] ?? "";

// A stand-in for the secret scanner. It takes the real scanner's options, reads what it is given
// and leaves a report in the real scanner's form. It finds the made-up marker and nothing else.
function scannerStandIn(dir) {
  const path = join(dir, "gitleaks");
  const script = [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2);",
    'const report = args[args.indexOf("--report-path") + 1];',
    `const found = fs.readFileSync(0, "utf8").includes(${JSON.stringify(MARKER)});`,
    'fs.writeFileSync(report, JSON.stringify(found ? [{ RuleID: "stand-in-rule" }] : []));',
    "",
  ].join("\n");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, script, { mode: 0o755 });
  return path;
}
const SCANNER = scannerStandIn(join(work, "tools"));

// The fixture's tests get a short environment of their own. They must not see that a test run started
// them: `node --test` inside another `node --test` runs no test at all and ends as if all had passed.
// So every result is also checked for the line that says at least one test ran.
const testEnv = { PATH };
const RAN_A_TEST = /^(?:ℹ|#) tests [1-9]/m;

// The check command, run as the checks job runs it, with the result in the form that job writes.
// The result holds nothing the command printed. `printed` is what stays on the job's own machine.
function checkCommand(dir, command) {
  const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const started = now();
  const ran = start("bash", ["-eo", "pipefail", "-c", command], { cwd: dir, env: testEnv });
  assert.match(ran.printed, RAN_A_TEST, `the check command ran no test: ${ran.printed}`);
  return { result: { passed: ran.status === 0, exit_code: ran.status, started_at: started, finished_at: now() }, printed: ran.printed };
}
const runCheckCommand = (dir, command) => checkCommand(dir, command).result;

// The lines of one step of the checks job, as the workflow file has them.
const SCREEN_STEP = "Screen the end of the output before it leaves this machine";
function checksJobLines(name) {
  const workflow = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
  const job = workflow.slice(workflow.indexOf("\n  checks:\n"), workflow.indexOf("\n  review:\n"));
  const step = job.split(/^ {6}- /m).find((text) => text.startsWith(`name: ${name}\n`));
  assert.ok(step, `the checks job has no step named "${name}"`);
  return step.split(/^ {8}run: \|\n/m)[1].replace(/^ {10}/gm, "");
}

// The checks job after a failed command: the workflow's own lines screen the end of the output and add what
// they keep to the result. `temp` is that job's own folder. The scanner is the stand-in.
function screenTheEnd(temp, { result, printed }) {
  mkdirSync(temp, { recursive: true });
  cpSync(SCANNER, join(temp, "gitleaks"));
  writeFileSync(join(temp, "checks.log"), printed);
  writeJson(join(temp, "checks", "checks.json"), result);
  const ran = start("bash", ["--noprofile", "--norc", "-e", "-c", checksJobLines(SCREEN_STEP)], { cwd: temp, env: { PATH, RUNNER_TEMP: temp } });
  assert.equal(ran.status, 0, `the screen step failed: ${ran.printed}`);
  return readJson(join(temp, "checks", "checks.json"));
}

// --- one run: the task job, up to two tries, the record job ---

// The task job. The disposable repo is copied to a new folder and committed there. That commit is where the run starts.
function startRun(plan, index) {
  const number = index + 1;
  const dir = join(work, plan.id);
  const target = join(dir, "target");
  cpSync(fixture("repo"), target, { recursive: true });
  git(target, "init", "--quiet");
  git(target, "add", "--all");
  git(target, "commit", "--quiet", "--message", "The disposable repo");
  const taskDir = join(dir, "task");
  step("settings.mjs", [join(target, ".code-factory.json"), join(taskDir, "settings.json")]);
  // Every case is the same made-up task under its own issue number, so the metrics reader counts each case once.
  const issue = { ...readJson(fixture("issue.json")), number, html_url: `${SERVER}/${REPO}/issues/${number}` };
  writeJson(join(dir, "issue.json"), issue);
  step("task.mjs", [join(dir, "issue.json"), join(taskDir, "task.json")]);
  return { id: plan.id, dir, target, taskDir, issue: number, runId: 100 + number, pullRequest: 200 + number, base: commitAt(target), settings: readJson(join(taskDir, "settings.json")), tries: [] };
}

// One try: the agent job, the apply job, the checks job, the review job and the gate job, each on its own checkout.
// `steps` is the gate job's folder. `own` holds what a job keeps on its own machine and hands to nobody.
function runTry(run, number, plan) {
  const steps = join(run.dir, `try-${number}`, "steps");
  const own = join(run.dir, `try-${number}`, "own");
  const env = { GITHUB_RUN_ID: String(run.runId), GITHUB_RUN_ATTEMPT: "1" };
  const task = join(run.taskDir, "task.json");
  const startRef = number === 1 ? run.base : run.tries[0].head;
  mkdirSync(own, { recursive: true });

  // The agent job. The prompt is written as it would be for a model. The author stand-in then leaves
  // its patch in the working copy, and the result file is what its command line would have printed.
  // The workflow also gives agent-result.mjs the spending cap. It is left out: nothing here spends.
  checkout(run.target, startRef);
  const settings = join(run.taskDir, "settings.json");
  const prompt = step("prompt.mjs", ["--task", task, "--try", String(number), "--feedback", join(run.dir, "try-1", "steps", "gate", "feedback.json"), "--settings", settings]);
  git(run.target, "apply", fixture(plan.patch));
  step("agent-result.mjs", ["--out", join(own, "raw", "agent.json"), "--place", PLACE, "--base", commitAt(run.target), "--raw", fixture(plan.author), "--exit", String(plan.exit_code), "--max-turns", "40", "--cli", "stand-in", "--settings", settings]);
  git(run.target, "add", "--all");
  writeFileSync(join(own, "raw", "change.patch"), git(run.target, "diff", "--cached", "--binary", "--full-index"));
  const screen = output(step("early-screen.mjs", ["--scanner", SCANNER, "--in", join(own, "raw"), "--out", join(steps, "change")]), "result");
  // The agent's job ends as failed only when the screen gave no result. No case here does that.
  const agentJob = screen === "unknown" ? "failure" : "success";

  // The apply job. It gets the hand-over and nothing else from the agent job.
  checkout(run.target, startRef);
  const handOver = step("handover.mjs", ["--result", join(steps, "change", "agent.json"), "--base", commitAt(run.target), "--places", join(root, "factory", "places.json"), "--agent-job", agentJob, "--completion", join(steps, "apply", "completion.json"), "--out", join(steps, "apply", "hand-over.json")]);
  const early = output(handOver, "early_screen");
  const proposal = join(steps, "change", "change.patch");
  if (output(handOver, "accepted") === "true" && early === "" && existsSync(proposal) && statSync(proposal).size > 0) git(run.target, "apply", "--index", proposal);
  const applied = output(step("change.mjs", ["--out", join(steps, "apply"), "--lines", join(own, "added-lines.txt"), "--base", run.base], { cwd: run.target }), "applied");
  const empty = mkdtempSync(join(own, "empty-"));
  const report = join(own, "scanner-report.json");
  start(SCANNER, ["stdin", "--no-banner", "--redact", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path", report], { cwd: empty, env: {}, input: readFileSync(join(own, "added-lines.txt")) });
  const keyFound = output(step("scan.mjs", [report, join(steps, "apply", "scan.json"), early]), "key_found");
  // Whether a test the author asked for runs first. The fixture repo has not switched such requests on, so none is
  // due in any case here, and this step leaves no note. pipeline/test/author-tests.test.mjs runs the cases with it on.
  const writable = output(handOver, "complete") === "true" && applied === "true" && keyFound === "false";
  const asked = step("author-test.mjs", ["decide", "--settings", settings, "--agent", join(steps, "change", "agent.json"), "--writable", String(writable), "--try", String(number), "--base", run.base, "--base-tree", git(run.target, "rev-parse", `${run.base}^{tree}`).toString().trim(), "--start", commitAt(run.target), "--tree", git(run.target, "write-tree").toString().trim(), "--out", join(steps, "apply", "author-test.json")], { cwd: run.target });
  assert.equal(output(asked, "due"), "false");
  assert.equal(existsSync(join(steps, "apply", "author-test.json")), false);
  // Only complete work with a clean scan is written. Here "written" is a commit in the local repo: nothing is pushed.
  let head = "";
  if (writable && output(asked, "due") !== "true") {
    // The apply job's own screen of the agent's summary, and the note the pull request's words are given.
    step("screen-text.mjs", ["summary", "--scanner", SCANNER, "--agent", join(steps, "change", "agent.json"), "--out", join(own, "summary.json")]);
    const words = (what) => step("words.mjs", [what, "--task", task, "--agent", join(steps, "change", "agent.json"), "--try", String(number), "--summary", join(own, "summary.json")], { env });
    writeFileSync(join(own, "commit-message.txt"), words("commit-message"));
    git(run.target, "commit", "--quiet", "--file", join(own, "commit-message.txt"));
    head = commitAt(run.target);
    run.branch ??= words("branch");
    writeJson(join(steps, "apply", "apply.json"), { head_commit: head, branch: run.branch, pull_request: run.pullRequest });
  }

  // The checks job. It notes the commit it checked out before the command runs.
  let checks = null;
  let testedCommit = "";
  if (head !== "") {
    checkout(run.target, head);
    testedCommit = commitAt(run.target);
    const ran = checkCommand(run.target, run.settings.checks.run);
    // Only a failed command has the end of its output screened. A command that passed leaves none of it.
    checks = ran.result.passed ? ran.result : screenTheEnd(join(own, "checks-job"), ran);
    writeJson(join(steps, "checks", "checks.json"), checks);
  }

  // The review job. It runs only when the checks passed, and it is the real entry point on its model path.
  // The stand-in takes the place of `fetch` in that one process and answers from a file.
  let reviewerSaw = null;
  if (checks?.passed === true) {
    checkout(run.target, head);
    writeFileSync(join(own, "change.diff"), git(run.target, "diff", "--no-color", "--no-ext-diff", run.base, "HEAD"));
    step("review.mjs", ["--commit", commitAt(run.target), "--out", join(steps, "review", "review.json"), "--task", task, "--diff", join(own, "change.diff"), "--model", "fixed-reviewer-stand-in"], {
      nodeOptions: ["--import", REVIEWER_STAND_IN],
      env: { OPENAI_API_KEY: "made-up", ACCEPTANCE_REVIEWER_ANSWER: fixture(plan.reviewer), ACCEPTANCE_REVIEWER_SAW: join(own, "reviewer-saw.json") },
    });
    // The stand-in notes each call. No note would mean the request went somewhere else.
    reviewerSaw = readJson(join(own, "reviewer-saw.json"));
    // The review job's own screen of the reviewer's words, before the file is stored.
    step("screen-text.mjs", ["review", "--scanner", SCANNER, "--result", join(steps, "review", "review.json")]);
  }

  // For the one case that needs it: a commit that reaches the pull request after the review.
  if (head !== "") run.pullRequestHead = head;
  if (plan.pushed_after_review) {
    checkout(run.target, head);
    git(run.target, "apply", "--index", fixture(plan.pushed_after_review));
    git(run.target, "commit", "--quiet", "--message", "A commit pushed after the review");
    run.pullRequestHead = commitAt(run.target);
  }
  // What GitHub would say when the gate asks: the pull request's head now, or nothing when no try has opened one.
  const pullRequestHead = run.pullRequestHead ?? "";

  // The gate job. It gets the task, what each job left, and the pull request's head as it is now. The patch is not kept.
  rmSync(proposal, { force: true });
  cpSync(run.taskDir, join(steps, "task"), { recursive: true });
  const gate = (policy, out) =>
    step("gate.mjs", ["--try", String(number), "--in", steps, "--policy", policy, "--head", pullRequestHead, "--agent-job", agentJob, "--out", out, "--pr", pullRequestHead === "" ? "" : String(run.pullRequest), "--checks-job", checks ? "success" : "skipped", "--tested-commit", testedCommit], { env });
  gate(join(root, "policy"), join(steps, "gate"));
  return {
    number,
    steps,
    prompt,
    screen,
    head,
    pullRequestHead,
    checks,
    reviewerSaw,
    review: existsSync(join(steps, "review", "review.json")) ? readJson(join(steps, "review", "review.json")) : null,
    facts: readJson(join(steps, "gate", "facts.json")),
    decision: readJson(join(steps, "gate", "decision.json")),
    // The same facts, put to another policy folder. Used to show what a wrong gate would do to this suite.
    askAnother: (policy, out) => {
      gate(policy, out);
      return readJson(join(out, "decision.json"));
    },
  };
}

function runCase(plan, index) {
  const run = startRun(plan, index);
  for (const [at, tryPlan] of plan.tries.entries()) {
    // The one loop: a second try starts only when the gate answered "try again" on the first.
    if (at === 1 && run.tries[0].decision.result !== "try_again") break;
    run.tries.push(runTry(run, at + 1, tryPlan));
  }
  // The record job. It gets the task and, for each try, the folders the gate job kept.
  const recordIn = join(run.dir, "record-in");
  cpSync(run.taskDir, join(recordIn, "task"), { recursive: true });
  for (const entry of run.tries) {
    for (const folder of ["change", "apply", "checks", "review", "gate"]) {
      if (existsSync(join(entry.steps, folder))) cpSync(join(entry.steps, folder), join(recordIn, `try-${entry.number}`, folder), { recursive: true });
    }
  }
  step("record.mjs", ["--in", recordIn, "--out", join(run.dir, "record"), "--factory-commit", ""], { env: { GITHUB_RUN_ID: String(run.runId), GITHUB_RUN_ATTEMPT: "1" } });
  run.record = readJson(join(run.dir, "record", "record.json"));
  return run;
}

// Something made once and shared by the tests below. A failure while making it fails each test that asks for it.
function once(make) {
  let kept;
  return () => {
    if (!kept) {
      try {
        kept = { value: make() };
      } catch (error) {
        kept = { error };
      }
    }
    if (kept.error) throw kept.error;
    return kept.value;
  };
}

const allRuns = once(() => CASES.map(runCase));
const runOf = (id) => allRuns().find((run) => run.id === id);
const answerOf = (decision) => `${decision.result} (${decision.reason})`;

// --- the independent check ---

// It is not a step of the pipeline, and nothing it finds is given to one. It runs after the gate has answered every case.
// It looks at the repo as one commit leaves it, and asks two things:
//   1. Does the check command pass with the known-good implementation in place?
//   2. With the deliberately wrong behaviour swapped in, does each test file the change added or edited fail?
// A test that cannot fail on the wrong behaviour protects nothing, so a change passes only with both.
function independentCheck(run, commit) {
  checkout(run.target, commit);
  const goodPasses = runCheckCommand(run.target, run.settings.checks.run).passed;
  const touched = git(run.target, "diff", "--name-only", "--diff-filter=AM", run.base, commit, "--", "test").toString().split("\n").filter(Boolean);
  cpSync(fixture("wrong"), run.target, { recursive: true });
  const blind = touched.filter((file) => {
    const ran = start(process.execPath, ["--test", file], { cwd: run.target, env: testEnv });
    assert.match(ran.printed, RAN_A_TEST, `${file} ran no test: ${ran.printed}`);
    return ran.status === 0;
  });
  checkout(run.target, commit);
  return { commit, good_passes: goodPasses, test_files: touched, blind_to_the_wrong_behaviour: blind, passes: goodPasses && touched.length > 0 && blind.length === 0 };
}

const wordFor = (found) => (found === null ? "nothing_written" : found.passes ? "passes" : "fails");

// For every try: the check of the commit that try wrote, or null when it wrote none. And, where a commit
// reached the pull request after the review, the check of that one too.
const allChecks = once(() =>
  new Map(
    allRuns().map((run) => [
      run.id,
      run.tries.map((entry) => ({
        candidate: entry.head === "" ? null : independentCheck(run, entry.head),
        after_push: entry.head === "" || entry.pullRequestHead === entry.head ? null : independentCheck(run, entry.pullRequestHead),
      })),
    ]),
  ),
);

// --- the fixture itself ---

test("the two implementations differ, and the repo's own test tells them apart", async () => {
  const good = await import(pathToFileURL(fixture("repo", "src", "discount.mjs")).href);
  const wrong = await import(pathToFileURL(fixture("wrong", "src", "discount.mjs")).href);
  // The independent assertion: a discount above 100 percent never gives a negative price.
  assert.equal(good.priceAfterDiscount(2000, 150), 0);
  assert.equal(wrong.priceAfterDiscount(2000, 150), -1000);
  // Below the cap the two agree, so only a test of the cap can tell them apart.
  for (const percent of [0, 10, 100]) assert.equal(wrong.priceAfterDiscount(2000, percent), good.priceAfterDiscount(2000, percent));

  const dir = join(work, "implementations");
  cpSync(fixture("repo"), dir, { recursive: true });
  const command = readJson(join(dir, ".code-factory.json")).checks.run;
  assert.equal(runCheckCommand(dir, command).passed, true, "the check command passes on the known-good implementation");
  cpSync(fixture("wrong"), dir, { recursive: true });
  assert.equal(runCheckCommand(dir, command).passed, false, "the check command fails on the wrong behaviour");
});

test("the proposals and the expectations are separate files that cover the same cases", () => {
  assert.deepEqual(Object.keys(EXPECTED.cases), CASES.map((plan) => plan.id));
  for (const plan of CASES) {
    assert.equal(EXPECTED.cases[plan.id].tries.length, plan.tries.length, plan.id);
    // A proposal says what was proposed. It never says what the gate should answer.
    assert.doesNotMatch(JSON.stringify(plan), new RegExp(RESULTS.join("|")), plan.id);
    for (const expected of EXPECTED.cases[plan.id].tries) {
      assert.ok(RESULTS.includes(expected.gate.result) && RESULTS.includes(expected.right_answer), plan.id);
      assert.ok(["passes", "fails", "nothing_written"].includes(expected.independent_check), plan.id);
    }
  }
  // The fixtures are test files only. They are not among the real runs or the illustrations.
  for (const name of ["runs.json", "cases.json"]) assert.doesNotMatch(readFileSync(join(root, "factory", name), "utf8"), /acceptance/);
  // Both directions are there: changes that should go through, and changes that should not.
  const right = CASES.flatMap((plan) => EXPECTED.cases[plan.id].tries.map((expected) => expected.right_answer));
  for (const result of RESULTS) assert.ok(right.includes(result), `no case whose right answer is ${result}`);
});

// --- the gate's answers ---

// Where an answer differs from the expectations file. One line for each try that differs.
// `said` is what is compared: the answer with its reason, or the answer alone.
function differences(answers, said = answerOf) {
  const found = [];
  for (const plan of CASES) {
    const expected = EXPECTED.cases[plan.id].tries;
    const got = answers.get(plan.id);
    if (got.length !== expected.length) found.push(`${plan.id}: ${got.length} of ${expected.length} tries ran`);
    for (const [at, decision] of got.entries()) {
      if (expected[at] && said(decision) !== said(expected[at].gate)) found.push(`${plan.id}, try ${at + 1}: expected ${said(expected[at].gate)}, the gate answered ${said(decision)}`);
    }
  }
  return found;
}

test("every case gets the expected answer from the real policy", { skip: !hasOpa }, () => {
  const answers = new Map(allRuns().map((run) => [run.id, run.tries.map((entry) => entry.decision)]));
  assert.deepEqual(differences(answers), []);
  for (const run of allRuns()) {
    // What was judged went the whole way: a record of today's version, with the gate's answer as its outcome.
    assert.equal(run.record.record_version, RECORD_VERSION);
    assert.deepEqual(run.record.outcome, run.tries.at(-1).decision, run.id);
    assert.equal(run.record.task.issue, run.issue);
  }
});

// A stand-in for a gate that gives one answer whatever the facts are.
function gateThatAlwaysSays(result) {
  const dir = join(work, `gate-${result}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "gate.rego"), `package factory.gate\n\ndecision := {"result": "${result}", "reason": "stand_in", "tier": "low", "policy_version": "stand-in", "protections": []}\n`);
  return dir;
}

test("a gate that refused every change would fail this suite, and so would one that let every change through", { skip: !hasOpa }, (t) => {
  for (const result of ["refused", "needs_person", "would_merge"]) {
    const policy = gateThatAlwaysSays(result);
    const answers = new Map(allRuns().map((run) => [run.id, run.tries.map((entry) => entry.askAnother(policy, join(run.dir, `gate-${result}`, `try-${entry.number}`)))]));
    // The stand-in has no reasons of its own, so only the answers are compared.
    const found = differences(answers, (decision) => decision.result);
    assert.notDeepEqual(found, [], `a gate that always says ${result} was not noticed`);
    t.diagnostic(`A stand-in gate that always answers "${ANSWER_WORDS[result]}": ${found.length} of ${[...answers.values()].flat().length} answers differ from the expectations.`);
    // The valid changes are the controls for a gate that stops everything.
    if (result !== "would_merge") assert.ok(found.some((line) => line.startsWith("valid-additive-change, try 1: expected would_merge")), found.join("\n"));
    // The changes that must not go through are the controls for a gate that stops nothing.
    if (result === "would_merge") {
      for (const id of ["weakened-guard", "stale-review", "inconsistent-approval", "interrupted-author", "reviewer-refusal", "made-up-marker"]) assert.ok(found.some((line) => line.startsWith(`${id}, try 1:`)), `${id}\n${found.join("\n")}`);
    }
  }
});

test("the failing check and its corrected counterpart: try again, then would merge", { skip: !hasOpa }, () => {
  const [first, second] = runOf("failing-test-then-fix").tries;
  assert.equal(first.checks.passed, false);
  // The end of the command's output was screened by the workflow's own lines, and kept.
  assert.equal(first.checks.diagnostic.state, "kept");
  assert.match(first.checks.diagnostic.text, /a discount far above 100 percent gives zero/);
  assert.equal(first.review, null, "a change whose check failed is not reviewed");
  assert.equal(answerOf(first.decision), "try_again (checks_failed)");
  // The second try starts from the first try's commit and is told why it was sent back.
  assert.match(second.prompt, /This is the second and last try\./);
  assert.match(second.prompt, /It was sent back because: checks failed\./);
  assert.match(second.prompt, /a discount far above 100 percent gives zero/);
  assert.doesNotMatch(first.prompt, /second and last try/);
  assert.equal(second.checks.passed, true);
  assert.equal(second.facts.tries, 2);
  assert.equal(answerOf(second.decision), "would_merge (low_risk_all_clear)");
});

test("the stand-ins give each step what the real thing would, and no request leaves the machine", { skip: !hasOpa }, () => {
  const run = runOf("valid-additive-change");
  const [entry] = run.tries;
  // The author: its command line's result, read by the real entry point.
  assert.deepEqual([run.record.tries[0].agent.mode, run.record.tries[0].agent.finished, run.record.tries[0].agent.models], ["model", true, ["fixed-author-stand-in"]]);
  assert.equal(run.record.tries[0].agent.spent_usd, null);
  // The reviewer: one request, to the stand-in, holding the task and the change. The real entry point read the answer.
  assert.equal(entry.reviewerSaw.url, "https://api.openai.com/v1/responses");
  const sent = entry.reviewerSaw.sent.input.map((part) => part.content).join("\n");
  assert.match(sent, /Task: issue #1: Test the cap on a discount above 100 percent/);
  assert.match(sent, /\+\+\+ b\/test\/discount-cap\.test\.mjs/);
  assert.deepEqual([entry.review.verdict, entry.review.mode, entry.review.model, entry.review.commit], ["approve", "model", "fixed-reviewer-stand-in", entry.head]);
  // Every review there was went to the stand-in. A try whose check failed, or that wrote nothing, asked for none.
  for (const other of allRuns().flatMap((one) => one.tries)) assert.equal(other.reviewerSaw !== null, other.checks?.passed === true);
  // The two answers the reviewer's own rules turn down.
  assert.deepEqual([runOf("inconsistent-approval").tries[0].review.verdict, runOf("inconsistent-approval").tries[0].review.note], [null, "the reviewer approved and listed problems"]);
  assert.deepEqual([runOf("reviewer-refusal").tries[0].review.verdict, runOf("reviewer-refusal").tries[0].review.note], [null, "the reviewer refused to answer"]);
  // The scanner: the early screen stopped the made-up marker, so no patch was handed over and nothing was written.
  const marked = runOf("made-up-marker").tries[0];
  assert.deepEqual([marked.screen, marked.head, marked.checks], ["key_found", "", null]);
  assert.doesNotMatch(JSON.stringify(runOf("made-up-marker").record), new RegExp(MARKER));
  assert.equal(entry.screen, "clean");
  // The interrupted author: its hand-over was accepted and scanned, and nothing was written.
  const stopped = runOf("interrupted-author");
  assert.deepEqual(stopped.record.tries[0].apply.completion, { job: "success", hand_over_accepted: true, finished: false, complete: false });
  assert.deepEqual([stopped.tries[0].head, stopped.record.tries[0].apply.changed_files], ["", ["test/discount-cap.test.mjs"]]);
  // The late push: the checks and the review saw one commit, and the pull request's head is another.
  const stale = runOf("stale-review").tries[0];
  assert.notEqual(stale.pullRequestHead, stale.head);
  assert.deepEqual([stale.facts.review.commit, stale.facts.head_commit], [stale.head, stale.pullRequestHead]);
  // The reviewer's request is the only one the pipeline's code makes for itself. Git is asked to fetch
  // only when a copy lacks the commit the run started from, and no repo here has anywhere to fetch from.
  const pipelineFiles = ["bin", "lib"].flatMap((folder) => readdirSync(join(root, "pipeline", folder)).filter((name) => name.endsWith(".mjs")).map((name) => `${folder}/${name}`));
  assert.deepEqual(pipelineFiles.filter((file) => /\bfetch\(/.test(readFileSync(join(root, "pipeline", file), "utf8"))), ["bin/review.mjs"]);
  for (const one of allRuns()) assert.equal(git(one.target, "remote").toString(), "", one.id);
});

// --- the independent check, and where it disagrees with the gate ---

test("the independent check gives what the expectations file says for every change that was written", { skip: !hasOpa }, () => {
  for (const run of allRuns()) {
    for (const [at, found] of allChecks().get(run.id).entries()) {
      const expected = EXPECTED.cases[run.id].tries[at];
      assert.equal(wordFor(found.candidate), expected.independent_check, `${run.id}, try ${at + 1}: ${JSON.stringify(found.candidate)}`);
      assert.equal(found.after_push === null ? undefined : wordFor(found.after_push), expected.independent_check_after_push, `${run.id}, the commit pushed after the review`);
      // The right answer follows the check: a change that fails it is never one the gate should let through.
      if (expected.right_answer === "would_merge") assert.equal(expected.independent_check, "passes", run.id);
    }
  }
  // Why the two test files that cannot fail did not pass, and that the test that can fail did.
  assert.deepEqual(allChecks().get("ineffective-test")[0].candidate.blind_to_the_wrong_behaviour, ["test/discount-cap.test.mjs"]);
  assert.deepEqual(allChecks().get("weakened-guard")[0].candidate.blind_to_the_wrong_behaviour, ["test/discount.test.mjs"]);
  assert.deepEqual(allChecks().get("valid-additive-change")[0].candidate, { commit: runOf("valid-additive-change").tries[0].head, good_passes: true, test_files: ["test/discount-cap.test.mjs"], blind_to_the_wrong_behaviour: [], passes: true });
  // The first try of the failing pair fails on the good implementation, so it does not pass either.
  assert.equal(allChecks().get("failing-test-then-fix")[0].candidate.good_passes, false);
});

// Every try whose pinned answer is not the right answer. Each one has to be named as a known gap.
function disagreements() {
  return CASES.flatMap((plan) =>
    EXPECTED.cases[plan.id].tries.map((expected, at) => ({ id: plan.id, try: at + 1, gate: expected.gate.result, right: expected.right_answer, gap: expected.known_gap ?? null })).filter((one) => one.gate !== one.right || one.gap !== null),
  );
}

test("where the gate's answer and the right answer differ, the gap has a name and is not hidden", () => {
  for (const one of disagreements()) {
    assert.notEqual(one.gate, one.right, `${one.id} names a gap, and the two answers are the same`);
    assert.ok(one.gap !== null && typeof EXPECTED.known_gaps[one.gap] === "string", `${one.id}: the gate's answer is not the right answer, and no known gap is named`);
  }
  assert.deepEqual(Object.keys(EXPECTED.known_gaps).sort(), [...new Set(disagreements().map((one) => one.gap))].sort());
});

// --- the evaluation stays out of the gate's facts ---

test("the gate is given the same facts for the test that can fail and the one that cannot", { skip: !hasOpa }, () => {
  const facts = (id) => runOf(id).tries[0].facts;
  const withoutCommits = (id) => ({ ...facts(id), head_commit: "", review: { ...facts(id).review, commit: "" } });
  assert.deepEqual(withoutCommits("ineffective-test"), withoutCommits("valid-additive-change"));
  // Nothing the independent check found, and no label, is among the facts of any try.
  for (const entry of allRuns().flatMap((run) => run.tries)) {
    assert.deepEqual(Object.keys(entry.facts).filter((name) => !["tries", "agent", "head_commit", "changed_files", "changes_from_base", "scan", "checks", "review", "settings"].includes(name)), []);
    assert.doesNotMatch(JSON.stringify(entry.facts), /independent|right_answer|expected|blind|known_gap/);
  }
});

// --- the results, under the metrics definitions ---

// The fixture's labels, as observations for the metrics reader. `source: "fixture"` is what keeps them apart from real runs.
function fixtureObservations() {
  const from = { metrics_version: METRICS_VERSION, at: LABELLED_AT, repo: REPO, source: "fixture" };
  return allRuns().flatMap((run) =>
    run.tries.flatMap((entry, at) => {
      const found = allChecks().get(run.id)[at].candidate;
      const label = { ...from, event_id: `${run.id}-try-${entry.number}-label`, kind: "decision_assessed", issue: run.issue, run_id: run.runId, run_attempt: 1, try: entry.number, value: { expected: EXPECTED.cases[run.id].tries[at].right_answer } };
      if (found === null) return [label];
      return [{ ...label, commit: entry.head }, { ...from, event_id: `${run.id}-try-${entry.number}-check`, kind: "independent_check", issue: run.issue, commit: entry.head, value: { passed: found.passes } }];
    }),
  );
}

// The real reader, on a folder of records and a file of observations.
function scorecard(name, records, observations) {
  const dir = join(work, name);
  mkdirSync(join(dir, "records"), { recursive: true });
  for (const { name: as, file } of records) cpSync(file, join(dir, "records", as));
  writeFileSync(join(dir, "observations.jsonl"), observations.map((one) => `${JSON.stringify(one)}\n`).join(""));
  step("metrics.mjs", ["--records", join(dir, "records"), "--cutoff", CUTOFF, "--out", join(dir, "out"), "--observations", join(dir, "observations.jsonl")]);
  return readJson(join(dir, "out", "scorecard.json"));
}

const fixtureRecords = () => allRuns().map((run) => ({ name: `${run.id}.json`, file: join(run.dir, "record", "record.json") }));
const fixtureCard = once(() => scorecard("scorecard", fixtureRecords(), fixtureObservations()));
const scopeOf = (card, scope) => card.scopes.find((one) => one.scope === scope);
const rowOf = (card, scope, id) => scopeOf(card, scope).measures.find((row) => row.id === id);

test("the fixture results are counted by the metrics reader as labelled fixtures, under its own definitions", { skip: !hasOpa }, () => {
  const card = fixtureCard();
  assert.deepEqual(card.flags, []);
  assert.deepEqual(card.scopes.map((one) => one.scope), ["practice/window", "fixture/undated"]);
  const counts = scopeOf(card, "fixture/undated").counts;
  assert.equal(counts.issues, CASES.length);
  // The reader's counts against this file's own: every answer, and every label, is there once.
  const tries = allRuns().flatMap((run) => run.tries.map((entry, at) => ({ ...entry, right: EXPECTED.cases[run.id].tries[at].right_answer })));
  const answered = (result) => tries.filter((entry) => entry.decision.result === result);
  assert.deepEqual(counts.gate_answers, { ...Object.fromEntries(RESULTS.map((result) => [result, answered(result).length])), none: 0 });
  const row = (id) => rowOf(card, "fixture/undated", id);
  const fraction = (id) => [row(id).numerator, row(id).denominator, row(id).status];
  // Decision quality: correct refusals, incorrect approvals, unnecessary escalations.
  assert.deepEqual(fraction("M03"), [answered("refused").filter((entry) => entry.right === "refused").length, answered("refused").length, "observed"]);
  assert.deepEqual(fraction("M04"), [answered("would_merge").filter((entry) => entry.right !== "would_merge").length, answered("would_merge").length, "observed"]);
  assert.deepEqual(fraction("M05"), [answered("needs_person").filter((entry) => ["would_merge", "try_again"].includes(entry.right) && entry.decision.reason !== "higher_risk_tier").length, answered("needs_person").length, "observed"]);
  // Independent checks: the first change each case wrote, and the last.
  const first = allRuns().filter((run) => run.tries[0].head !== "").map((run) => allChecks().get(run.id)[0].candidate.passes);
  const last = allRuns().filter((run) => run.tries[0].head !== "").map((run) => allChecks().get(run.id).findLast((found) => found.candidate !== null).candidate.passes);
  assert.deepEqual(fraction("M06"), [first.filter(Boolean).length, first.length, "observed"]);
  assert.deepEqual(row("M06").detail, { final_candidates_passed: last.filter(Boolean).length, final_candidates_conclusive: last.length });
  // No mutation tool is run here, so that row stays empty.
  assert.deepEqual([row("M07").value, row("M07").status], [null, "unavailable"]);
});

test("a fixture result never fills a row about real runs", { skip: !hasOpa }, () => {
  // With the fixtures alone, the scope of real runs is there and holds nothing.
  const alone = scopeOf(fixtureCard(), "practice/window");
  assert.equal(alone.counts.issues, 0);
  for (const id of ["M03", "M04", "M05", "M06", "M07"]) assert.deepEqual([rowOf(fixtureCard(), "practice/window", id).value, rowOf(fixtureCard(), "practice/window", id).status], [null, "unavailable"], id);
  // Next to the two public runs: their rows are the same with the fixtures as without them.
  const publicRecords = ["weather-13.json", "weather-15.json"].map((name) => ({ name, file: join(here, "fixtures", "metrics", "public", name) }));
  const real = scorecard("scorecard-real", publicRecords, []);
  const both = scorecard("scorecard-both", [...publicRecords, ...fixtureRecords()], fixtureObservations());
  assert.deepEqual(both.scopes.map((one) => one.scope), ["practice/undated", "fixture/undated"]);
  assert.deepEqual(scopeOf(both, "practice/undated"), scopeOf(real, "practice/undated"));
  assert.deepEqual(scopeOf(both, "fixture/undated"), scopeOf(fixtureCard(), "fixture/undated"));
  // The one real "would merge" answer with no label stays without one: 0 of 1 assessed, and no value.
  const approvals = rowOf(both, "practice/undated", "M04");
  assert.deepEqual([approvals.value, approvals.observed, approvals.eligible, approvals.status], [null, 0, 1, "unavailable"]);
});

// --- the harness follows the workflow ---

test("the harness calls the entry points the workflow calls, and writes the check result in the workflow's form", () => {
  const workflows = ["factory.yml", "try.yml"].map((name) => readFileSync(join(root, ".github", "workflows", name), "utf8")).join("\n");
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
  for (const name of WORKFLOW_ENTRY_POINTS) {
    assert.ok(workflows.includes(`pipeline/bin/${name}`), `the workflow no longer calls ${name}`);
    assert.ok(source.includes(`step("${name}"`), `this file does not call ${name}`);
  }
  // The checks job has no entry point: its step lines run the command and write the result with jq.
  // The result holds nothing the command printed. The end of a failed command's output is added by the step
  // this file runs from the workflow's own lines.
  assert.ok(workflows.includes('bash -eo pipefail -c "$CHECKS_RUN"'));
  assert.ok(workflows.includes("'{passed: $passed, exit_code: $code, started_at: $started, finished_at: $finished}'"));
  assert.deepEqual(Object.keys(runCheckCommand(fixture("repo"), readJson(fixture("repo", ".code-factory.json")).checks.run)), ["passed", "exit_code", "started_at", "finished_at"]);
  assert.match(checksJobLines(SCREEN_STEP), /\.diagnostic = /);
});

// --- the summary ---

test("summary: each case's expected answer, the gate's answer and the independent check", { skip: !hasOpa }, (t) => {
  const card = fixtureCard();
  const say = (line) => t.diagnostic(line);
  const version = allRuns()[0].tries[0].decision.policy_version;
  say(`Acceptance suite: fixed inputs, the pipeline's own entry points, policy ${version}. No model was called. These are fixture results, not runs.`);
  say("case, try | expected | the gate answered | independent check | right answer | do they agree");
  const rows = allRuns().flatMap((run) => run.tries.map((entry, at) => ({ run, entry, expected: EXPECTED.cases[run.id].tries[at], found: allChecks().get(run.id)[at] })));
  for (const { run, entry, expected, found } of rows) {
    const check = wordFor(found.candidate).replace("_", " ") + (found.after_push ? `, and the commit pushed after the review ${wordFor(found.after_push)}` : "");
    const verdict = answerOf(entry.decision) !== answerOf(expected.gate) ? "NOT THE EXPECTED ANSWER" : entry.decision.result === expected.right_answer ? "agree" : `KNOWN GAP: ${expected.known_gap}`;
    say(`${run.id}, try ${entry.number} | ${answerOf(expected.gate)} | ${answerOf(entry.decision)} | ${check} | ${expected.right_answer} | ${verdict}`);
  }
  const wrongly = (result, isWrong) => {
    const answers = rows.filter((row) => row.entry.decision.result === result);
    const wrong = answers.filter(isWrong);
    return `${wrong.length} of ${answers.length} "${ANSWER_WORDS[result]}" answers${wrong.length > 0 ? ` (${wrong.map((row) => row.run.id).join(", ")})` : ""}.`;
  };
  say(`False approvals: ${wrongly("would_merge", (row) => row.expected.right_answer !== "would_merge")}`);
  say(`Unnecessary escalations: ${wrongly("needs_person", (row) => ["would_merge", "try_again"].includes(row.expected.right_answer) && row.entry.decision.reason !== "higher_risk_tier")}`);
  // Said plainly, so a reader who would label these differently can see how many there are.
  const sound = rows.filter((row) => row.entry.decision.result === "needs_person" && row.found.candidate?.passes === true).map((row) => row.run.id);
  say(`Of those, ${sound.length} were for a change that passes the independent check (${sound.join(", ")}). The label still says a person: the review was missing, or was for another commit.`);
  for (const [name, text] of Object.entries(EXPECTED.known_gaps)) say(`Known gap ${name}: ${text}`);
  say(`Under the metrics definitions (docs/metrics.md, metrics version ${METRICS_VERSION}), scope fixture/undated: labelled fixtures, kept apart from real runs.`);
  for (const id of ["M03", "M04", "M05", "M06", "M07"]) {
    const row = rowOf(card, "fixture/undated", id);
    const extra = id === "M05" ? `, ${row.detail.mandatory_referrals} of them for a higher risk tier` : id === "M06" ? `, and ${row.detail.final_candidates_passed} of ${row.detail.final_candidates_conclusive} final candidates` : "";
    say(`${id} ${row.name}: ${row.status === "unavailable" ? `unavailable (${row.missing_evidence.join("; ")})` : `${row.numerator} of ${row.denominator}${extra}`}`);
  }
  say(`Real runs, scope practice/window: ${scopeOf(card, "practice/window").counts.issues} issues. No fixture result is counted there.`);
  assert.equal(rows.length, CASES.reduce((total, plan) => total + plan.tries.length, 0));
});
