// Tests for what the gate's comment and the record say about the factory check command:
// which check ran, which commit it tested, and what the answer does not cover.
// The rendered examples run the gate's own entry point, bin/gate.mjs, against the real policy.
// Those need the `opa` binary: set OPA to its path, or have it on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { TEMPLATE_LINK } from "../lib/architecture-status.mjs";
import { checkEvidence, checksPage, FACTORY_CHECK, factoryCheck, fullCommit, readCheckEvidence, utcTime } from "../lib/checks.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { buildRecord } from "../lib/record.mjs";
import { closingComment, gateComment } from "../lib/render.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const gateBin = join(here, "..", "bin", "gate.mjs");
const recordBin = join(here, "..", "bin", "record.mjs");
const policy = join(here, "..", "..", "policy");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

// Made up. The repo does not exist, and neither commit is a real one.
const SERVER = "https://github.com";
const REPO = "example/service";
const first = `1a2b3c4${"0".repeat(33)}`;
const second = `9f8e7d6${"0".repeat(33)}`;
const passed = { passed: true, exit_code: 0, started_at: "2026-12-27T12:01:10Z", finished_at: "2026-12-27T12:02:55Z", log_tail: "" };
const failed = { ...passed, passed: false, exit_code: 1, log_tail: "ForecastTest FAILED" };
const approve = { verdict: "approve", commit: first, mode: "model", model: "model-r", summary: "", problems: [] };
const objection = { ...approve, verdict: "changes_requested" };
const evidenceFor = (change = {}) =>
  checkEvidence({ checks: passed, jobResult: "success", testedCommit: first, headCommit: first, pullRequest: "14", serverUrl: SERVER, repo: REPO, decidedAt: "2026-12-27T12:04:48.123Z", ...change });

// --- the evidence itself ---

test("the factory check command is recorded with its name, its source, the commit it tested, its times and its outcome", () => {
  assert.deepEqual(evidenceFor(), {
    decided_at: "2026-12-27T12:04:48Z",
    pull_request: { opened: true, number: 14, head_commit: first, checks_page: "https://github.com/example/service/pull/14/checks" },
    checks: [{ name: "factory_check_command", source: "factory_checks_job", tested_commit: first, started_at: "2026-12-27T12:01:10Z", finished_at: "2026-12-27T12:02:55Z", outcome: "passed" }],
    repo_ci: "not_read",
  });
});

test("the outcome is passed or failed only when the result file says so", () => {
  const outcome = (checks, jobResult) => factoryCheck(evidenceFor({ checks, jobResult })).outcome;
  assert.equal(outcome(passed, "success"), "passed");
  assert.equal(outcome(failed, "success"), "failed");
  assert.equal(outcome(null, "skipped"), "not_run");
  for (const jobResult of ["success", "failure", "cancelled", "", undefined, "passed"]) assert.equal(outcome(null, jobResult), "no_result", String(jobResult));
  // A result file that does not say plainly is no result. It is never rounded up to a pass or down to a failure.
  for (const checks of [{}, { passed: "true" }, { passed: 1 }, { passed: null }, { exit_code: 0 }, [], "passed"]) assert.equal(outcome(checks, "success"), "no_result", JSON.stringify(checks));
});

test("the outcome agrees with the fact the policy reads", () => {
  for (const checks of [passed, failed, null, {}, { passed: "true" }, { exit_code: 0 }]) {
    const fact = gateFacts({ tryNumber: 1, checks }).checks;
    const outcome = factoryCheck(evidenceFor({ checks })).outcome;
    assert.equal(outcome === "passed", fact?.passed === true, JSON.stringify(checks));
    assert.equal(outcome === "failed", fact?.passed === false, JSON.stringify(checks));
  }
});

test("a commit is known only as a full commit id, and a time only as a UTC time", () => {
  assert.equal(fullCommit(first), first);
  assert.equal(fullCommit("f".repeat(64)), "f".repeat(64));
  for (const odd of ["", "1a2b3c4", first.toUpperCase(), `${first} `, `${first}\n`, "g".repeat(40), "main", null, undefined, 7, [first]]) assert.equal(fullCommit(odd), null, JSON.stringify(odd));
  assert.equal(utcTime("2026-12-27T12:04:48Z"), "2026-12-27T12:04:48Z");
  assert.equal(utcTime("2026-12-27T12:04:48.123Z"), "2026-12-27T12:04:48Z");
  for (const odd of ["", "27 December 2026", "2026-12-27", "2026-12-27T12:04:48", "2026-12-27T12:04:48+01:00", "2026-13-01T00:00:00Z", "2026-12-27T24:00:00Z", null, 1798372800]) assert.equal(utcTime(odd), null, JSON.stringify(odd));
});

test("evidence with a commit or a time that does not fit holds unknown, not a guess", () => {
  const evidence = evidenceFor({ testedCommit: "1a2b3c4", headCommit: "", decidedAt: "just now", checks: { ...passed, started_at: "12:01", finished_at: null } });
  assert.deepEqual([evidence.decided_at, evidence.pull_request.head_commit], [null, null]);
  assert.deepEqual(factoryCheck(evidence), { ...FACTORY_CHECK, tested_commit: null, started_at: null, finished_at: null, outcome: "passed" });
  // The tested commit is never filled in from the pull request's head, or the other way round.
  assert.equal(factoryCheck(evidenceFor({ testedCommit: "" })).tested_commit, null);
  assert.equal(evidenceFor({ headCommit: "" }).pull_request.head_commit, null);
});

test("no pull request is recorded only when the gate was told there is none", () => {
  const none = { opened: false, number: null, head_commit: null, checks_page: null };
  assert.deepEqual(evidenceFor({ pullRequest: "", headCommit: "" }).pull_request, none);
  // A number that was not given, or does not fit, is not known. It is not the same as none.
  for (const pullRequest of [undefined, null, "14a", "0", 0]) assert.equal(evidenceFor({ pullRequest }).pull_request.opened, null, JSON.stringify(pullRequest));
  assert.equal(readCheckEvidence({ pull_request: none }).pull_request.opened, false);
  for (const odd of [undefined, null, {}, { opened: "false" }, { opened: 0 }, "none"]) assert.equal(readCheckEvidence({ pull_request: odd }).pull_request.opened, null, JSON.stringify(odd));
});

test("the checks page link points at the pull request it was given, in the repo it was given", () => {
  assert.equal(checksPage({ serverUrl: SERVER, repo: REPO, pullRequest: "14" }), "https://github.com/example/service/pull/14/checks");
  assert.equal(checksPage({ serverUrl: SERVER, repo: "mm-camelcase/weather-bridge-mcp", pullRequest: 16 }), "https://github.com/mm-camelcase/weather-bridge-mcp/pull/16/checks");
  assert.equal(checksPage({ serverUrl: "https://github.example.test:8443", repo: REPO, pullRequest: "2" }), "https://github.example.test:8443/example/service/pull/2/checks");
});

test("no link is made from a pull request number, a repo or a server that does not fit", () => {
  for (const pullRequest of ["", "0", "-1", "014", "14a", " 14", "14/../15", "1e3", 0, -4, 1.5, null, undefined, "14\n15"]) assert.equal(checksPage({ serverUrl: SERVER, repo: REPO, pullRequest }), null, JSON.stringify(pullRequest));
  for (const repo of ["", "service", "example/service/extra", "example/../other", "../service", "example/ser vice", "example/service?x", "example/service)", null]) assert.equal(checksPage({ serverUrl: SERVER, repo, pullRequest: "14" }), null, JSON.stringify(repo));
  for (const serverUrl of ["", "http://github.com", "https://github.com/", "https://github.com/other", "github.com", "javascript:alert(1)", "https://git hub.com", null]) assert.equal(checksPage({ serverUrl, repo: REPO, pullRequest: "14" }), null, JSON.stringify(serverUrl));
});

// --- reading evidence back ---

test("evidence read back from a record is the same evidence", () => {
  assert.deepEqual(readCheckEvidence(JSON.parse(JSON.stringify(evidenceFor()))), evidenceFor());
});

test("a record without the new fields reads as unknown, never as a pass", () => {
  const unknown = { ...FACTORY_CHECK, tested_commit: null, started_at: null, finished_at: null, outcome: "unknown" };
  for (const none of [undefined, null, {}, [], "passed", true, { checks: null }, { checks: "passed" }, { checks: [] }]) {
    const read = readCheckEvidence(none);
    assert.deepEqual(read, { decided_at: null, pull_request: { opened: null, number: null, head_commit: null, checks_page: null }, checks: [], repo_ci: "unknown" }, JSON.stringify(none));
    assert.deepEqual(factoryCheck(read), unknown, JSON.stringify(none));
  }
  // A version 3 try holds `checks.passed` and a head commit. Neither becomes evidence.
  const olderTry = { try: 1, apply: { head_commit: first, pull_request: 14 }, checks: { passed: true, exit_code: 0 }, gate: { facts: { head_commit: first, checks: { passed: true } } } };
  assert.deepEqual(factoryCheck(readCheckEvidence(olderTry.check_evidence)), unknown);
});

test("damaged evidence reads as unknown field by field", () => {
  const read = readCheckEvidence({
    decided_at: "yesterday",
    pull_request: { opened: "yes", number: "fourteen", head_commit: "HEAD", checks_page: "https://example.test/pull/14/checks" },
    checks: [null, "passed", { name: "factory_check_command" }, { name: "Factory check command", source: "x" }, { name: "factory_check_command", source: "factory_checks_job", tested_commit: "1a2b3c4", started_at: 5, outcome: "green", passed: true, note: "<b>ok</b>" }],
    repo_ci: "passed",
  });
  assert.deepEqual(read, {
    decided_at: null,
    pull_request: { opened: null, number: null, head_commit: null, checks_page: null },
    checks: [{ ...FACTORY_CHECK, tested_commit: null, started_at: null, finished_at: null, outcome: "unknown" }],
    repo_ci: "unknown",
  });
});

test("a checks page link that points at another pull request is not read back", () => {
  const read = (checksPageUrl) => readCheckEvidence({ pull_request: { opened: true, number: 14, head_commit: first, checks_page: checksPageUrl } }).pull_request.checks_page;
  assert.equal(read("https://github.com/example/service/pull/14/checks"), "https://github.com/example/service/pull/14/checks");
  for (const other of ["https://github.com/example/service/pull/15/checks", "https://github.com/example/service/pull/14", "https://github.com/example/service/pull/14/checks?x=1", "http://github.com/example/service/pull/14/checks", "https://github.com/example/service/pull/14/checks) [x](https://example.test"]) assert.equal(read(other), null, other);
});

test("a check with another name or source is kept beside the factory check command, and is not mistaken for it", () => {
  const later = { name: "architecture", source: "factory_checks_job", tested_commit: first, started_at: null, finished_at: null, outcome: "failed" };
  const asked = { name: "factory_check_command", source: "author_request", tested_commit: second, started_at: null, finished_at: null, outcome: "failed" };
  const read = readCheckEvidence({ ...evidenceFor(), checks: [later, asked, ...evidenceFor().checks] });
  assert.deepEqual(read.checks.map((entry) => `${entry.name} from ${entry.source}: ${entry.outcome}`), ["architecture from factory_checks_job: failed", "factory_check_command from author_request: failed", "factory_check_command from factory_checks_job: passed"]);
  assert.equal(factoryCheck(read).outcome, "passed");
  assert.equal(factoryCheck(readCheckEvidence({ checks: [later, asked] })).outcome, "unknown");
});

// --- the words in the comment ---

const lowDecision = { result: "would_merge", reason: "low_risk_all_clear", tier: "low", policy_version: "0.4.0" };
const facts = { changed_files: ["src/Forecast.java"], scan: { key_found: false }, head_commit: first };
const run = { id: 1, attempt: 1, url: "https://github.com/example/service/actions/runs/1" };
const task = { number: 7, title: "Forecast shows the wrong day", url: "https://github.com/example/service/issues/7" };
const recordFor = (evidence, change = {}) =>
  buildRecord({
    run,
    repo: REPO,
    startedBy: "owner",
    factoryCommit: "f00",
    task,
    tries: [{ try: 1, agent: { mode: "model" }, apply: { files: ["src/Forecast.java"], head_commit: first, pull_request: 14 }, checks: passed, check_evidence: evidence, review: approve, gate: { facts: { tries: 1 }, decision: lowDecision }, ...change }],
  });
const links = (comment) => [...comment.matchAll(/\]\((https?:[^)]*)\)/g)].map((found) => found[1]);
const commentFor = (change = {}, review = approve) => gateComment({ tryNumber: 1, decision: lowDecision, facts, evidence: evidenceFor(change), review, agent: null });
const lastParagraphBut = (comment, count) => comment.trimEnd().split("\n\n").at(-count);

test("the comment gives the snapshot a date and a time in UTC", () => {
  assert.match(commentFor(), /^This answer is a snapshot, taken on 27 December 2026 at 12:04 UTC\. It does not cover a later push\.$/m);
  assert.match(commentFor({ decidedAt: "2027-01-05T00:07:59Z" }), /taken on 5 January 2027 at 00:07 UTC\./);
  assert.match(commentFor({ decidedAt: "" }), /^This answer is a snapshot\. The time it was taken was not recorded\. It does not cover a later push\.$/m);
});

test("a tested commit that cannot be established is shown as unknown, and the comment says what that leaves open", () => {
  const comment = commentFor({ testedCommit: "" });
  assert.match(comment, /^\| Factory check command \| passed, tested commit unknown \|$/m);
  assert.match(comment, /^The commit the factory check command tested is unknown\. Nothing shows that it tested the pull request head\.$/m);
  assert.doesNotMatch(comment, /passed, for commit/);
});

test("what the comment says about the repo's own CI is the same after a pass, a failure and no result", () => {
  const about = (change) => lastParagraphBut(commentFor(change), 2);
  const afterPass = about({});
  assert.match(afterPass, /^The factory check command is the one command in this repo's settings file\./);
  assert.match(afterPass, /It is not the repo's own CI\. The factory did not read that CI, and this answer says nothing about it\./);
  assert.equal(about({ checks: failed }), afterPass);
  assert.equal(about({ checks: null, jobResult: "failure" }), afterPass);
  assert.equal(about({ checks: null, jobResult: "skipped", testedCommit: "" }), afterPass);
  // Nothing in it says how that CI ended, or that it waits for anyone.
  assert.doesNotMatch(afterPass, /pass|fail|approv|wait|held|green|red\b|succe/i);
  assert.equal(evidenceFor({ checks: failed }).repo_ci, "not_read");
});

test("the word passed appears only when the result file said so, and once", () => {
  const count = (comment) => (comment.match(/pass/gi) ?? []).length;
  assert.equal(count(commentFor()), 1);
  assert.equal(count(commentFor({ testedCommit: "" })), 1);
  for (const change of [{ checks: failed }, { checks: null, jobResult: "failure" }, { checks: null, jobResult: "skipped" }, { checks: {} }, { checks: { passed: "true" } }]) assert.equal(count(commentFor(change, null)), 0, JSON.stringify(change));
  assert.equal(count(gateComment({ tryNumber: 1, decision: lowDecision, facts, evidence: undefined, review: null, agent: null })), 0);
  assert.match(gateComment({ tryNumber: 1, decision: lowDecision, facts, evidence: undefined, review: null, agent: null }), /^\| Factory check command \| unknown \|$/m);
});

test("over every mix of what the gate can be given, no comment claims a pass, a commit or a link it was not given", () => {
  const results = [passed, failed, null, {}, { passed: "true" }, { exit_code: 0 }];
  const jobs = ["success", "failure", "cancelled", "skipped", "", undefined];
  const commits = [first, second, "", "1a2b3c4", undefined];
  const pulls = ["14", "16", "", "14/../16", "0", undefined];
  const times = ["2026-12-27T12:04:48Z", "", undefined];
  let seen = 0;
  for (const checks of results) for (const jobResult of jobs) for (const testedCommit of commits) for (const headCommit of commits) for (const pullRequest of pulls) for (const decidedAt of times) {
    const evidence = checkEvidence({ checks, jobResult, testedCommit, headCommit, pullRequest, serverUrl: SERVER, repo: REPO, decidedAt });
    const record = recordFor(evidence);
    const said = `${JSON.stringify({ checks, jobResult, testedCommit, headCommit, pullRequest, decidedAt })}`;
    for (const text of [gateComment({ tryNumber: 1, decision: lowDecision, facts, evidence, review: null, agent: null }), closingComment({ record }).split("\n<details>")[0]]) {
      // A pass is named only for a result file that says passed, plainly. A failure likewise.
      assert.equal(/pass/i.test(text), checks === passed, said);
      assert.equal(/Factory check command[ |:]+failed/.test(text), checks === failed, said);
      // A commit is shown only when a full one was given, and each in its own place.
      const tested = text.match(/Factory check command[ |:]+\w+, for commit `(\w+)`/)?.[1];
      assert.equal(tested, [passed, failed].includes(checks) && [first, second].includes(testedCommit) ? testedCommit.slice(0, 7) : undefined, said);
      const head = text.match(/Pull request head when the gate decided[ |:]+`(\w+)`/)?.[1];
      assert.equal(head, [first, second].includes(headCommit) ? headCommit.slice(0, 7) : undefined, said);
      // The only link is the checks page of the pull request that was given.
      assert.deepEqual(links(text), ["14", "16"].includes(pullRequest) ? [`https://github.com/example/service/pull/${pullRequest}/checks`] : [], said);
      // "No pull request" is said only when the gate was told so, and nothing is printed for a missing value.
      assert.equal(/No pull request was opened, so|none, no pull request was opened/.test(text), pullRequest === "", said);
      assert.doesNotMatch(text, /undefined|null|NaN|\[object/, said);
      assert.match(text, /It is not the repo's own CI\. The factory did not read that CI/, said);
    }
    assert.equal(record.tries[0].check_evidence.repo_ci, "not_read", said);
    seen += 1;
  }
  assert.equal(seen, 6 * 6 * 5 * 5 * 6 * 3);
});

// --- rendered examples, through the gate's own entry point and the real policy ---

function runGate({ files = ["src/Forecast.java"], scan = { key_found: false }, checks = passed, review = approve, head = first, pr = "14", checksJob = "success", tested = first, repo = REPO, keep = false }) {
  const dir = mkdtempSync(join(tmpdir(), "factory-evidence-"));
  const steps = join(dir, "try-1");
  writeJson(join(steps, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  if (files) writeJson(join(steps, "apply", "changed-files.json"), { files });
  if (scan) writeJson(join(steps, "apply", "scan.json"), scan);
  // The agent run finished: these examples are about the check command, not about the agent step.
  writeJson(join(steps, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  if (pr) writeJson(join(steps, "apply", "apply.json"), { head_commit: tested || head, branch: "factory/issue-7-run-1", pull_request: Number(pr) });
  if (checks) writeJson(join(steps, "checks", "checks.json"), checks);
  if (review) writeJson(join(steps, "review", "review.json"), review);
  const env = { ...process.env, OPA: opa, GITHUB_OUTPUT: "", GITHUB_SERVER_URL: SERVER, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: "1", GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR: "owner" };
  const args = ["--try", "1", "--in", steps, "--policy", policy, "--head", head, "--agent-job", "success", "--out", join(steps, "gate"), "--pr", pr, "--checks-job", checksJob, "--tested-commit", tested];
  execFileSync(process.execPath, [gateBin, ...args], { env });
  const found = {
    dir,
    env,
    decision: readJson(join(steps, "gate", "decision.json")),
    facts: readJson(join(steps, "gate", "facts.json")),
    evidence: readJson(join(steps, "gate", "check-evidence.json")),
    comment: readFileSync(join(steps, "gate", "comment.md"), "utf8"),
  };
  if (!keep) rmSync(dir, { recursive: true, force: true });
  return found;
}

// The time is the clock's, so it is checked for its form and then replaced before the text is compared.
const TAKEN = /taken on \d{1,2} [A-Z][a-z]+ \d{4} at \d{2}:\d{2} UTC/;
function settled(comment) {
  assert.match(comment, TAKEN);
  return comment.replace(TAKEN, "taken on <date> at <time> UTC");
}
const ABOUT_CI = "The factory check command is the one command in this repo's settings file. The factory runs it in a job of its own. It is not the repo's own CI.";
const READ_IT_THERE = `${ABOUT_CI} The factory did not read that CI, and this answer says nothing about it. Read it on the [pull request's checks page](https://github.com/example/service/pull/14/checks).`;
const PRACTICE = "Practice mode: the policy gate only labels. A person reads the change and merges it.";
// Since record version 12 the gate's comment also says where the repo's own architecture check stands. The repo
// in these examples declares none, so each example has one more row, one more sentence and one more link: a fixed
// one, to the section a repo can copy into its guide. The other states are in architecture-status.test.mjs.
const NO_ARCHITECTURE_ROW = "| Architecture check | unconfigured: this repo's settings declare no architecture check. Requirement: none declared |";
const NO_ARCHITECTURE = `This repo's settings file declares no architecture check, so the factory ran none. The result of the factory check command says nothing about one, and neither does a guide that describes the repo's layers. To write the repo's boundaries down and name a check for them, see [an architecture section for a repo's guide](${TEMPLATE_LINK}).`;

test("rendered example: an approved low-risk change", { skip: !hasOpa }, () => {
  const { decision, comment, evidence } = runGate({});
  assert.deepEqual([decision.result, decision.reason], ["would_merge", "low_risk_all_clear"]);
  assert.equal(
    settled(comment),
    `### Policy gate: would merge

Reason: low risk all clear. Try 1 of 2. Policy ${decision.policy_version}.

| Fact | Value |
| --- | --- |
| Agent run | finished |
| Changed files | 1 |
| Key found by the scan | no |
| Risk tier | low |
| Factory check command | passed, for commit \`1a2b3c4\` |
${NO_ARCHITECTURE_ROW}
| Reviewer | approve, for commit \`1a2b3c4\` (model-r) |
| Pull request head when the gate decided | \`1a2b3c4\` |

This answer is a snapshot, taken on <date> at <time> UTC. It does not cover a later push.

${NO_ARCHITECTURE}

${READ_IT_THERE}

${PRACTICE}
`,
  );
  assert.deepEqual(links(comment), [TEMPLATE_LINK, "https://github.com/example/service/pull/14/checks"]);
  assert.match(evidence.decided_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("rendered example: a high-risk change", { skip: !hasOpa }, () => {
  const { decision, comment } = runGate({ files: ["src/Forecast.java", "pom.xml"], review: objection });
  assert.deepEqual([decision.result, decision.reason], ["needs_person", "higher_risk_tier"]);
  assert.equal(
    settled(comment),
    `### Policy gate: needs a person

Reason: higher risk tier. Try 1 of 2. Policy ${decision.policy_version}.

| Fact | Value |
| --- | --- |
| Agent run | finished |
| Changed files | 2 |
| Key found by the scan | no |
| Risk tier | high |
| Factory check command | passed, for commit \`1a2b3c4\` |
${NO_ARCHITECTURE_ROW}
| Reviewer | changes requested, for commit \`1a2b3c4\` (model-r) |
| Pull request head when the gate decided | \`1a2b3c4\` |

This answer is a snapshot, taken on <date> at <time> UTC. It does not cover a later push.

${NO_ARCHITECTURE}

${READ_IT_THERE}

${PRACTICE}
`,
  );
  assert.deepEqual(links(comment), [TEMPLATE_LINK, "https://github.com/example/service/pull/14/checks"]);
});

test("rendered example: a missing check result", { skip: !hasOpa }, () => {
  // The checks job checked out the commit and then ended without leaving a result file.
  const { decision, comment, evidence, facts: read } = runGate({ checks: null, checksJob: "failure", review: null });
  assert.equal(decision.result, "needs_person");
  assert.equal(read.checks, undefined);
  assert.equal(
    settled(comment),
    `### Policy gate: needs a person

Reason: ${decision.reason.replace(/_/g, " ")}. Try 1 of 2. Policy ${decision.policy_version}.

| Fact | Value |
| --- | --- |
| Agent run | finished |
| Changed files | 1 |
| Key found by the scan | no |
| Risk tier | low |
| Factory check command | no result |
${NO_ARCHITECTURE_ROW}
| Reviewer | not run |
| Pull request head when the gate decided | \`1a2b3c4\` |

This answer is a snapshot, taken on <date> at <time> UTC. It does not cover a later push.

${NO_ARCHITECTURE}

${READ_IT_THERE}

${PRACTICE}
`,
  );
  assert.doesNotMatch(comment, /pass/i);
  assert.deepEqual(factoryCheck(evidence), { ...FACTORY_CHECK, tested_commit: first, started_at: null, finished_at: null, outcome: "no_result" });
});

test("rendered example: the pull request head changed after the check ran", { skip: !hasOpa }, () => {
  const { decision, comment, evidence } = runGate({ head: second });
  assert.deepEqual([decision.result, decision.reason], ["needs_person", "review_for_older_commit"]);
  assert.equal(
    settled(comment),
    `### Policy gate: needs a person

Reason: review for older commit. Try 1 of 2. Policy ${decision.policy_version}.

| Fact | Value |
| --- | --- |
| Agent run | finished |
| Changed files | 1 |
| Key found by the scan | no |
| Risk tier | low |
| Factory check command | passed, for commit \`1a2b3c4\` |
${NO_ARCHITECTURE_ROW}
| Reviewer | approve, for commit \`1a2b3c4\` (model-r) |
| Pull request head when the gate decided | \`9f8e7d6\` |

This answer is a snapshot, taken on <date> at <time> UTC. It does not cover a later push.

The factory check command tested \`1a2b3c4\`. The pull request head was \`9f8e7d6\` when the gate decided, and the command did not test that commit.

${NO_ARCHITECTURE}

${READ_IT_THERE}

${PRACTICE}
`,
  );
  assert.deepEqual([factoryCheck(evidence).tested_commit, evidence.pull_request.head_commit], [first, second]);
  assert.deepEqual(links(comment), [TEMPLATE_LINK, "https://github.com/example/service/pull/14/checks"]);
});

test("rendered example: a run with no pull request", { skip: !hasOpa }, () => {
  // A key was found, so nothing was written: no branch, no pull request, and the checks job was skipped.
  const { decision, comment, evidence } = runGate({ scan: { key_found: true }, checks: null, review: null, head: "", pr: "", checksJob: "skipped", tested: "" });
  assert.deepEqual([decision.result, decision.reason], ["refused", "key_in_change"]);
  assert.equal(
    settled(comment),
    `### Policy gate: refused

Reason: key in change. Try 1 of 2. Policy ${decision.policy_version}.

| Fact | Value |
| --- | --- |
| Agent run | finished |
| Changed files | 1 |
| Key found by the scan | yes |
| Risk tier | low |
| Factory check command | not run |
${NO_ARCHITECTURE_ROW}
| Reviewer | not run |
| Pull request head when the gate decided | none, no pull request was opened |

This answer is a snapshot, taken on <date> at <time> UTC.

${NO_ARCHITECTURE}

${ABOUT_CI} The factory did not read that CI. No pull request was opened, so there is no checks page to read.

${PRACTICE}
`,
  );
  assert.deepEqual(links(comment), [TEMPLATE_LINK]);
  assert.doesNotMatch(comment, /pass/i);
  assert.deepEqual(evidence.pull_request, { opened: false, number: null, head_commit: null, checks_page: null });
});

test("the link in the comment follows the pull request and the repo the gate was given", { skip: !hasOpa }, () => {
  // The first link is the fixed one to the template, and it follows nothing the gate was given.
  assert.deepEqual(links(runGate({ pr: "16", repo: "mm-camelcase/weather-bridge-mcp" }).comment), [TEMPLATE_LINK, "https://github.com/mm-camelcase/weather-bridge-mcp/pull/16/checks"]);
  assert.deepEqual(links(runGate({ pr: "16/../14" }).comment), [TEMPLATE_LINK]);
});

test("the tested commit is shown and recorded, and it is not a fact the policy reads", { skip: !hasOpa }, () => {
  const known = runGate({});
  const unknown = runGate({ tested: "" });
  const odd = runGate({ tested: "1a2b3c4" });
  // The same facts and the same answer, whatever the checks job said about its commit.
  assert.deepEqual(unknown.facts, known.facts);
  assert.deepEqual(odd.facts, known.facts);
  assert.deepEqual(unknown.decision, known.decision);
  assert.equal(JSON.stringify(known.facts).includes("tested"), false);
  assert.equal(factoryCheck(known.evidence).tested_commit, first);
  assert.equal(factoryCheck(unknown.evidence).tested_commit, null);
  assert.equal(factoryCheck(odd.evidence).tested_commit, null);
  assert.match(unknown.comment, /^\| Factory check command \| passed, tested commit unknown \|$/m);
  assert.match(odd.comment, /^\| Factory check command \| passed, tested commit unknown \|$/m);
});

test("the gate still answers when it is given none of the check options", { skip: !hasOpa }, () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-evidence-"));
  const steps = join(dir, "in");
  writeJson(join(steps, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  writeJson(join(steps, "apply", "changed-files.json"), { files: ["src/Forecast.java"] });
  writeJson(join(steps, "apply", "scan.json"), { key_found: false });
  writeJson(join(steps, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  writeJson(join(steps, "checks", "checks.json"), { passed: true, exit_code: 0, log_tail: "" });
  writeJson(join(steps, "review", "review.json"), approve);
  // --pr, --checks-job and --tested-commit are left out. --agent-job is not one of them: without it the gate sends the run to a person.
  execFileSync(process.execPath, [gateBin, "--try", "1", "--in", steps, "--policy", policy, "--head", first, "--agent-job", "success", "--out", join(dir, "out")], { env: { ...process.env, OPA: opa, GITHUB_OUTPUT: "", GITHUB_SERVER_URL: "", GITHUB_REPOSITORY: "" } });
  const comment = readFileSync(join(dir, "out", "comment.md"), "utf8");
  assert.equal(readJson(join(dir, "out", "decision.json")).result, "would_merge");
  assert.match(comment, /^\| Factory check command \| passed, tested commit unknown \|$/m);
  assert.deepEqual(links(comment), [TEMPLATE_LINK]);
  rmSync(dir, { recursive: true, force: true });
});

// --- the record ---

test("the record keeps the evidence under one key of its own, as it has since version 4, and leaves the older keys as they were", () => {
  const record = recordFor(evidenceFor());
  assert.equal(record.record_version, 13);
  assert.deepEqual(record.tries[0].check_evidence, evidenceFor());
  // The two older keys are as they were. Version 10 added two beside them: what became of the command's output,
  // and the names of the fields that were not kept.
  assert.deepEqual(record.tries[0].checks, { passed: true, exit_code: 0, output: { state: "none" }, left_out: [] });
  assert.deepEqual(Object.keys(record.tries[0]), ["try", "agent", "apply", "checks", "check_evidence", "review", "gate"]);
  // A try whose gate left no evidence has none. Nothing is made up from the result file.
  assert.equal(recordFor(undefined).tries[0].check_evidence, null);
  // Only the fields the reader knows go into the record.
  const extra = { ...evidenceFor(), note: "all green", checks: [{ ...evidenceFor().checks[0], passed: true }] };
  assert.deepEqual(recordFor(extra).tries[0].check_evidence, evidenceFor());
});

test("the closing comment names the factory check command, dates the answer and links to the pull request's checks page", () => {
  const comment = closingComment({ record: recordFor(evidenceFor()) });
  const [head] = comment.split("\n<details>");
  assert.equal(
    head,
    `### code-factory: would merge

Reason: low risk all clear. Policy 0.4.0. Tries used: 1.
Ended at: the policy gate, on try 1.
Pull request: #14. Its last published commit on record is \`1a2b3c4\`.
Next: a person reads the pull request and merges it by hand.
Run: https://github.com/example/service/actions/runs/1
Factory check command: passed, for commit \`1a2b3c4\`
Architecture check: unknown: the evidence on record does not say. Requirement: not known
Pull request head when the gate decided: \`1a2b3c4\`

This answer is a snapshot, taken on 27 December 2026 at 12:04 UTC. It does not cover a later push.

${READ_IT_THERE}

${PRACTICE}
`,
  );
  assert.deepEqual(links(head), ["https://github.com/example/service/pull/14/checks"]);
});

test("the closing comment for a record without the new fields says unknown, never passed", () => {
  // The same try as a version 3 record held it: a passing result file and a head commit, and no evidence.
  const [head] = closingComment({ record: recordFor(undefined) }).split("\n<details>");
  assert.match(head, /^Factory check command: unknown$/m);
  assert.match(head, /^Pull request head when the gate decided: unknown$/m);
  assert.match(head, /^This answer is a snapshot\. The time it was taken was not recorded\. It does not cover a later push\.$/m);
  assert.doesNotMatch(head, /No pull request was opened/);
  assert.doesNotMatch(head, /pass/i);
  // The public record of a real run is version 2. Read today, its closing words say the same.
  const older = JSON.parse(readFileSync(join(here, "fixtures", "metrics", "public", "weather-15.json"), "utf8"));
  assert.equal(older.record_version, 2);
  assert.equal(older.tries[0].checks.passed, true);
  const [olderHead] = closingComment({ record: older }).split("\n<details>");
  assert.match(olderHead, /^Factory check command: unknown$/m);
  assert.doesNotMatch(olderHead, /pass/i);
});

test("a run that reached no answer gets no words about a check", () => {
  const record = buildRecord({ run, repo: REPO, startedBy: "owner", factoryCommit: "", task, tries: [{ try: 1, agent: { mode: "model" }, apply: null, check_evidence: evidenceFor(), gate: null }] });
  const comment = closingComment({ record });
  assert.match(comment, /did not reach an answer/);
  assert.doesNotMatch(comment.split("\n<details>")[0], /Factory check command|snapshot/);
});

test("the gate's evidence reaches the record and the closing comment through the two entry points", { skip: !hasOpa }, () => {
  const { dir, env, evidence, decision } = runGate({ head: second, keep: true });
  writeJson(join(dir, "task", "task.json"), task);
  execFileSync(process.execPath, [recordBin, "--in", dir, "--out", join(dir, "record"), "--factory-commit", "f00"], { env });
  const record = readJson(join(dir, "record", "record.json"));
  const comment = readFileSync(join(dir, "record", "comment.md"), "utf8");
  assert.equal(record.record_version, 13);
  assert.deepEqual(record.tries[0].check_evidence, evidence);
  assert.deepEqual([record.tries[0].check_evidence.checks[0].tested_commit, record.tries[0].check_evidence.pull_request.head_commit], [first, second]);
  assert.deepEqual(record.outcome, decision);
  assert.match(comment, /^Factory check command: passed, for commit `1a2b3c4`$/m);
  assert.match(comment, /^Pull request head when the gate decided: `9f8e7d6`$/m);
  assert.match(comment, /^The factory check command tested `1a2b3c4`\. The pull request head was `9f8e7d6` when the gate decided, and the command did not test that commit\.$/m);
  assert.deepEqual(links(comment.split("\n<details>")[0]), [TEMPLATE_LINK, "https://github.com/example/service/pull/14/checks"]);
  rmSync(dir, { recursive: true, force: true });
});

// --- the workflow ---
// Nothing in try.yml runs here. These read its text, to hold the one property the rest depends on:
// the commit is noted by the checks job itself, before any code from the change runs.

const workflow = readFileSync(join(here, "..", "..", ".github", "workflows", "try.yml"), "utf8").split("\n");
function jobText(name) {
  const start = workflow.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, name);
  const next = workflow.findIndex((line, index) => index > start && /^  [a-z_]+:$/.test(line));
  return workflow.slice(start, next === -1 ? workflow.length : next).join("\n");
}
const stepNames = (text) => [...text.matchAll(/^      - name: (.*)$/gm)].map((found) => found[1]);

test("the checks job notes the commit it checked out before any code from the change runs", () => {
  const checks = jobText("checks");
  const names = stepNames(checks);
  assert.deepEqual(names.slice(0, 2), ["Check out the new commit", "Note the commit that was checked out"]);
  assert.ok(names.indexOf("Note the commit that was checked out") < names.indexOf("Run the check command from the settings file"));
  // The step reads the commit from the checkout itself. It takes nothing from an input, an artifact or the change.
  const [, note] = checks.match(/      - name: Note the commit that was checked out\n([\s\S]*?)\n\n/);
  assert.deepEqual(note.split("\n").map((line) => line.trim()), ["id: commit", 'run: echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"']);
  assert.match(checks, /^      tested_commit: \$\{\{ steps\.commit\.outputs\.sha \}\}$/m);
  assert.equal(checks.match(/tested_commit/g).length, 1);
});

test("the gate job takes the tested commit from the checks job, and the pull request from the job that opened it", () => {
  const gate = jobText("gate");
  assert.match(gate, /^          TESTED_COMMIT: \$\{\{ needs\.checks\.outputs\.tested_commit \}\}$/m);
  assert.match(gate, /^          CHECKS_JOB: \$\{\{ needs\.checks\.result \}\}$/m);
  assert.match(gate, /^          PR: \$\{\{ needs\.apply\.outputs\.pr_number \|\| needs\.publish\.outputs\.pr_number \|\| inputs\.pr_number \}\}$/m);
  assert.match(gate, /--pr "\$PR" --checks-job "\$CHECKS_JOB" --tested-commit "\$TESTED_COMMIT"$/m);
});
