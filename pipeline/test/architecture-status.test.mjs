// Tests for where a target repo's architecture check stands on one try: the one row in the gate's comment
// and in the closing comment, the block in the record, and the breakdown in the metrics reader.
// Run with: node --test pipeline/test/*.test.mjs
//
// Nothing here adds a rule. One test holds the state against the policy's own answers, for every
// combination of declaration, report and head it can build, so the row can never say more than the gate did.
// The workflow cannot be run here. The gate and the record are run as programs, on files a test wrote.
// That is a test on this machine. It is not a run on GitHub, and it is not a rehearsal.
// It needs the `opa` binary (set OPA to its path, or have it on PATH).
//
// Every commit, repo, run and marker in this file is made up. The marker is an inert string. It is not a
// credential and does not look like one.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ARCHITECTURE_REASONS, architectureCheck, architectureEvidence, withArchitecture } from "../lib/architecture.mjs";
import {
  architectureStatus,
  readEvidence,
  REQUIREMENTS,
  STATE_REASONS,
  STATES,
  STATUS_LABEL,
  STATUS_REASONS,
  statusNotes,
  statusOf,
  statusRow,
  TEMPLATE_LINK,
  withStatus,
} from "../lib/architecture-status.mjs";
import { checkEvidence, readRunPage, runPage } from "../lib/checks.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { code, isCommit, scorecard, scorecardMarkdown } from "../lib/metrics.mjs";
import { buildRecord, RECORD_VERSION } from "../lib/record.mjs";
import { closingComment, gateComment } from "../lib/render.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(here, "..", "bin", name);
const policy = join(root, "policy");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

const first = `1a2b3c4${"0".repeat(33)}`;
const second = `9f8e7d6${"0".repeat(33)}`;
const RUN_LINK = "https://github.com/example/service/actions/runs/4711";
const MARKER = "MADE-UP-MARKER-not-a-key";
const DECLARED = { required: true, mode: "dedicated", run: "make architecture" };
const ADVISORY = { ...DECLARED, required: false };
const LEGACY = { tiers: { low: ["src/**"] }, checks: { run: "make check", java: "", node: "" } };
const declaring = (architecture) => ({ tiers: { low: ["src/**"] }, checks: { run: "make check", java: "", node: "", architecture } });
const file = (change = {}) => ({ exit_code: 0, commit: first, started_at: "2026-12-29T10:00:00Z", finished_at: "2026-12-29T10:00:07Z", ...change });
const observe = (change = {}) => architectureEvidence({ declared: DECLARED, jobResult: "success", reported: "0", file: file(), testedCommit: first, ...change });
const general = (change = {}) =>
  checkEvidence({ checks: { passed: true, exit_code: 0 }, jobResult: "success", testedCommit: first, headCommit: first, pullRequest: "14", serverUrl: "https://github.com", repo: "example/service", decidedAt: "2026-12-29T10:02:00.000Z", ...change });
const statusFor = ({ settings = declaring(DECLARED), entry = observe(), head = first, link = RUN_LINK } = {}) => architectureStatus({ settings, entry, headCommit: head, runLink: link });
const unconfiguredAt = (head) => ({ requirement: "none", check: null, state: "unconfigured", reason: "nothing_declared", tested_commit: null, head_commit: head, evidence_link: null });
const word = (status) => [status.requirement, status.state, status.reason];
// Evidence as the gate writes it, read back as the comments and the record read it.
const evidenceFor = ({ settings = declaring(DECLARED), entry = observe(), head = first, pullRequest = "14", link = RUN_LINK } = {}) =>
  readEvidence(withStatus(withArchitecture(general({ headCommit: head, pullRequest }), settings?.checks?.architecture === undefined ? null : entry), architectureStatus({ settings, entry: settings?.checks?.architecture === undefined ? null : entry, headCommit: head, runLink: link })));

// Every form of report lib/architecture.mjs can build, by name.
const REPORTS = {
  passed: observe(),
  failed: observe({ reported: "1", file: file({ exit_code: 1 }) }),
  skipped: observe({ jobResult: "skipped", reported: "", file: null }),
  nothing: observe({ reported: "", file: null }),
  one_account: observe({ reported: "0", file: null }),
  accounts_differ: observe({ reported: "1", file: file() }),
  job_failed: observe({ jobResult: "failure" }),
  not_readable: observe({ reported: "x" }),
  no_commit: observe({ testedCommit: "", file: file({ commit: "" }) }),
  not_normal: observe({ reported: "127", file: file({ exit_code: 127 }) }),
};

// --- the state, from what was declared and what was reported ---

test("the lists are fixed: seven states, five requirement levels, and reasons that are plain codes", () => {
  assert.deepEqual(STATES, ["unconfigured", "missing", "inconclusive", "stale", "failed", "verified_passed", "unknown"]);
  assert.deepEqual(REQUIREMENTS, ["required", "advisory", "held_as_required", "none", "unknown"]);
  // Every word is a plain code, in the shape the record's allowlist and the metrics reader hold a code to.
  for (const fixed of [...STATES, ...REQUIREMENTS, ...STATUS_REASONS]) assert.equal(code(fixed), fixed);
  for (const reason of STATUS_REASONS) assert.match(reason, /^[a-z0-9_]{1,64}$/);
  for (const reason of ARCHITECTURE_REASONS) assert.ok(STATUS_REASONS.includes(reason), reason);
  assert.equal(new Set(STATUS_REASONS).size, STATUS_REASONS.length);
  // Each state has its own reasons, every reason belongs to exactly one state, and none is left over.
  assert.deepEqual(Object.keys(STATE_REASONS), STATES);
  assert.deepEqual(Object.values(STATE_REASONS).flat().sort(), [...STATUS_REASONS].sort());
  // Of the reasons a check's own entry can carry, only the two for a plain pass and a plain failure name a verified result.
  assert.deepEqual([STATE_REASONS.verified_passed, STATE_REASONS.failed], [["exit_status_zero"], ["exit_status_not_zero"]]);
});

test("each of the six states is told apart, and each carries its fixed reason", () => {
  const told = {
    passed: ["verified_passed", "exit_status_zero"],
    failed: ["failed", "exit_status_not_zero"],
    skipped: ["missing", "checks_job_skipped"],
    nothing: ["missing", "nothing_reported"],
    one_account: ["inconclusive", "one_account_missing"],
    accounts_differ: ["inconclusive", "accounts_differ"],
    job_failed: ["inconclusive", "checks_job_did_not_succeed"],
    not_readable: ["inconclusive", "exit_status_not_readable"],
    no_commit: ["inconclusive", "tested_commit_not_known"],
    not_normal: ["inconclusive", "command_did_not_end_normally"],
  };
  assert.deepEqual(Object.keys(told), Object.keys(REPORTS));
  for (const [name, expected] of Object.entries(told)) {
    assert.deepEqual(word(statusFor({ entry: REPORTS[name] })), ["required", ...expected], name);
    // The same report under an advisory declaration is in the same state: the state says what is known, not what is required.
    assert.deepEqual(word(statusFor({ settings: declaring(ADVISORY), entry: REPORTS[name] })), ["advisory", ...expected], name);
  }
  // Unconfigured: the settings were read and declare nothing.
  assert.deepEqual(statusFor({ settings: LEGACY, entry: null }), unconfiguredAt(first));
  // Stale: a pass or a failure for a commit that is not the pull request's head now.
  assert.deepEqual(word(statusFor({ head: second })), ["required", "stale", "tested_commit_is_not_head"]);
  assert.deepEqual(word(statusFor({ entry: REPORTS.failed, head: second })), ["required", "stale", "tested_commit_is_not_head"]);
  // All six of the states a repo can be in were reached above, and "unknown" was not.
  const reached = new Set([...Object.values(REPORTS).map((entry) => statusFor({ entry }).state), statusFor({ settings: LEGACY, entry: null }).state, statusFor({ head: second }).state]);
  assert.deepEqual([...reached].sort(), STATES.filter((state) => state !== "unknown").sort());
});

test("a full status: the requirement, the check's name, the state, both commits and the link", () => {
  assert.deepEqual(statusFor(), { requirement: "required", check: "architecture", state: "verified_passed", reason: "exit_status_zero", tested_commit: first, head_commit: first, evidence_link: RUN_LINK });
  assert.deepEqual(Object.keys(statusFor()), ["requirement", "check", "state", "reason", "tested_commit", "head_commit", "evidence_link"]);
  assert.deepEqual(Object.keys(statusFor({ settings: LEGACY, entry: null })), Object.keys(statusFor()));
  // A commit is given only with a pass or a failure, as in the gate's comment.
  for (const [name, entry] of Object.entries(REPORTS)) {
    assert.equal(statusFor({ entry }).tested_commit, ["passed", "failed"].includes(name) ? first : null, name);
  }
  assert.equal(statusFor({ head: second }).tested_commit, first);
  assert.equal(statusFor({ head: second }).head_commit, second);
});

test("a pass is never taken from the check command, from the guide or from a declaration alone", () => {
  // The general check command passed, the reviewer approved and the settings require the check: with no
  // report for the check itself, there is no pass. `general()` holds a passing check command throughout.
  assert.equal(general().checks[0].outcome, "passed");
  for (const name of ["skipped", "nothing", "one_account", "accounts_differ", "job_failed", "not_readable", "no_commit", "not_normal"]) {
    assert.notEqual(statusFor({ entry: REPORTS[name] }).state, "verified_passed", name);
  }
  // With nothing declared the state is unconfigured, whatever the job is said to have left.
  for (const entry of [null, REPORTS.passed, REPORTS.failed]) assert.equal(statusFor({ settings: LEGACY, entry }).state, "unconfigured");
  // A declaration with no entry at all is not known. It is not a pass and it is not unconfigured.
  assert.deepEqual(word(statusFor({ entry: null })), ["required", "unknown", "not_recorded"]);
  assert.deepEqual(word(statusFor({ entry: { ...observe(), outcome: "PASSED" } })), ["required", "unknown", "not_recorded"]);
  // The function is given no check command result and no guide, so neither can reach the state.
  assert.equal(architectureStatus.length, 1);
});

test("a pass or a failure counts only for the declared mode and for a head that is known", () => {
  // No head to hold it against: no pull request was opened, or the head was not given as a full commit id.
  for (const headCommit of ["", undefined, null, "1a2b3c4", "not a commit", 7]) {
    const status = architectureStatus({ settings: declaring(DECLARED), entry: observe(), headCommit, runLink: RUN_LINK });
    assert.deepEqual(word(status), ["required", "inconclusive", "head_not_known"], String(headCommit));
    assert.equal(status.head_commit, null);
  }
  // A declaration whose mode is not the one the report is for, or that names no mode.
  for (const architecture of [{ required: true, mode: "included" }, { required: true }, { required: true, mode: 7 }]) {
    assert.deepEqual(word(statusFor({ settings: declaring(architecture) })), ["required", "inconclusive", "not_the_declared_mode"], JSON.stringify(architecture));
  }
  assert.deepEqual(word(statusFor({ entry: { ...observe(), mode: null } })), ["required", "inconclusive", "not_the_declared_mode"]);
  assert.deepEqual(word(statusFor({ entry: { ...observe(), tested_commit: null } })), ["required", "inconclusive", "tested_commit_not_known"]);
  // A report whose result and reason do not go together is not read as either.
  assert.deepEqual(word(statusFor({ entry: { ...REPORTS.skipped, reason: "exit_status_zero" } })), ["required", "unknown", "not_recorded"]);
  assert.deepEqual(word(statusFor({ entry: { ...REPORTS.accounts_differ, reason: MARKER } })), ["required", "unknown", "not_recorded"]);
});

test("the requirement level follows the policy's reading: only \"required: false\", exactly, is advisory", () => {
  const level = (architecture) => statusFor({ settings: declaring(architecture) }).requirement;
  assert.equal(level(DECLARED), "required");
  assert.equal(level(ADVISORY), "advisory");
  for (const odd of [{}, { mode: "dedicated" }, { required: "false", mode: "dedicated" }, { required: 0, mode: "dedicated" }, null, "yes", []]) {
    assert.equal(level(odd), "held_as_required", JSON.stringify(odd));
  }
  // Settings that were not read at all: nothing is known, and that is not "unconfigured".
  for (const settings of [null, undefined, "{}", [], 7]) {
    const status = architectureStatus({ settings, entry: observe(), headCommit: first, runLink: RUN_LINK });
    assert.deepEqual(status, { requirement: "unknown", check: null, state: "unknown", reason: "settings_not_read", tested_commit: null, head_commit: first, evidence_link: null }, JSON.stringify(settings));
  }
});

// --- held against the policy: the state never says more than the gate did ---

// Facts that are clean in every other way, so the architecture rules are the only ones that can stop the change.
function factsFor({ settings, entry, head }) {
  return gateFacts({
    tryNumber: 1,
    headCommit: head,
    changedFiles: ["src/a.mjs"],
    scan: { key_found: false },
    checks: { passed: true },
    review: { verdict: "approve", commit: head },
    settings,
    agentJob: "success",
    completion: { job: "success", hand_over_accepted: true, finished: true, complete: true },
    architecture: settings?.checks?.architecture === undefined ? null : entry,
  });
}

test("the state agrees with the policy's answer for every declaration, report and head", { skip: !hasOpa }, () => {
  const declarations = { required: DECLARED, advisory: ADVISORY, empty: {}, other_mode: { required: true, mode: "included" }, none: undefined };
  const reports = { ...REPORTS, odd_mode: { ...observe(), mode: null }, no_tested: { ...observe(), tested_commit: null }, failed_no_tested: { ...REPORTS.failed, tested_commit: null } };
  const heads = { same: first, other: second, short: "1a2b3c4" };
  const cases = [];
  for (const [declaredName, architecture] of Object.entries(declarations)) {
    for (const [reportName, entry] of Object.entries(reports)) {
      for (const [headName, head] of Object.entries(heads)) {
        const settings = architecture === undefined ? LEGACY : declaring(architecture);
        cases.push({ name: `${declaredName}/${reportName}/${headName}`, facts: factsFor({ settings, entry, head }), status: architectureStatus({ settings, entry: architecture === undefined ? null : entry, headCommit: head, runLink: RUN_LINK }) });
      }
    }
  }
  assert.equal(cases.length, 5 * 13 * 3);
  // One call of the policy for all of them: each case's facts are the whole input for its own answer.
  const printed = execFileSync(opa, ["eval", "--format=json", "--data", policy, "--stdin-input", "[d | some f in input.cases; d := data.factory.gate.decision with input as f]"], { encoding: "utf8", input: JSON.stringify({ cases: cases.map((one) => one.facts) }) });
  const answers = JSON.parse(printed).result[0].expressions[0].value;
  assert.equal(answers.length, cases.length);
  const seen = new Set();
  cases.forEach(({ name, status }, index) => {
    const { result, reason } = answers[index];
    const held = ["required", "held_as_required"].includes(status.requirement);
    seen.add(status.state);
    if (!held) {
      // Advisory or nothing declared: no rule reads the result, whatever the state says.
      assert.doesNotMatch(reason, /architecture/, name);
    } else if (status.state === "verified_passed") {
      assert.deepEqual([result, reason], ["would_merge", "low_risk_all_clear"], name);
    } else if (status.state === "failed") {
      assert.deepEqual([result, reason], ["try_again", "architecture_check_failed"], name);
    } else {
      assert.deepEqual([result, reason], ["needs_person", "architecture_check_not_verified"], name);
    }
    // And the other way: the gate lets a required check through only in the one state that says a verified pass.
    if (held && result === "would_merge") assert.equal(status.state, "verified_passed", name);
    if (reason === "architecture_check_failed") assert.equal(status.state, "failed", name);
  });
  assert.deepEqual([...seen].sort(), STATES.filter((state) => state !== "unknown").sort());
});

// --- the link ---

test("the evidence link is the run's own page, built from the runner's values alone, and only in that form", () => {
  assert.equal(runPage({ serverUrl: "https://github.com", repo: "example/service", runId: "4711" }), RUN_LINK);
  assert.equal(runPage({ serverUrl: "https://github.com", repo: "example/service", runId: 4711 }), RUN_LINK);
  // A run's number on GitHub today has eleven digits. It is written digit for digit.
  assert.equal(runPage({ serverUrl: "https://github.com", repo: "example/service", runId: "52554176140" }), "https://github.com/example/service/actions/runs/52554176140");
  for (const odd of [
    { serverUrl: "http://github.com", repo: "example/service", runId: "1" },
    { serverUrl: "https://github.com/x", repo: "example/service", runId: "1" },
    { serverUrl: "https://github.com", repo: "example", runId: "1" },
    { serverUrl: "https://github.com", repo: "example/../service", runId: "1" },
    { serverUrl: "https://github.com", repo: "example/service", runId: "" },
    { serverUrl: "https://github.com", repo: "example/service", runId: "1?x=y" },
    { serverUrl: "https://github.com", repo: "example/service", runId: "0" },
    { serverUrl: "https://github.com", repo: "example/service", runId: "9999999999999999" },
    { serverUrl: "https://github.com", repo: "example/service", runId: 1.5 },
    { serverUrl: undefined, repo: undefined, runId: undefined },
  ]) {
    assert.equal(runPage(odd), null, JSON.stringify(odd));
  }
  assert.equal(readRunPage(RUN_LINK), RUN_LINK);
  for (const odd of [`${RUN_LINK}/attempts/2`, `${RUN_LINK}?check=1`, `${RUN_LINK}#${MARKER}`, "https://github.com/example/service/pull/14/checks", `https://example.test/${MARKER}`, "javascript:alert(1)", 7, null, undefined]) {
    assert.equal(readRunPage(odd), null, String(odd));
  }
  // A link is given only where a check is declared: it is where the checks job and its log are.
  assert.equal(statusFor({ settings: LEGACY, entry: null }).evidence_link, null);
  assert.equal(statusFor({ settings: null }).evidence_link, null);
  assert.equal(statusFor({ entry: REPORTS.skipped }).evidence_link, RUN_LINK);
  assert.equal(statusFor({ link: null }).evidence_link, null);
  // It is not the pull request's checks page, where the repo's own CI is read.
  assert.notEqual(statusFor().evidence_link, general().pull_request.checks_page);
});

// --- reading it back ---

test("a status is read back as it was written, for every state", () => {
  const forms = [
    ...Object.values(REPORTS).map((entry) => ({ entry })),
    { head: second },
    { entry: REPORTS.failed, head: second },
    { settings: LEGACY },
    { settings: declaring(ADVISORY), entry: REPORTS.failed },
    { settings: declaring({}) },
    { head: "", pullRequest: "" },
    { settings: LEGACY, head: "", pullRequest: "" },
  ];
  for (const form of forms) {
    const settings = form.settings ?? declaring(DECLARED);
    const entry = settings.checks.architecture === undefined ? null : (form.entry ?? observe());
    const written = architectureStatus({ settings, entry, headCommit: form.head ?? first, runLink: RUN_LINK });
    const evidence = withStatus(withArchitecture(general({ headCommit: form.head ?? first, pullRequest: form.pullRequest ?? "14" }), entry), written);
    assert.deepEqual(statusOf(readEvidence(evidence)), written, JSON.stringify(form));
    assert.deepEqual(statusOf(readEvidence(JSON.parse(JSON.stringify(evidence)))), written, JSON.stringify(form));
    // The rest of the evidence is read as before, and the check's own entry is untouched.
    assert.deepEqual(architectureCheck(readEvidence(evidence)), entry);
    assert.deepEqual(Object.keys(readEvidence(evidence)), ["decided_at", "pull_request", "checks", "repo_ci", "architecture_status"]);
  }
});

test("evidence that holds no status reads as unknown, and nothing is worked out in its place", () => {
  const unknown = { requirement: "unknown", check: null, state: "unknown", reason: "not_recorded", tested_commit: null, head_commit: null, evidence_link: null };
  // A record from before version 12: the declaration and a passing report are both there, and still nothing is derived.
  const older = withArchitecture(general(), observe());
  assert.equal(Object.hasOwn(readEvidence(older), "architecture_status"), false);
  assert.deepEqual(statusOf(readEvidence(older)), unknown);
  for (const none of [undefined, null, {}, [], "x", general()]) assert.deepEqual(statusOf(readEvidence(none)), unknown);
  for (const odd of [null, "verified_passed", [], 7]) assert.equal(Object.hasOwn(readEvidence({ ...older, architecture_status: odd }), "architecture_status"), false);
});

test("only fixed words, full commit ids and a run's page are kept from a status that is read back", () => {
  const made = { requirement: `<b>${MARKER}`, check: MARKER, state: `passed ${MARKER}`, reason: `${MARKER} | injected |`, tested_commit: "1a2b3c4", head_commit: MARKER, evidence_link: `https://example.test/${MARKER}`, note: MARKER, output: MARKER };
  const read = readEvidence({ ...withArchitecture(general(), observe()), architecture_status: made });
  assert.deepEqual(read.architecture_status, { requirement: "unknown", check: null, state: "unknown", reason: "not_recorded", tested_commit: null, head_commit: first, evidence_link: null });
  assert.equal(JSON.stringify(read).includes(MARKER), false);
  assert.equal(statusRow(read).join(" ").includes(MARKER), false);
});

test("a status is never taken alone: a pass, a failure or a stale result needs the check's own entry to say so", () => {
  const passed = architectureStatus({ settings: declaring(DECLARED), entry: observe(), headCommit: first, runLink: RUN_LINK });
  const read = (evidence, status) => statusOf(readEvidence(withStatus(evidence, status)));
  // A status that is not borne out is not read in part: every field of it is unknown, and the head is the evidence's own.
  const notBacked = { requirement: "unknown", check: null, state: "unknown", reason: "not_recorded", tested_commit: null, head_commit: first, evidence_link: null };
  // The status says "verified passed". The entry beside it says otherwise, or is not there.
  assert.deepEqual(read(withArchitecture(general(), observe()), passed), passed);
  assert.deepEqual(read(withArchitecture(general(), REPORTS.failed), passed), notBacked);
  assert.deepEqual(read(withArchitecture(general(), REPORTS.nothing), passed), notBacked);
  assert.deepEqual(read(withArchitecture(general(), REPORTS.accounts_differ), passed), notBacked);
  assert.deepEqual(read(general(), passed), notBacked);
  // The entry passed, for a commit that is not the head the evidence holds.
  assert.deepEqual(read(withArchitecture(general({ headCommit: second }), observe()), passed), { ...notBacked, head_commit: second });
  assert.deepEqual(read(withArchitecture(general(), observe()), { ...passed, tested_commit: second }), notBacked);
  // A status with no declaration cannot say a pass either, and neither can one whose entry is in a mode the factory does not run.
  for (const requirement of ["none", "unknown"]) assert.deepEqual(read(withArchitecture(general(), observe()), { ...passed, requirement }), notBacked);
  assert.deepEqual(read(withArchitecture(general(), { ...observe(), mode: "included" }), passed), notBacked);
  // The parts of a status have to go together: a reason from another state, a name or a link with nothing declared.
  assert.deepEqual(read(withArchitecture(general(), observe()), { ...passed, reason: "exit_status_not_zero" }), notBacked);
  assert.deepEqual(read(withArchitecture(general(), observe()), { ...passed, check: null }), notBacked);
  assert.deepEqual(read(general(), { ...unconfiguredAt(first), check: "architecture" }), notBacked);
  assert.deepEqual(read(general(), { ...unconfiguredAt(first), evidence_link: RUN_LINK }), notBacked);
  assert.deepEqual(read(general(), { ...unconfiguredAt(first), state: "unknown", reason: "not_recorded" }), notBacked);
  assert.deepEqual(read(general(), unconfiguredAt(first)), unconfiguredAt(first));
  // The same for a failure, for a stale result, for a missing one and for "unconfigured".
  const failed = architectureStatus({ settings: declaring(DECLARED), entry: REPORTS.failed, headCommit: first, runLink: RUN_LINK });
  assert.equal(read(withArchitecture(general(), observe()), failed).state, "unknown");
  const stale = architectureStatus({ settings: declaring(DECLARED), entry: observe(), headCommit: second, runLink: RUN_LINK });
  assert.equal(read(withArchitecture(general({ headCommit: second }), observe()), stale).state, "stale");
  assert.equal(read(withArchitecture(general({ headCommit: second }), REPORTS.nothing), stale).state, "unknown");
  assert.equal(read(withArchitecture(general(), observe()), { ...stale, head_commit: first }).state, "unknown");
  const missing = architectureStatus({ settings: declaring(DECLARED), entry: REPORTS.skipped, headCommit: first, runLink: RUN_LINK });
  assert.equal(read(withArchitecture(general(), REPORTS.skipped), missing).state, "missing");
  assert.equal(read(withArchitecture(general(), observe()), missing).state, "unknown");
  const unconfigured = architectureStatus({ settings: LEGACY, entry: null, headCommit: first, runLink: RUN_LINK });
  assert.equal(read(general(), unconfigured).state, "unconfigured");
  assert.equal(read(withArchitecture(general(), observe()), unconfigured).state, "unknown");
});

// --- the row and the sentences ---

const rowFor = (form) => statusRow(evidenceFor(form))[1];
const EVIDENCE = `Evidence: [this run of the factory](${RUN_LINK})`;

test("the row for each state, with a pull request", () => {
  assert.equal(STATUS_LABEL, "Architecture check");
  assert.equal(statusRow(evidenceFor())[0], STATUS_LABEL);
  const tail = (tested, head = "`1a2b3c4`") => `Requirement: required. Check: architecture. Tested commit: ${tested}. Pull request head: ${head}. ${EVIDENCE}`;
  const rows = {
    passed: `verified passed, for the pull request head. ${tail("`1a2b3c4`")}`,
    failed: `failed, for the pull request head. ${tail("`1a2b3c4`")}`,
    skipped: `configured, no result: the checks job was skipped. ${tail("none")}`,
    nothing: `configured, no result: the checks job reported nothing for it. ${tail("none")}`,
    one_account: `inconclusive: the job's output or its result file is missing. ${tail("none")}`,
    accounts_differ: `inconclusive: the job's output and its result file do not say the same. ${tail("none")}`,
    job_failed: `inconclusive: the checks job did not end normally. ${tail("none")}`,
    not_readable: `inconclusive: the exit status could not be read. ${tail("none")}`,
    no_commit: `inconclusive: the commit the checks job tested is not known. ${tail("none")}`,
    not_normal: `inconclusive: its exit status was above 125, so the command was not found, could not be started or was stopped. ${tail("none")}`,
  };
  assert.deepEqual(Object.keys(rows), Object.keys(REPORTS));
  for (const [name, expected] of Object.entries(rows)) assert.equal(rowFor({ entry: REPORTS[name] }), expected, name);
  assert.equal(rowFor({ head: second }), `stale: the command tested a commit that is not the pull request head. ${tail("`1a2b3c4`", "`9f8e7d6`")}`);
  assert.equal(rowFor({ settings: LEGACY }), "unconfigured: this repo's settings declare no architecture check. Requirement: none declared");
  assert.equal(rowFor({ settings: declaring(ADVISORY), entry: REPORTS.failed }), `failed, for the pull request head. ${tail("`1a2b3c4`").replace("required", "advisory")}`);
  assert.equal(rowFor({ settings: declaring({}) }), `inconclusive: the result is not for the mode the settings declare. ${tail("`1a2b3c4`").replace("required", "held as required")}`);
  assert.equal(rowFor({ settings: null }), "unknown: the gate was given no settings to read. Requirement: not known");
  // Evidence with no status at all, as a record from before version 12 holds it.
  assert.equal(statusRow(readEvidence(withArchitecture(general(), observe())))[1], "unknown: the evidence on record does not say. Requirement: not known");
  // Every label is text, so the row still reads as plain text.
  for (const label of ["Requirement:", "Check:", "Tested commit:", "Pull request head:", "Evidence:"]) assert.ok(rowFor({}).includes(label), label);
});

test("the row for each state, with no pull request", () => {
  const without = (form = {}) => rowFor({ head: "", pullRequest: "", ...form });
  const tail = (tested) => `Requirement: required. Check: architecture. Tested commit: ${tested}. Pull request head: none, no pull request was opened. ${EVIDENCE}`;
  // With no head there is nothing to hold a pass or a failure against, so neither is called verified. Stale cannot be said either.
  assert.equal(without(), `inconclusive: there is no pull request head to hold the result against. ${tail("`1a2b3c4`")}`);
  assert.equal(without({ entry: REPORTS.failed }), `inconclusive: there is no pull request head to hold the result against. ${tail("`1a2b3c4`")}`);
  assert.equal(without({ entry: REPORTS.skipped }), `configured, no result: the checks job was skipped. ${tail("none")}`);
  assert.equal(without({ entry: REPORTS.nothing }), `configured, no result: the checks job reported nothing for it. ${tail("none")}`);
  assert.equal(without({ entry: REPORTS.accounts_differ }), `inconclusive: the job's output and its result file do not say the same. ${tail("none")}`);
  assert.equal(without({ settings: LEGACY }), "unconfigured: this repo's settings declare no architecture check. Requirement: none declared");
  // A head that is not known, where a pull request may have been opened.
  assert.match(rowFor({ head: "", pullRequest: undefined, entry: REPORTS.skipped }), /Pull request head: unknown\. Evidence:/);
});

test("an unconfigured repo is pointed to the section it can copy, and a missing result is not covered by the check command", () => {
  assert.equal(TEMPLATE_LINK, "https://github.com/mm-camelcase/code-factory/blob/main/docs/architecture-section.md");
  // The page the link names is in this repo, under the title the link gives it, and it says how a check is named.
  const page = readFileSync(join(root, TEMPLATE_LINK.split("/blob/main/")[1]), "utf8");
  assert.match(page, /^# An architecture section for a repo's guide$/m);
  assert.ok(page.includes("`checks.architecture`"));
  assert.deepEqual(statusNotes(evidenceFor({ settings: LEGACY })), [
    `This repo's settings file declares no architecture check, so the factory ran none. The result of the factory check command says nothing about one, and neither does a guide that describes the repo's layers. To write the repo's boundaries down and name a check for them, see [an architecture section for a repo's guide](${TEMPLATE_LINK}).`,
  ]);
  for (const name of ["skipped", "nothing"]) {
    assert.deepEqual(statusNotes(evidenceFor({ entry: REPORTS[name] })), ["The architecture check has no result on this try. The result of the factory check command does not stand in for it."], name);
  }
  for (const name of ["passed", "failed", "accounts_differ"]) assert.deepEqual(statusNotes(evidenceFor({ entry: REPORTS[name] })), [], name);
  assert.deepEqual(statusNotes(readEvidence(general())), []);
});

// --- the gate program, the record program and their two comments ---

const approve = { verdict: "approve", commit: first, mode: "model", model: "model-r", summary: "", problems: [] };

// The gate job's folder for one try, as its download steps would leave it, and one call of bin/gate.mjs.
function runGate(dir, { settings = declaring(DECLARED), checks = { passed: true, exit_code: 0 }, review = approve, head = first, tested = first, checksJob = "success", reported, result, tryNumber = 1, pr = "14" } = {}) {
  const steps = join(dir, `try-${tryNumber}`);
  if (settings) writeJson(join(steps, "task", "settings.json"), settings);
  writeJson(join(steps, "apply", "changed-files.json"), { files: ["src/a.mjs"] });
  writeJson(join(steps, "apply", "scan.json"), { key_found: false });
  writeJson(join(steps, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  if (pr) writeJson(join(steps, "apply", "apply.json"), { head_commit: tested || head, branch: "factory/issue-7-run-4711", pull_request: Number(pr) });
  if (checks) writeJson(join(steps, "checks", "checks.json"), checks);
  if (result) writeJson(join(steps, "checks", "architecture.json"), result);
  if (review) writeJson(join(steps, "review", "review.json"), review);
  const args = ["--try", String(tryNumber), "--in", steps, "--policy", policy, "--head", head, "--agent-job", "success", "--out", join(steps, "gate"), "--pr", pr, "--checks-job", checksJob, "--tested-commit", tested];
  if (reported !== undefined) args.push("--architecture-exit", reported);
  execFileSync(process.execPath, [bin("gate.mjs"), ...args], { env: runnerEnv });
  return {
    decision: readJson(join(steps, "gate", "decision.json")),
    evidence: readJson(join(steps, "gate", "check-evidence.json")),
    comment: readFileSync(join(steps, "gate", "comment.md"), "utf8"),
  };
}
const runnerEnv = { ...process.env, OPA: opa, GITHUB_OUTPUT: "", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "example/service", GITHUB_RUN_ID: "4711", GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR: "owner" };

// One call of bin/record.mjs on the same folder: the record and the closing comment, before the record's own JSON.
function runRecord(dir) {
  writeJson(join(dir, "task", "task.json"), { number: 7, title: "Add a receipt", url: "https://github.com/example/service/issues/7" });
  execFileSync(process.execPath, [bin("record.mjs"), "--in", dir, "--out", join(dir, "record"), "--factory-commit", "f00"], { env: runnerEnv });
  const comment = readFileSync(join(dir, "record", "comment.md"), "utf8");
  return { record: readJson(join(dir, "record", "record.json")), comment, head: comment.split("\n<details>")[0] };
}
const inFolder = (run) => {
  const dir = mkdtempSync(join(tmpdir(), "factory-architecture-status-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const rowIn = (comment) => comment.match(/^\| Architecture check \| (.*) \|$/m)?.[1];
const linksIn = (text) => [...text.matchAll(/\]\((https?:[^)]*)\)/g)].map((found) => found[1]);
const CHECKS_PAGE = "https://github.com/example/service/pull/14/checks";
const lineIn = (comment) => comment.match(/^Architecture check: (.*)$/m)?.[1];

// Each state, as the gate is told about it. `expected` is the answer, the state and the start of the row.
const GATE_STATES = [
  { name: "verified passed", given: { reported: "0", result: file() }, answer: ["would_merge", "low_risk_all_clear"], state: ["required", "verified_passed", "exit_status_zero"], row: "verified passed, for the pull request head. Requirement: required. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: `1a2b3c4`." },
  { name: "a required failure", given: { reported: "1", result: file({ exit_code: 1 }) }, answer: ["try_again", "architecture_check_failed"], state: ["required", "failed", "exit_status_not_zero"], row: "failed, for the pull request head. Requirement: required. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: `1a2b3c4`." },
  { name: "passing general checks and a skipped architecture suite", given: {}, answer: ["needs_person", "architecture_check_not_verified"], state: ["required", "missing", "nothing_reported"], row: "configured, no result: the checks job reported nothing for it. Requirement: required. Check: architecture. Tested commit: none. Pull request head: `1a2b3c4`." },
  { name: "a skipped checks job", given: { checksJob: "skipped", checks: null }, answer: ["needs_person", "architecture_check_not_verified"], state: ["required", "missing", "checks_job_skipped"], row: "configured, no result: the checks job was skipped. Requirement: required. Check: architecture. Tested commit: none. Pull request head: `1a2b3c4`." },
  { name: "inconclusive", given: { reported: "1", result: file() }, answer: ["needs_person", "architecture_check_not_verified"], state: ["required", "inconclusive", "accounts_differ"], row: "inconclusive: the job's output and its result file do not say the same. Requirement: required. Check: architecture. Tested commit: none. Pull request head: `1a2b3c4`." },
  { name: "a superseded head", given: { reported: "0", result: file(), head: second, review: { ...approve, commit: second } }, answer: ["needs_person", "architecture_check_not_verified"], state: ["required", "stale", "tested_commit_is_not_head"], row: "stale: the command tested a commit that is not the pull request head. Requirement: required. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: `9f8e7d6`." },
  { name: "an advisory failure", given: { settings: declaring(ADVISORY), reported: "1", result: file({ exit_code: 1 }) }, answer: ["would_merge", "low_risk_all_clear"], state: ["advisory", "failed", "exit_status_not_zero"], row: "failed, for the pull request head. Requirement: advisory. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: `1a2b3c4`." },
  { name: "unconfigured", given: { settings: LEGACY }, answer: ["would_merge", "low_risk_all_clear"], state: ["none", "unconfigured", "nothing_declared"], row: "unconfigured: this repo's settings declare no architecture check. Requirement: none declared" },
];

test("the gate writes the state down, shows it in one row, and the record and the closing comment say the same", { skip: !hasOpa }, () => {
  for (const { name, given, answer, state, row } of GATE_STATES) {
    inFolder((dir) => {
      const gate = runGate(dir, given);
      assert.deepEqual([gate.decision.result, gate.decision.reason], answer, name);
      assert.deepEqual(word(gate.evidence.architecture_status), state, name);
      const declared = state[0] !== "none";
      const expected = declared ? `${row} ${EVIDENCE}` : row;
      assert.equal(rowIn(gate.comment), expected, name);
      // Every link in the comment: this run's own page for a declared check, or the fixed one to the template, and then
      // the pull request's checks page. The repo's own CI is kept apart: that page is named once, in its own sentence.
      assert.deepEqual(linksIn(gate.comment), [declared ? RUN_LINK : TEMPLATE_LINK, CHECKS_PAGE], name);
      assert.match(gate.comment, /It is not the repo's own CI\. The factory did not read that CI, and this answer says nothing about it\./, name);
      const { record, head } = runRecord(dir);
      assert.equal(record.record_version, RECORD_VERSION);
      // The record holds the block the gate wrote, field for field.
      assert.deepEqual(record.tries[0].check_evidence.architecture_status, gate.evidence.architecture_status, name);
      assert.equal(record.tries[0].check_evidence.architecture_status.evidence_link, declared ? record.run.url : null, name);
      // The closing comment has a line for it only when the run has an answer. A first try sent back has none yet.
      if (record.outcome) assert.equal(lineIn(head), expected, name);
      else assert.equal(lineIn(head), undefined, name);
      // The summaries and the JSON agree: the row is the one the record's own block gives.
      assert.equal(statusRow(readEvidence(record.tries[0].check_evidence))[1], expected, name);
    });
  }
});

test("each state with no pull request: the gate and the record still say where the check stands", { skip: !hasOpa }, () => {
  const without = { pr: "", head: "" };
  const forms = [
    [{ reported: "0", result: file() }, ["required", "inconclusive", "head_not_known"], "inconclusive: there is no pull request head to hold the result against. Requirement: required. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: none, no pull request was opened."],
    [{ reported: "1", result: file({ exit_code: 1 }) }, ["required", "inconclusive", "head_not_known"], "inconclusive: there is no pull request head to hold the result against. Requirement: required. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: none, no pull request was opened."],
    [{}, ["required", "missing", "nothing_reported"], "configured, no result: the checks job reported nothing for it. Requirement: required. Check: architecture. Tested commit: none. Pull request head: none, no pull request was opened."],
    [{ checksJob: "skipped", checks: null }, ["required", "missing", "checks_job_skipped"], "configured, no result: the checks job was skipped. Requirement: required. Check: architecture. Tested commit: none. Pull request head: none, no pull request was opened."],
    [{ reported: "1", result: file() }, ["required", "inconclusive", "accounts_differ"], "inconclusive: the job's output and its result file do not say the same. Requirement: required. Check: architecture. Tested commit: none. Pull request head: none, no pull request was opened."],
    [{ settings: LEGACY }, ["none", "unconfigured", "nothing_declared"], "unconfigured: this repo's settings declare no architecture check. Requirement: none declared"],
  ];
  for (const [given, state, row] of forms) {
    inFolder((dir) => {
      const gate = runGate(dir, { ...given, ...without });
      const expected = state[0] === "none" ? row : `${row} ${EVIDENCE}`;
      assert.deepEqual(word(gate.evidence.architecture_status), state, JSON.stringify(given));
      assert.equal(gate.evidence.architecture_status.head_commit, null);
      assert.equal(rowIn(gate.comment), expected, JSON.stringify(given));
      assert.deepEqual(linksIn(gate.comment), [state[0] === "none" ? TEMPLATE_LINK : RUN_LINK], JSON.stringify(given));
      // A required check with no head is never let through, and the row never says it passed.
      if (state[0] === "required") assert.deepEqual([gate.decision.result, gate.decision.reason], ["needs_person", "architecture_check_not_verified"]);
      const { record, head } = runRecord(dir);
      assert.equal(record.pull_request, null);
      assert.equal(lineIn(head), expected, JSON.stringify(given));
      assert.deepEqual(record.tries[0].check_evidence.architecture_status, gate.evidence.architecture_status);
    });
  }
});

test("a changed head: an earlier try's pass is never carried over to the commit that is the candidate now", { skip: !hasOpa }, () => {
  inFolder((dir) => {
    // Try 1: the check failed for the head, and the run is sent back.
    const one = runGate(dir, { reported: "1", result: file({ exit_code: 1 }) });
    assert.deepEqual(word(one.evidence.architecture_status), ["required", "failed", "exit_status_not_zero"]);
    // Try 2 has a new head. Its checks job reported a pass for the older commit, and nothing for the new one.
    const two = runGate(dir, { tryNumber: 2, reported: "0", result: file(), head: second, tested: first, review: { ...approve, commit: second } });
    assert.deepEqual(word(two.evidence.architecture_status), ["required", "stale", "tested_commit_is_not_head"]);
    assert.deepEqual([two.decision.result, two.decision.reason], ["needs_person", "architecture_check_not_verified"]);
    const { record, head } = runRecord(dir);
    assert.deepEqual(record.tries.map((entry) => entry.check_evidence.architecture_status.state), ["failed", "stale"]);
    // The closing comment speaks for the try that gave the last answer.
    assert.match(lineIn(head), /^stale: the command tested a commit that is not the pull request head\. .* Tested commit: `1a2b3c4`\. Pull request head: `9f8e7d6`\./);
  });
  inFolder((dir) => {
    // Try 1 passed for its head. Try 2 has a new head and its checks job was skipped: nothing is verified for it.
    runGate(dir, { reported: "0", result: file(), review: { ...approve, verdict: "changes_requested" } });
    const two = runGate(dir, { tryNumber: 2, checksJob: "skipped", checks: null, head: second, tested: "", review: null });
    assert.deepEqual(word(two.evidence.architecture_status), ["required", "missing", "checks_job_skipped"]);
    assert.equal(two.evidence.architecture_status.tested_commit, null);
    const { record } = runRecord(dir);
    assert.deepEqual(record.tries.map((entry) => entry.check_evidence.architecture_status.state), ["verified_passed", "missing"]);
  });
});

test("a repo that declares nothing: one row, one sentence and one block are new, and the answer, the facts and the checks are as before", { skip: !hasOpa }, () => {
  inFolder((dir) => {
    const gate = runGate(dir, { settings: LEGACY });
    assert.deepEqual([gate.decision.result, gate.decision.reason], ["would_merge", "low_risk_all_clear"]);
    assert.deepEqual(Object.keys(readJson(join(dir, "try-1", "gate", "facts.json"))), ["tries", "agent", "head_commit", "changed_files", "scan", "checks", "review", "settings"]);
    assert.deepEqual(gate.evidence.checks.map((check) => check.name), ["factory_check_command"]);
    assert.deepEqual(Object.keys(gate.evidence), ["decided_at", "pull_request", "checks", "repo_ci", "architecture_status"]);
    // Take the new row and the new sentence out, and the comment names no architecture check at all.
    const lines = gate.comment.split("\n");
    const added = lines.filter((line) => /[Aa]rchitecture/.test(line));
    assert.equal(added.length, 2);
    assert.match(added[0], /^\| Architecture check \| unconfigured: /);
    assert.match(added[1], /^This repo's settings file declares no architecture check, so the factory ran none\. The result of the factory check command says nothing about one/);
    // The word for a good result is in the comment only where a result is: the check command's own row.
    assert.deepEqual(gate.comment.split("\n").filter((line) => /pass/i.test(line)), ["| Factory check command | passed, for commit `1a2b3c4` |"]);
    assert.match(gate.comment, /^The factory check command is the one command in this repo's settings file\./m);
    // The record: the block is the only place that names the check.
    const { record, head } = runRecord(dir);
    const { architecture_status: status, ...rest } = record.tries[0].check_evidence;
    assert.deepEqual(status, { requirement: "none", check: null, state: "unconfigured", reason: "nothing_declared", tested_commit: null, head_commit: first, evidence_link: null });
    assert.equal(JSON.stringify({ ...record, tries: [{ ...record.tries[0], check_evidence: rest }] }).includes("architecture"), false);
    assert.equal(head.split("\n").filter((line) => /[Aa]rchitecture/.test(line)).length, 2);
  });
});

test("the gate was given no settings: the state is unknown, and that is not called unconfigured", { skip: !hasOpa }, () => {
  inFolder((dir) => {
    const gate = runGate(dir, { settings: null });
    assert.deepEqual(word(gate.evidence.architecture_status), ["unknown", "unknown", "settings_not_read"]);
    assert.equal(rowIn(gate.comment), "unknown: the gate was given no settings to read. Requirement: not known");
    assert.equal(gate.decision.result, "needs_person");
  });
});

test("no text from the command's output or from its result file reaches the row, the block or the closing comment", { skip: !hasOpa }, () => {
  inFolder((dir) => {
    const loud = file({ exit_code: 1, diagnostic: { state: "kept", text: `${MARKER} in the output`, cut_bytes: 0 }, log_tail: MARKER, note: MARKER, started_at: MARKER });
    const gate = runGate(dir, { reported: "1", result: loud });
    assert.deepEqual(word(gate.evidence.architecture_status), ["required", "failed", "exit_status_not_zero"]);
    assert.equal(gate.comment.includes(MARKER), false);
    assert.equal(JSON.stringify(gate.evidence).includes(MARKER), false);
    const { record, comment } = runRecord(dir);
    assert.equal(JSON.stringify(record).includes(MARKER), false);
    assert.equal(comment.includes(MARKER), false);
    // The block holds fixed words, two commit ids and one link, and nothing else.
    const status = record.tries[0].check_evidence.architecture_status;
    assert.deepEqual(Object.keys(status), ["requirement", "check", "state", "reason", "tested_commit", "head_commit", "evidence_link"]);
    assert.ok(REQUIREMENTS.includes(status.requirement) && STATES.includes(status.state) && STATUS_REASONS.includes(status.reason));
    assert.ok(isCommit(status.tested_commit) && isCommit(status.head_commit));
    assert.equal(status.evidence_link, record.run.url);
  });
});

// --- the comments, from the library alone ---

test("a comment written from evidence with no status says unknown, and never leaves the row out", () => {
  const facts = gateFacts({ tryNumber: 1, headCommit: first, changedFiles: ["src/a.mjs"], scan: { key_found: false }, checks: { passed: true }, review: approve, settings: LEGACY, agentJob: "success", completion: { job: "success", hand_over_accepted: true, finished: true, complete: true } });
  const decision = { result: "would_merge", reason: "low_risk_all_clear", tier: "low", policy_version: "0.9.0", protections: [] };
  const comment = gateComment({ tryNumber: 1, decision, facts, evidence: general(), review: approve, agent: { mode: "model" }, completion: null });
  assert.equal(rowIn(comment), "unknown: the evidence on record does not say. Requirement: not known");
  assert.doesNotMatch(comment, /undefined|null|NaN|\[object/);
  // The row sits after the factory check command's and before the reviewer's.
  const names = comment.split("\n").filter((line) => line.startsWith("| ")).map((line) => line.split(" | ")[0].slice(2));
  assert.deepEqual(names.slice(names.indexOf("Factory check command"), names.indexOf("Reviewer") + 1), ["Factory check command", "Architecture check", "Reviewer"]);
});

// --- a record from before version 12, and the metrics reader ---

const run = (id) => ({ id, attempt: 1, url: `https://github.com/example/service/actions/runs/${id}` });
const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.9.0", protections: [] });
// One record with one try, as the pipeline writes it today. `status: false` leaves the block out, as an older record does.
function recordWith({ id, repo = "example/service", issue = 7, settings = declaring(DECLARED), entry = observe(), head = first, decision = answer("would_merge", "low_risk_all_clear"), status = true }) {
  const declared = settings.checks.architecture !== undefined;
  const facts = gateFacts({ tryNumber: 1, headCommit: head, changedFiles: ["src/a.mjs"], scan: { key_found: false }, checks: { passed: true }, review: { verdict: "approve", commit: head }, settings, agentJob: "success", completion: { job: "success", hand_over_accepted: true, finished: true, complete: true }, architecture: declared ? entry : null });
  const evidence = withArchitecture(general({ headCommit: head }), declared ? entry : null);
  const written = status ? withStatus(evidence, architectureStatus({ settings, entry: declared ? entry : null, headCommit: head, runLink: run(id).url })) : evidence;
  const tried = { try: 1, agent: { mode: "model" }, apply: { files: ["src/a.mjs"], head_commit: first, pull_request: 14 }, checks: { passed: true, exit_code: 0 }, check_evidence: written, review: approve, gate: { facts, decision } };
  return buildRecord({ run: run(id), repo, startedBy: "owner", factoryCommit: "f00", task: { number: issue, title: "x", url: `https://github.com/${repo}/issues/${issue}` }, tries: [tried] });
}

test("the record is version 13, and a record from before version 12 reads as unknown in the closing comment", () => {
  assert.equal(RECORD_VERSION, 13);
  const now = recordWith({ id: 1 });
  assert.equal(now.record_version, 13);
  assert.deepEqual(now.tries[0].check_evidence.architecture_status, { requirement: "required", check: "architecture", state: "verified_passed", reason: "exit_status_zero", tested_commit: first, head_commit: first, evidence_link: run(1).url });
  // Built from what a version 11 gate left: the declaration and a passing report, and no status.
  const older = recordWith({ id: 2, status: false });
  assert.equal(Object.hasOwn(older.tries[0].check_evidence, "architecture_status"), false);
  const head = closingComment({ record: older }).split("\n<details>")[0];
  assert.equal(lineIn(head), "unknown: the evidence on record does not say. Requirement: not known");
  // The two rows of the earlier version are still there, from the fields that record does hold.
  assert.match(head, /^Architecture check, as the checks job reported it: passed, for commit `1a2b3c4`$/m);
});

const CUTOFF = "2026-12-30T00:00:00Z";
// Every record here is of the same kind, so the scorecard has one scope.
function breakdown(records) {
  const { scopes } = scorecard({ records, cutoff: CUTOFF });
  assert.equal(scopes.length, 1);
  return scopes[0].architecture;
}

test("the metrics reader keeps adoption apart from the pass rate, and counts a record that does not say as unknown", () => {
  const records = [
    recordWith({ id: 1, issue: 1 }),
    recordWith({ id: 2, issue: 2 }),
    recordWith({ id: 3, issue: 3, entry: REPORTS.failed, decision: answer("try_again", "architecture_check_failed") }),
    recordWith({ id: 4, issue: 4, entry: REPORTS.nothing, decision: answer("needs_person", "architecture_check_not_verified") }),
    recordWith({ id: 5, issue: 5, head: second, decision: answer("needs_person", "architecture_check_not_verified") }),
    recordWith({ id: 6, issue: 6, entry: REPORTS.accounts_differ, decision: answer("needs_person", "architecture_check_not_verified") }),
    recordWith({ id: 7, issue: 7, settings: declaring(ADVISORY), entry: REPORTS.failed }),
    recordWith({ id: 8, issue: 8, repo: "example/other", settings: LEGACY }),
    recordWith({ id: 9, issue: 9, repo: "example/other", settings: LEGACY }),
    recordWith({ id: 10, issue: 10, repo: "example/other", settings: LEGACY }),
    // Two records from before version 12: one of a repo that declared a check and passed it, one of a repo that declared none.
    { ...recordWith({ id: 11, issue: 11, status: false }), record_version: 11 },
    { ...recordWith({ id: 12, issue: 12, repo: "example/other", settings: LEGACY, status: false }), record_version: 10 },
  ];
  const found = breakdown(records);
  // Adoption: of the ten runs whose record says, seven were of a repo that declares a check.
  assert.deepEqual(found.adoption, {
    runs: 12,
    known: 10,
    declared: 7,
    unconfigured: 3,
    not_known: 2,
    coverage: 0.7,
    by_requirement: { required: 6, advisory: 1, held_as_required: 0, none: 3, unknown: 2 },
    by_repo: { "example/other": { runs: 4, known: 3, declared: 0, unconfigured: 3, not_known: 1 }, "example/service": { runs: 8, known: 7, declared: 7, unconfigured: 0, not_known: 1 } },
  });
  assert.deepEqual(found.states, { tries: 12, unconfigured: 3, missing: 1, inconclusive: 1, stale: 1, failed: 2, verified_passed: 2, unknown: 2 });
  // The pass rate: of the four tries with a verified result for the head, two passed. The three declared
  // checks with no verified result are in neither number, and neither are the unconfigured or the unknown.
  assert.deepEqual(found.results, { verified: 4, passed: 2, failed: 2, pass_rate: 0.5, declared_without_verified_result: { missing: 1, inconclusive: 1, stale: 1 } });
  assert.notEqual(found.adoption.coverage, found.results.pass_rate);
  // The older record that held a passing report is not counted as a pass, and the older unconfigured one is not counted as unconfigured.
  const rows = [...found.by_try].sort((a, b) => a.issue - b.issue);
  assert.deepEqual(rows.filter((row) => row.state === "unknown").map((row) => [row.issue, row.requirement, row.reason]), [[11, "unknown", "not_recorded"], [12, "unknown", "not_recorded"]]);
  assert.deepEqual(Object.keys(rows[0]), ["try", "issue", "requirement", "state", "reason"]);
  assert.deepEqual(rows[0], { try: "example/service#1#1#1", issue: 1, requirement: "required", state: "verified_passed", reason: "exit_status_zero" });
  assert.deepEqual(rows.map((row) => row.state), ["verified_passed", "verified_passed", "failed", "missing", "stale", "inconclusive", "failed", "unconfigured", "unconfigured", "unconfigured", "unknown", "unknown"]);
});

test("with nothing to count, the two figures are not known: never zero, and never a pass", () => {
  const none = breakdown([]);
  assert.deepEqual(none.adoption, { runs: 0, known: 0, declared: 0, unconfigured: 0, not_known: 0, coverage: null, by_requirement: { required: 0, advisory: 0, held_as_required: 0, none: 0, unknown: 0 }, by_repo: {} });
  assert.deepEqual(none.results, { verified: 0, passed: 0, failed: 0, pass_rate: null, declared_without_verified_result: { missing: 0, inconclusive: 0, stale: 0 } });
  // Only older records: every run is "not known", and there is still no coverage and no pass rate.
  const older = breakdown([{ ...recordWith({ id: 1, status: false }), record_version: 11 }]);
  assert.deepEqual([older.adoption.known, older.adoption.not_known, older.adoption.coverage, older.results.pass_rate], [0, 1, null, null]);
  // Only unconfigured repos: coverage is a known zero, and the pass rate is still not known.
  const unconfigured = breakdown([recordWith({ id: 1, settings: LEGACY })]);
  assert.deepEqual([unconfigured.adoption.coverage, unconfigured.results.pass_rate], [0, null]);
  // Only checks with no verified result: adoption is known, and the pass rate is not.
  const missing = breakdown([recordWith({ id: 1, entry: REPORTS.skipped, decision: answer("needs_person", "architecture_check_not_verified") })]);
  assert.deepEqual([missing.adoption.coverage, missing.results.verified, missing.results.pass_rate], [1, 0, null]);
});

test("a status in a record file is read through the record's own reader: made-up words and an unbacked pass read as unknown", () => {
  const good = recordWith({ id: 1 });
  const edit = (status) => ({ ...good, tries: [{ ...good.tries[0], check_evidence: { ...good.tries[0].check_evidence, architecture_status: status } }] });
  const claimed = { ...good.tries[0].check_evidence.architecture_status };
  // The block says a pass, and the entry beside it was edited to say a failure.
  const failedEntry = { ...good, tries: [{ ...good.tries[0], check_evidence: { ...good.tries[0].check_evidence, checks: good.tries[0].check_evidence.checks.map((check) => (check.name === "architecture" ? { ...check, outcome: "failed" } : check)) } }] };
  assert.deepEqual(breakdown([failedEntry]).results, { verified: 0, passed: 0, failed: 0, pass_rate: null, declared_without_verified_result: { missing: 0, inconclusive: 0, stale: 0 } });
  assert.equal(breakdown([failedEntry]).by_try[0].state, "unknown");
  const odd = breakdown([edit({ ...claimed, requirement: MARKER, state: `${MARKER} passed`, reason: MARKER })]);
  assert.deepEqual(odd.by_try[0], { try: "example/service#1#1#1", issue: 7, requirement: "unknown", state: "unknown", reason: "not_recorded" });
  assert.equal(JSON.stringify(odd).includes(MARKER), false);
});

test("the scorecard's summary has a section for it, with the two figures in separate lines", () => {
  const card = scorecard({ records: [recordWith({ id: 1, issue: 1 }), recordWith({ id: 2, issue: 2, entry: REPORTS.failed, decision: answer("try_again", "architecture_check_failed") }), recordWith({ id: 3, issue: 3, repo: "example/other", settings: LEGACY }), { ...recordWith({ id: 4, issue: 4, status: false }), record_version: 11 }], cutoff: CUTOFF });
  const text = scorecardMarkdown(card);
  assert.match(text, /^### Architecture checks$/m);
  assert.match(text, /^- Adoption, by run: 2 of 3 runs whose record says were of a repo that declares a check\. Coverage: 0\.6667\. Unconfigured: 1\. Not known: 1\.$/m);
  assert.match(text, /^- Requirement, by run: required 2, advisory 0, held as required 0, none 1, unknown 1$/m);
  assert.match(text, /^- State, by try: unconfigured 1, missing 0, inconclusive 0, stale 0, failed 1, verified passed 1, unknown 1\. Tries: 4\.$/m);
  assert.match(text, /^- Verified results, by try: 1 passed and 1 failed, for the pull request head\. Pass rate among those 2: 0\.5\.$/m);
  assert.match(text, /^- Declared, with no verified result: missing 0, inconclusive 0, stale 0\. These are in neither figure\.$/m);
  assert.match(text, /^\| example\/service#4#1#1 \| unknown \| unknown \| not recorded \|$/m);
  assert.match(text, /^\| example\/other#3#1#1 \| none \| unconfigured \| nothing declared \|$/m);
  // With nothing to count, the figures say so.
  const empty = scorecardMarkdown(scorecard({ records: [], cutoff: CUTOFF }));
  assert.match(empty, /^- Adoption, by run: 0 of 0 runs whose record says were of a repo that declares a check\. Coverage: not known\. Unconfigured: 0\. Not known: 0\.$/m);
  assert.match(empty, /Pass rate among those 0: not known\.$/m);
});
