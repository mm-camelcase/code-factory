// Tests for the metrics reader: the library against values worked out by hand, and the command against the real policy.
// The command tests that replay need the `opa` binary: set OPA to its path, or have it on PATH.
// Fixtures, under fixtures/metrics/:
//   public/  the two public run records, unchanged
//   cohort/  one made-up month in example/service: issues 42 to 47, plus a rehearsal (50) and a labelled fixture (51)
//   edges/   two made-up issues in example/library, a repo with no production delivery
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HEADLINE, MEASURES, METRICS_VERSION, STATUSES, project, replayPlan, scorecard, scorecardMarkdown } from "../lib/metrics.mjs";
import { buildRecord, RECORD_VERSION } from "../lib/record.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures", "metrics");
const command = join(here, "..", "bin", "metrics.mjs");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

const filesIn = (folder) => readdirSync(join(fixtures, folder)).sort().map((name) => join(fixtures, folder, name));
const readRecords = (folder) => filesIn(folder).map((file) => JSON.parse(readFileSync(file, "utf8")));
const readEvents = (file) => readFileSync(join(fixtures, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

const PUBLIC = readRecords("public");
const COHORT = { records: readRecords("cohort/records"), observations: readEvents("cohort/observations.jsonl"), cutoff: "2026-12-10T00:00:00Z", window: { from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" } };
const EDGES = { records: readRecords("edges/records"), observations: readEvents("edges/observations.jsonl"), cutoff: "2026-12-10T00:00:00Z" };
const SERVICE = "example/service";

// Stands in for the policy replay, so the library tests need no opa: every answer recorded under `version` comes back as recorded.
function echoReplay(records, version = "0.3.0") {
  const recorded = new Map(records.flatMap((record) => record.tries.map((entry) => [`${record.repo}#${record.run.id}#${record.run.attempt}#${entry.try}`, entry.gate?.decision])));
  return { policy_version: version, answers: Object.fromEntries(replayPlan(records, version).map(({ key }) => [key, { ...recorded.get(key) }])) };
}
const cohortCard = (change = {}) => scorecard({ ...COHORT, replay: echoReplay(COHORT.records), ...change });
const scopeOf = (card, name) => card.scopes.find((scope) => scope.scope === name);
const rowOf = (card, scope, id) => [...scopeOf(card, scope).headline, ...scopeOf(card, scope).measures].find((row) => row.id === id);
const real = (id, change) => rowOf(cohortCard(change), "practice/window", id);
const event = (event_id, kind, ids, value, extra = {}) => ({ metrics_version: 1, event_id, kind, at: "2026-11-15T00:00:00Z", repo: SERVICE, ...ids, source: "owner", ...extra, value });
const flagged = (card, flag) => card.flags.filter((entry) => entry.flag === flag).map((entry) => entry.ref);

// The command replays against this repo's own policy, and only the answers that policy version gave.
// The fixtures carry answers given by 0.3.0. These copies carry the local version in its place, so the
// command tests still replay after the policy moves on. They are copies for a test, not records of anything.
const RECORDED_UNDER = "0.3.0";
const localPolicy = readFileSync(join(here, "..", "..", "policy", "gate.rego"), "utf8").match(/^policy_version := "([^"]+)"/m)[1];
function underLocalPolicy(folder) {
  const copy = mkdtempSync(join(tmpdir(), "factory-metrics-local-"));
  for (const file of filesIn(folder)) {
    const text = readFileSync(file, "utf8").replaceAll(`"policy_version": "${RECORDED_UNDER}"`, `"policy_version": "${localPolicy}"`);
    writeFileSync(join(copy, file.split("/").at(-1)), text);
  }
  return copy;
}

// --- the two public records ---

test("the two public records, read twice, are two workflow attempts, two author tries and two passing checks", () => {
  const once = scorecard({ records: PUBLIC, cutoff: "2026-12-27T23:59:59Z" });
  const twice = scorecard({ records: [...PUBLIC, ...PUBLIC], cutoff: "2026-12-27T23:59:59Z" });
  assert.deepEqual(twice.inputs.records, { read: 4, skipped: 0, unique: 2, repeated: 2, conflicting: 0 });
  assert.deepEqual(twice.scopes.map((scope) => scope.scope), ["practice/undated"]);
  const { counts } = twice.scopes[0];
  assert.equal(counts.issues, 2);
  assert.equal(counts.workflow_attempts.total, 2);
  assert.equal(counts.tries.author, 2);
  assert.equal(counts.configured_checks.passed, 2);
  assert.deepEqual(counts.gate_answers, { try_again: 0, would_merge: 1, needs_person: 1, refused: 0, none: 0 });
  // The recorded author spend is the sum of what the two records hold, and nothing else.
  const recorded = PUBLIC.flatMap((record) => record.tries).reduce((total, entry) => total + entry.agent.spent_usd, 0);
  assert.equal(counts.recorded_author_spend_usd, Number(recorded.toFixed(4)));
  assert.equal(counts.author_tries_with_spend, 2);
  assert.deepEqual(twice.scopes, once.scopes);
});

test("the public records give no estimate of human effort, of total cost or of correctness", () => {
  const card = scorecard({ records: PUBLIC, replay: echoReplay(PUBLIC), cutoff: "2026-12-27T23:59:59Z" });
  const row = (id) => rowOf(card, "practice/undated", id);
  for (const id of ["H01", "M09", "M12"]) {
    assert.equal(row(id).value, null, id);
    assert.equal(row(id).status, "unavailable", id);
  }
  assert.equal(row("M12").numerator, null);
  assert.equal(row("M12").detail.valued_human_cost_usd, null);
  assert.ok(row("M12").missing_evidence.includes("an agreed rate for human time: none is assumed"));
  assert.ok(row("M12").missing_evidence.includes("reviewer cost for every started issue: a zero has to be stated"));
  assert.ok(row("H01").missing_evidence.includes("an intake eligibility decision for 2 issues"));
  // One approval and no independent label: unavailable, 0 of 1 assessed. Not a zero.
  const m04 = row("M04");
  assert.deepEqual([m04.value, m04.numerator, m04.denominator, m04.eligible, m04.observed, m04.missing, m04.status], [null, null, 0, 1, 0, 1, "unavailable"]);
  // Neither author try stopped at a limit. That is a measured zero: both records say why the run ended.
  const m13 = row("M13");
  assert.deepEqual([m13.value, m13.numerator, m13.denominator, m13.status], [0, 0, 2, "observed"]);
  assert.match(scorecardMarkdown(card), /This is author spend only\. It is not the total cost\./);
});

test("the command replays a public decision only under the policy version that gave it, and only reads its input files", { skip: !hasOpa }, () => {
  const before = filesIn("public").map((file) => createHash("sha256").update(readFileSync(file)).digest("hex"));
  const input = mkdtempSync(join(tmpdir(), "factory-metrics-in-"));
  for (const file of filesIn("public")) {
    for (const copy of ["first", "second"]) copyFileSync(file, join(input, `${copy}-${file.split("/").at(-1)}`));
  }
  const out = mkdtempSync(join(tmpdir(), "factory-metrics-out-"));
  execFileSync(process.execPath, [command, "--records", input, "--cutoff", "2026-12-27T23:59:59Z", "--out", out], { env: { ...process.env, OPA: opa } });
  const card = JSON.parse(readFileSync(join(out, "scorecard.json"), "utf8"));
  assert.equal(card.metrics_version, METRICS_VERSION);
  assert.equal(card.local_policy_version, localPolicy);
  assert.equal(card.inputs.records.unique, 2);
  // Both public answers were given by 0.3.0. The local policy is a later one, and it does not stand in for it.
  assert.notEqual(localPolicy, RECORDED_UNDER);
  const m17 = rowOf(card, "practice/undated", "M17");
  assert.deepEqual([m17.value, m17.status], [null, "unavailable"]);
  assert.deepEqual(m17.detail, { facts_missing: 0, policy_version_differs: 2, replay_errors: 0, replay_not_run: 0 });
  // The same saved facts, in copies that carry the local version: both answers come back as recorded.
  const sameOut = mkdtempSync(join(tmpdir(), "factory-metrics-out-"));
  execFileSync(process.execPath, [command, "--records", underLocalPolicy("public"), "--cutoff", "2026-12-27T23:59:59Z", "--out", sameOut], { env: { ...process.env, OPA: opa } });
  const same = rowOf(JSON.parse(readFileSync(join(sameOut, "scorecard.json"), "utf8")), "practice/undated", "M17");
  assert.deepEqual([same.value, same.numerator, same.denominator, same.eligible, same.status], [1, 2, 2, 2, "observed"]);
  assert.match(readFileSync(join(sameOut, "scorecard.md"), "utf8"), /\| M17 \| Policy decision reproducibility \| 1 \| 2 \/ 2 \| 2 of 2 \| observed \|/);
  assert.deepEqual(filesIn("public").map((file) => createHash("sha256").update(readFileSync(file)).digest("hex")), before);
  assert.deepEqual(readdirSync(input).sort(), ["first-weather-13.json", "first-weather-15.json", "second-weather-13.json", "second-weather-15.json"]);
});

// --- the output convention ---

test("every scope shows the three headline measures first, then all 18 rows, each in the output convention", () => {
  const card = cohortCard();
  const keys = ["id", "name", "definition_version", "scope", "window", "cutoff", "unit", "value", "numerator", "denominator", "eligible", "observed", "missing", "status", "missing_evidence", "detail"];
  assert.deepEqual(card.scopes.map((scope) => scope.scope), ["practice/window", "rehearsal/undated", "fixture/undated"]);
  for (const scope of card.scopes) {
    assert.deepEqual(scope.headline.map((row) => row.id), HEADLINE);
    assert.deepEqual(scope.measures.map((row) => row.id), MEASURES.map((measure) => measure.id).filter((id) => id.startsWith("M")));
    assert.equal(scope.measures.length, 18);
    for (const row of [...scope.headline, ...scope.measures]) {
      assert.deepEqual(Object.keys(row), keys, row.id);
      assert.ok(STATUSES.includes(row.status), row.id);
      assert.equal(row.definition_version, 1);
      assert.equal(row.cutoff, COHORT.cutoff);
      assert.deepEqual(row.window, scope.scope.endsWith("/window") ? COHORT.window : { from: null, to: null });
      assert.equal(row.missing, row.eligible - row.observed, row.id);
      // No value without a status that stands behind it, and no gap without its evidence named.
      if (["unavailable", "pending", "not_applicable"].includes(row.status)) assert.equal(row.value, null, row.id);
      if (row.status === "unavailable") assert.ok(row.missing_evidence.length > 0, row.id);
    }
  }
  const text = scorecardMarkdown(card);
  assert.equal(text.match(/### Headline measures/g).length, 3);
  assert.ok(text.indexOf("### Headline measures") < text.indexOf("### All 18 measures"));
});

test("with nothing to read, the headline measures and all 18 rows are still there, and none has a value", () => {
  const card = scorecard({ cutoff: "2026-12-27T00:00:00Z" });
  assert.equal(card.scopes.length, 1);
  const rows = [...card.scopes[0].headline, ...card.scopes[0].measures];
  assert.equal(rows.length, 21);
  for (const row of rows) assert.deepEqual([row.value, row.status, row.missing_evidence.length > 0], [null, "unavailable", true], row.id);
});

// --- counting rules, on issue 42: a failed first try, a successful second try, then a rerun of the workflow ---

test("one issue is counted once, with every attempt's tries and spend, and no first-try credit", () => {
  const only42 = { records: COHORT.records.filter((record) => record.task.issue === 42), observations: COHORT.observations.filter((one) => one.issue === 42) };
  const card = scorecard({ ...only42, cutoff: COHORT.cutoff });
  const { counts } = scopeOf(card, "practice/window");
  assert.equal(counts.issues, 1);
  assert.equal(counts.workflow_attempts.total, 2); // run 1001, attempts 1 and 2
  assert.equal(counts.tries.total, 3);
  // Every try of both attempts is charged: the failed first try, the retry and the rerun.
  const spent = only42.records.flatMap((record) => record.tries.map((entry) => entry.agent.spent_usd));
  assert.equal(spent.length, 3);
  assert.equal(counts.recorded_author_spend_usd, Number(spent.reduce((total, usd) => total + usd, 0).toFixed(4)));
  const m01 = rowOf(card, "practice/window", "M01");
  assert.deepEqual([m01.numerator, m01.denominator, m01.value], [1, 1, 1]); // delivered once, not once per attempt
  // The accepted commit is the second try's. The first try's commit was never accepted, so it gets no credit.
  const m02 = rowOf(card, "practice/window", "M02");
  assert.deepEqual([m02.numerator, m02.denominator, m02.value], [0, 1, 0]);
});

test("an interrupted start with no final record stays visible, and its outcome stays unknown", () => {
  const { counts } = scopeOf(cohortCard(), "practice/window");
  assert.deepEqual(counts.workflow_attempts, { total: 7, with_final_record: 5, no_final_record: 1, blocked_as_duplicate: 1, start_observed: 6 });
  assert.equal(real("M01").detail.open, 1); // issue 43
  assert.equal(real("M02").missing, 1); // its first try has no known outcome, so it is neither a hit nor a miss
  assert.ok(real("M13").missing_evidence.includes("a final record for 1 workflow start"));
  // Without the cost observation that names the run, its author spend is not known, and neither is the total.
  const m12 = real("M12", { observations: COHORT.observations.filter((one) => one.event_id !== "co-43-author") });
  assert.deepEqual([m12.value, m12.status, m12.detail.known_of_wanted.author], [null, "unavailable", "6 of 7"]);
});

// --- every formula, against a value worked out by hand from the cohort fixtures ---

test("by hand: H01, M01 and M02 on the eligible cohort", () => {
  // Eligible: 42, 43, 44, 45, 46. Issue 47 is not eligible.
  // Accepted and merged: 42, 44, 45. Of those, 42 and 45 have a passing independent check on the accepted commit.
  // Minutes on the eligible issues: 30 + 15, 10, 45, 20 and 0, which is 120 minutes, or 2 hours.
  const h01 = real("H01");
  assert.deepEqual([h01.numerator, h01.denominator, h01.value, h01.eligible, h01.observed], [2, 2, 1, 5, 5]);
  assert.equal(h01.status, "partial"); // issue 44's accepted commit has no independent check
  const m01 = real("M01");
  assert.deepEqual([m01.numerator, m01.denominator, m01.value, m01.observed, m01.status], [3, 5, 0.6, 3, "partial"]);
  assert.deepEqual(m01.detail, { completed: 3, stopped: 0, open: 1, unstarted: 1 });
  // Started: 42, 43, 44, 45. First tries: 42 miss (the second try's commit was accepted), 43 not known, 44 miss (not accepted), 45 hit.
  const m02 = real("M02");
  assert.deepEqual([m02.numerator, m02.denominator, m02.value, m02.eligible, m02.status], [1, 3, 0.3333, 4, "partial"]);
});

test("by hand: M03, M04 and M05 from assessments of the exact commit", () => {
  // One refusal (issue 47), labelled as a justified refusal.
  const m03 = real("M03");
  assert.deepEqual([m03.numerator, m03.denominator, m03.value, m03.status], [1, 1, 1, "observed"]);
  // Two would_merge answers: issue 42's second try (labelled right) and issue 44's first try (labelled needs_person).
  const m04 = real("M04");
  assert.deepEqual([m04.numerator, m04.denominator, m04.value, m04.status], [1, 2, 0.5, "observed"]);
  // Two referrals: the rerun on issue 42 (no label) and issue 45 (labelled justified).
  const m05 = real("M05");
  assert.deepEqual([m05.numerator, m05.denominator, m05.value, m05.eligible, m05.status], [0, 1, 0, 2, "partial"]);
});

test("by hand: M06, M07 and M08", () => {
  // First candidates: 42 failed its independent check, 44 failed, 45 passed.
  const m06 = real("M06");
  assert.deepEqual([m06.numerator, m06.denominator, m06.value, m06.status], [1, 3, 0.3333, "observed"]);
  assert.deepEqual(m06.detail, { final_candidates_passed: 2, final_candidates_conclusive: 2 });
  // Killed 30 + 18 = 48. Killed, survived and uncovered: 40 + 20 = 60.
  const m07 = real("M07");
  assert.deepEqual([m07.numerator, m07.denominator, m07.value, m07.eligible, m07.observed], [48, 60, 0.8, 3, 2]);
  assert.deepEqual(m07.detail, { reports: 2, timed_out: 2, errors: 1, excluded: 3 });
  // Four distinct findings: one repeated (counted once), one not adjudicated. Of the three adjudicated, two are confirmed.
  const m08 = real("M08");
  assert.deepEqual([m08.numerator, m08.denominator, m08.value, m08.eligible], [2, 3, 0.6667, 4]);
});

test("by hand: M09, M10, M11 and M18, the minutes and the durations", () => {
  // Minutes per issue: 45, 10, 45, 20, 0, 5. Total 125. Median of 0, 5, 10, 20, 45, 45 is 15.
  const m09 = real("M09");
  assert.deepEqual([m09.value, m09.detail.median_per_issue, m09.observed, m09.status], [125, 15, 6, "observed"]);
  // Issue created to first acceptance, in hours: 24 (issue 42), 25 (44), 27 (45). Queue to the first start: 2, 1, 0.5, 1, 0.5.
  const m10 = real("M10");
  assert.deepEqual([m10.value, m10.observed, m10.eligible], [25, 3, 6]);
  assert.deepEqual(m10.detail, { sample: 3, waiting: 3, queue_hours_median: 1, queue_sample: 5 });
  // Issue created to the first successful production deployment: 30 hours (42) and 32 (44). Issue 45 is accepted and waits.
  const m11 = real("M11");
  assert.deepEqual([m11.value, m11.detail.sample, m11.detail.waiting], [31, 2, 1]);
  // One incident restored after 2.5 hours. One still open.
  const m18 = real("M18");
  assert.deepEqual([m18.value, m18.detail.sample, m18.detail.unresolved, m18.status], [2.5, 1, 1, "partial"]);
});

test("by hand: M12 counts every cost once, failed work included", () => {
  // Every amount the fixture holds for issues 42 to 47, each taken once: the six recorded author tries, the author
  // cost of the start with no record, and the other parts stated for the five started issues.
  const inCohort = (issue) => issue >= 42 && issue <= 47;
  const recorded = COHORT.records.filter((record) => inCohort(record.task.issue)).flatMap((record) => record.tries.map((entry) => entry.agent.spent_usd));
  const stated = COHORT.observations.filter((one) => one.kind === "cost" && inCohort(one.issue)).flatMap((one) => Object.values(one.value.usd));
  assert.deepEqual([recorded.length, stated.length], [6, 5 * 4 + 1]);
  const direct = [...recorded, ...stated].reduce((total, usd) => total + usd, 0);
  // All 125 active minutes, valued at the hourly rate agreed in the fixture.
  const human = (125 * COHORT.observations.find((one) => one.kind === "human_rate").value.usd_per_hour) / 60;
  const m12 = real("M12");
  assert.equal(m12.numerator, Number((direct + human).toFixed(4)));
  assert.equal(m12.denominator, 3); // accepted: 42, 44, 45
  assert.equal(m12.value, Number(((direct + human) / 3).toFixed(4)));
  assert.equal(m12.detail.known_direct_spend_usd, Number(direct.toFixed(4)));
  assert.equal(m12.detail.valued_human_cost_usd, human);
  assert.deepEqual(m12.detail.known_of_wanted, { author: "7 of 7", reviewer: "5 of 5", runner: "5 of 5", infrastructure: "5 of 5", repair: "5 of 5", human: "6 of 6" });
  assert.equal(m12.detail.provisional, true); // repair observation is still open on two merged changes
});

test("by hand: M13 and M14", () => {
  // Six author tries. Five say why they stopped, and one of those hit the turn limit.
  const m13 = real("M13");
  assert.deepEqual([m13.numerator, m13.denominator, m13.value, m13.eligible, m13.status], [1, 5, 0.2, 6, "partial"]);
  assert.deepEqual(m13.detail, { stopped_by_turn_limit: 1, stopped_by_spend_limit: 0, workflow_timeouts: null });
  // Seven starts. Six carry the duplicate guard's decision, and one of those was blocked.
  const m14 = real("M14");
  assert.deepEqual([m14.value, m14.eligible, m14.observed, m14.status], [1, 7, 6, "partial"]);
  assert.deepEqual(m14.detail, { blocked: ["example/service#1006#1 repeats run 1003"] }); // the start, and the run it repeats
});

test("each of the agent's limit words is counted under its own limit, and no other stop is", () => {
  // The same public try, ending in turn. Its result has two fields for the reason, and the record keeps whichever it finds.
  const endings = ["completed", "max_turns", "error_max_turns", "budget_exhausted", "error_max_budget_usd", "api_error"];
  const records = endings.map((ending, index) => {
    const record = structuredClone(PUBLIC[0]);
    record.run.id = 9000 + index;
    record.tries[0].agent.stopped_because = ending;
    return record;
  });
  const m13 = rowOf(scorecard({ records, cutoff: COHORT.cutoff }), "practice/undated", "M13");
  assert.deepEqual([m13.numerator, m13.denominator, m13.value, m13.status], [4, 6, 0.6667, "observed"]);
  assert.deepEqual(m13.detail, { stopped_by_turn_limit: 2, stopped_by_spend_limit: 2, workflow_timeouts: null });
});

test("by hand: M15 and M16 count a merged change only after its follow-up window and a stated result", () => {
  // Merged on 3, 7 and 11 November. At the cutoff of 10 December the first two windows are over and the third is not.
  const m15 = real("M15");
  assert.deepEqual([m15.numerator, m15.denominator, m15.value, m15.eligible, m15.status], [1, 2, 0.5, 3, "partial"]);
  assert.deepEqual(m15.detail, { follow_up_days: 30, pending: 1 });
  // Issue 44's follow-up does not say whether a repair was needed, so only issue 42 counts here.
  const m16 = real("M16");
  assert.deepEqual([m16.numerator, m16.denominator, m16.value, m16.status], [0, 1, 0, "partial"]);
  // Ten days later the third window is over too, and nothing has been stated for it: it is missing, not clean.
  const later = real("M15", { cutoff: "2026-12-20T00:00:00Z" });
  assert.deepEqual([later.denominator, later.detail.pending, later.missing], [2, 0, 1]);
});

test("by hand: M17 counts exact matches among the answers that could be replayed", () => {
  // Six recorded answers. One has no facts on record and one was given by policy 0.2.0, so four can be replayed.
  const m17 = real("M17");
  assert.deepEqual([m17.numerator, m17.denominator, m17.value, m17.eligible, m17.status], [4, 4, 1, 6, "partial"]);
  assert.deepEqual(m17.detail, { facts_missing: 1, policy_version_differs: 1, replay_errors: 0, replay_not_run: 0 });
  // One replay gives another reason and one fails: three replayed, two exact.
  const replay = echoReplay(COHORT.records);
  replay.answers[`${SERVICE}#1003#1#1`].reason = "another_reason";
  replay.answers[`${SERVICE}#1001#1#1`] = null;
  const shaky = real("M17", { replay });
  assert.deepEqual([shaky.numerator, shaky.denominator, shaky.value, shaky.detail.replay_errors], [2, 3, 0.6667, 1]);
});

// --- policy replay ---

test("an answer from another policy version is not replayed, and the current policy does not stand in", () => {
  assert.deepEqual(replayPlan(PUBLIC, "0.4.0"), []);
  assert.equal(replayPlan(PUBLIC, "0.3.0").length, 2);
  // Even when a caller hands over answers for them, they are not counted as replayed.
  const answers = Object.fromEntries(PUBLIC.map((record) => [`${record.repo}#${record.run.id}#1#1`, { ...record.outcome, policy_version: "0.4.0" }]));
  const card = scorecard({ records: PUBLIC, replay: { policy_version: "0.4.0", answers }, cutoff: "2026-12-27T23:59:59Z" });
  const m17 = rowOf(card, "practice/undated", "M17");
  assert.deepEqual([m17.value, m17.denominator, m17.eligible, m17.status], [null, 0, 2, "unavailable"]);
  assert.equal(m17.detail.policy_version_differs, 2);
  assert.match(m17.missing_evidence.join(" "), /the policy files of the recorded version for 2 answers: the local policy is 0\.4\.0, and it is not used in their place/);
});

test("without a replay, reproducibility is unavailable and says that none was run", () => {
  const m17 = rowOf(scorecard({ records: PUBLIC, cutoff: "2026-12-27T23:59:59Z" }), "practice/undated", "M17");
  assert.deepEqual([m17.value, m17.status, m17.detail.replay_not_run], [null, "unavailable", 2]);
  assert.ok(m17.missing_evidence.includes("a policy replay: none was run"));
});

test("the command replays only what the local policy version gave, and reordered input files give the same bytes", { skip: !hasOpa }, () => {
  const run = (records, observations) => {
    const out = mkdtempSync(join(tmpdir(), "factory-metrics-out-"));
    execFileSync(process.execPath, [command, "--records", records, "--observations", observations, "--cutoff", COHORT.cutoff, "--from", COHORT.window.from, "--to", COHORT.window.to, "--out", out], { env: { ...process.env, OPA: opa } });
    return { json: readFileSync(join(out, "scorecard.json"), "utf8"), text: readFileSync(join(out, "scorecard.md"), "utf8") };
  };
  const records = underLocalPolicy("cohort/records");
  const straight = run(records, join(fixtures, "cohort", "observations.jsonl"));
  const m17 = rowOf(JSON.parse(straight.json), "practice/window", "M17");
  assert.deepEqual([m17.numerator, m17.denominator, m17.eligible], [4, 4, 6]);
  assert.deepEqual(m17.detail, { facts_missing: 1, policy_version_differs: 1, replay_errors: 0, replay_not_run: 0 });
  // The same files, read in the opposite order.
  const shuffled = mkdtempSync(join(tmpdir(), "factory-metrics-in-"));
  const files = readdirSync(records).sort().map((name) => join(records, name));
  files.forEach((file, index) => copyFileSync(file, join(shuffled, `${String(files.length - index).padStart(2, "0")}.json`)));
  const lines = readFileSync(join(fixtures, "cohort", "observations.jsonl"), "utf8").split("\n").filter(Boolean).reverse();
  writeFileSync(join(shuffled, "observations.jsonl"), `${lines.join("\n")}\n`);
  assert.deepEqual(run(shuffled, join(shuffled, "observations.jsonl")), straight);
});

test("when opa cannot run, the scorecard is still written and says no replay was run", () => {
  const out = mkdtempSync(join(tmpdir(), "factory-metrics-out-"));
  execFileSync(process.execPath, [command, "--records", join(fixtures, "public"), "--cutoff", "2026-12-27T23:59:59Z", "--out", out], { env: { ...process.env, OPA: join(out, "no-such-opa") }, stdio: "pipe" });
  const card = JSON.parse(readFileSync(join(out, "scorecard.json"), "utf8"));
  assert.equal(card.local_policy_version, null);
  assert.equal(rowOf(card, "practice/undated", "M17").status, "unavailable");
});

test("the command needs a cutoff, and a cutoff has to be a UTC time", () => {
  const out = mkdtempSync(join(tmpdir(), "factory-metrics-out-"));
  const run = (...extra) => spawnSync(process.execPath, [command, "--records", join(fixtures, "public"), "--out", out, ...extra], { encoding: "utf8", env: { ...process.env, OPA: opa } });
  assert.equal(run().status, 1);
  assert.match(run().stderr, /--cutoff is needed/);
  assert.equal(run("--cutoff", "yesterday").status, 1);
  assert.deepEqual(readdirSync(out), []);
  assert.throws(() => scorecard({ records: PUBLIC, cutoff: "2026-12-27" }), /"cutoff" has to be a UTC time/);
});

// --- assessments ---

test("an incorrect approval still counts after a corrected commit is merged", () => {
  // Issue 44: the gate said would_merge on the first commit and the owner's label says needs_person.
  // A corrected commit was then accepted and merged. The issue is completed, and the first answer is still wrong.
  const card = cohortCard();
  assert.equal(real("M04").numerator, 1);
  assert.equal(real("M01").detail.completed, 3);
  // The label made on the corrected commit says would_merge. It cannot clear the first proposal: it is flagged and not used.
  assert.deepEqual(flagged(card, "assessment_of_another_commit"), ["as-44-fix"]);
  const withoutTheFirstLabel = real("M04", { observations: COHORT.observations.filter((one) => one.event_id !== "as-44") });
  assert.deepEqual([withoutTheFirstLabel.numerator, withoutTheFirstLabel.denominator], [0, 1]);
});

test("a mandatory higher-risk referral stays justified when the owner later merges the change", () => {
  // Issue 45 was sent to a person for its risk tier, labelled as justified, then accepted and merged by the owner.
  assert.deepEqual([real("M05").numerator, real("M05").detail.mandatory_referrals], [0, 1]);
  // Even a label that says it should have merged does not make a mandatory referral avoidable.
  const relabelled = COHORT.observations.map((one) => (one.event_id === "as-45" ? { ...one, value: { expected: "would_merge" } } : one));
  assert.deepEqual([real("M05", { observations: relabelled }).numerator, real("M05", { observations: relabelled }).denominator], [0, 1]);
  // A referral that was not mandatory, labelled the same way, is avoidable: the rerun on issue 42.
  const avoidable = [...COHORT.observations, event("as-42-rerun", "decision_assessed", { issue: 42, run_id: 1001, run_attempt: 2, try: 1 }, { expected: "would_merge" })];
  assert.deepEqual([real("M05", { observations: avoidable }).numerator, real("M05", { observations: avoidable }).denominator], [1, 2]);
});

test("rehearsals, labelled fixtures and real runs never share a total", () => {
  const card = cohortCard();
  const answers = (scope) => scopeOf(card, scope).counts.gate_answers;
  assert.equal(answers("practice/window").would_merge, 2);
  assert.equal(answers("rehearsal/undated").would_merge, 1);
  assert.equal(answers("fixture/undated").refused, 1);
  assert.equal(answers("practice/window").refused, 1);
  // The must-refuse fixture was refused. That is shown in the fixture scope and does not touch the real refusal rate.
  assert.deepEqual(rowOf(card, "fixture/undated", "M03").detail, { labelled_must_refuse: 1, of_those_refused: 1 });
  assert.deepEqual([real("M03").numerator, real("M03").denominator], [1, 1]);
  assert.equal(scopeOf(card, "rehearsal/undated").counts.recorded_author_spend_usd, null);
  assert.equal(card.scopes.reduce((total, scope) => total + scope.counts.issues, 0), 8);
});

// --- repeats, conflicts, corrections, order ---

test("the same record or observation read twice changes nothing", () => {
  const twice = cohortCard({ records: [...COHORT.records, ...COHORT.records], observations: [...COHORT.observations, ...COHORT.observations] });
  assert.deepEqual(twice.scopes, cohortCard().scopes);
  assert.deepEqual([twice.inputs.records.repeated, twice.inputs.observations.repeated, twice.flags.length], [7, 60, 1]);
});

test("a copy of a record or observation that differs is flagged, and neither copy is used", () => {
  const changed = structuredClone(COHORT.records.find((record) => record.run.id === 1003));
  changed.tries[0].gate.decision.result = "needs_person";
  const card = cohortCard({ records: [...COHORT.records, changed], observations: [...COHORT.observations, { ...COHORT.observations.find((one) => one.event_id === "hm-47"), value: { minutes: 500 } }] });
  assert.deepEqual(flagged(card, "conflicting_record"), [`${SERVICE}#1003#1`]);
  assert.deepEqual(flagged(card, "conflicting_observation"), ["hm-47"]);
  assert.equal(card.inputs.records.conflicting, 1);
  assert.equal(scopeOf(card, "practice/window").counts.workflow_attempts.with_final_record, 4);
  assert.equal(rowOf(card, "practice/window", "M09").observed, 5); // issue 47's minutes are not known any more
});

test("a correction replaces only the event it names, and only from the time it was made", () => {
  // Issue 43's 25 minutes were corrected to 10 before the cutoff. Issue 42's 30 were corrected to 40 after it.
  assert.equal(real("M09").value, 125);
  assert.equal(real("M09", { cutoff: "2026-12-20T00:00:00Z" }).value, 135);
  const card = cohortCard();
  assert.deepEqual([card.inputs.observations.superseded, card.inputs.observations.after_cutoff], [1, 1]);
  // Without the correction, the first entry stands.
  assert.equal(real("M09", { observations: COHORT.observations.filter((one) => one.event_id !== "hm-43-fix") }).value, 140);
  const stray = cohortCard({ observations: [...COHORT.observations, event("hm-stray", "human_minutes", { issue: 45 }, { minutes: 1 }, { supersedes: "no-such-event" })] });
  assert.deepEqual(flagged(stray, "supersedes_nothing_known"), ["hm-stray"]);
});

test("inputs in another order give the same bytes, as JSON and as Markdown", () => {
  const shuffle = (list) => list.map((item, index) => [(index * 37) % list.length, item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
  const straight = cohortCard();
  for (const other of [cohortCard({ records: [...COHORT.records].reverse(), observations: [...COHORT.observations].reverse() }), cohortCard({ records: shuffle(COHORT.records), observations: shuffle(COHORT.observations) })]) {
    assert.equal(JSON.stringify(other), JSON.stringify(straight));
    assert.equal(scorecardMarkdown(other), scorecardMarkdown(straight));
  }
});

test("an issue whose intake falls outside the window is left out and counted, and one with no intake date is undated", () => {
  // The window starts at the very time of issue 44's intake and ends at the very time of issue 47's.
  const card = cohortCard({ window: { from: "2026-11-06T09:10:00Z", to: "2026-11-13T09:10:00Z" } });
  // Issues 44, 45 and 46 are inside: the start is included. Issues 42 and 43 are before it. Issue 47 is at the end, which is not included.
  assert.equal(scopeOf(card, "practice/window").counts.issues, 3);
  assert.equal(card.inputs.issues_outside_window, 3);
  const undated = cohortCard({ observations: COHORT.observations.filter((one) => one.event_id !== "in-45") });
  assert.equal(scopeOf(undated, "practice/undated").counts.issues, 1);
  assert.equal(scopeOf(undated, "practice/window").counts.issues, 5);
});

// --- the edge cases, each told apart ---

test("no assessments, no accepted issue, a missing price, zero minutes, an open follow-up window and no deployments each show differently", () => {
  const card = scorecard({ ...EDGES, replay: echoReplay(EDGES.records) });
  const row = (id) => rowOf(card, "practice/window", id);
  // No assessments: two approvals, none assessed. Unavailable, not zero.
  assert.deepEqual([row("M04").value, row("M04").eligible, row("M04").observed, row("M04").status], [null, 2, 0, "unavailable"]);
  // No accepted issue: one was explicitly not accepted, so completion is a measured zero. Cost per accepted issue has nothing to divide by.
  assert.deepEqual([row("M01").value, row("M01").numerator, row("M01").denominator, row("M01").observed], [0, 0, 2, 1]);
  assert.deepEqual([row("M12").value, row("M12").denominator, row("M12").status], [null, 0, "unavailable"]);
  assert.ok(row("M12").missing_evidence.includes("an accepted issue: acceptance of a named commit"));
  // A missing price: one reviewer cost has no amount, and no rate for human time was agreed. The known spend is shown, the total is not.
  assert.ok(row("M12").missing_evidence.includes("reviewer cost for every started issue: a zero has to be stated"));
  assert.ok(row("M12").missing_evidence.includes("an agreed rate for human time: none is assumed"));
  assert.deepEqual([row("M12").numerator, row("M12").detail.known_of_wanted.reviewer, row("M12").detail.valued_human_cost_usd], [null, "1 of 2", null]);
  assert.equal(row("M12").detail.known_direct_spend_usd, Number((0.04 + 0.06 + 0.01 + 0.01 + 0.01).toFixed(4)));
  // Zero minutes, stated: the minutes are a measured zero, and a rate per hour cannot be worked out.
  assert.deepEqual([row("M09").value, row("M09").status], [0, "observed"]);
  assert.deepEqual([row("H01").value, row("H01").denominator, row("H01").status], [null, 0, "unavailable"]);
  assert.ok(row("H01").missing_evidence.includes("active time above zero: with zero minutes there is no rate per hour"));
  // A follow-up window that is not over: pending, with nothing counted yet.
  assert.deepEqual([row("M15").value, row("M15").status, row("M15").detail.pending], [null, "pending", 1]);
  assert.equal(row("M16").status, "pending");
  // A repo with no production delivery: not applicable, which is not the same as unavailable.
  assert.deepEqual([row("M11").status, row("M18").status], ["not_applicable", "not_applicable"]);
  assert.deepEqual(row("M11").missing_evidence, []);
  // Without that statement about the repo, the same rows are unavailable and say what is missing.
  const unstated = scorecard({ ...EDGES, observations: EDGES.observations.filter((one) => one.kind !== "repo_delivery") });
  assert.equal(rowOf(unstated, "practice/window", "M11").status, "unavailable");
});

// --- what leaves the reader ---

test("titles, summaries, account names, an owner's reasons and links stay out of the scorecard", () => {
  const card = cohortCard();
  const written = JSON.stringify(card) + scorecardMarkdown(card);
  assert.match(JSON.stringify(COHORT), /MARKER-ISSUE-TITLE.*MARKER-AGENT-SUMMARY.*MARKER-REVIEW-PROSE/s); // they are in the inputs
  for (const marker of ["MARKER", "https://", "missing_required_test", "src/"]) assert.equal(written.includes(marker), false, marker);
  // A model id is reported with its usage, and only in the form of an id. See usage.test.mjs.
  assert.deepEqual(scopeOf(card, "practice/window").usage.author.models, ["example-author-model"]);
  const kept = JSON.stringify(project(COHORT.records.find((record) => record.run.id === 1003)), (key, value) => (key === "facts" ? undefined : value));
  for (const marker of ["MARKER", "https://", "url", "summary", "started_by", "title"]) assert.equal(kept.includes(marker), false, marker);
});

test("a version 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 or 13 record is read as a version 2 record is, and a later version is not read", () => {
  // Version 3 adds one gate fact and one settings list. Version 4 adds check_evidence. Version 6 adds the kinds of
  // protected path. The reader takes none of them. Version 5 adds how the agent step and the run ended, and version 7
  // adds the reviewer's token counts. The reader takes those where it finds them, whatever the number says,
  // so the same content reads the same under each of these versions.
  // Version 8 adds the size of the change. The reader does not take it.
  // Version 9 adds the size budget. The reader does not take it.
  // Version 10 keeps less of the task, the agent's result and the review. The reader took none of what it leaves out.
  // Version 11 adds a target repo's architecture check, for a repo that declares one. The reader does not take it.
  // Version 12 adds where that check stands on each try. The reader takes it where it finds it. These records
  // hold none, so under every version their tries read as unknown: see architecture-status.test.mjs.
  // Version 13 adds a test the author asked for, for a repo that switches such requests on. The reader takes it where
  // it finds it. These records hold none: see author-tests.test.mjs.
  const asVersion = (version) => PUBLIC.map((record) => ({ ...record, record_version: version }));
  const read = (records) => JSON.stringify(scorecard({ records, observations: [], cutoff: "2026-12-27T00:00:00Z" }));
  assert.equal(read(asVersion(3)), read(PUBLIC));
  assert.equal(read(asVersion(4)), read(PUBLIC));
  assert.equal(read(asVersion(5)), read(PUBLIC));
  assert.equal(read(asVersion(6)), read(PUBLIC));
  assert.equal(read(asVersion(7)), read(PUBLIC));
  assert.equal(read(asVersion(8)), read(PUBLIC));
  assert.equal(read(asVersion(9)), read(PUBLIC));
  assert.equal(read(asVersion(10)), read(PUBLIC));
  assert.equal(read(asVersion(11)), read(PUBLIC));
  assert.equal(read(asVersion(12)), read(PUBLIC));
  assert.equal(read(asVersion(13)), read(PUBLIC));
  assert.notEqual(read(asVersion(14)), read(PUBLIC));
  const later = scorecard({ records: asVersion(14), observations: [], cutoff: "2026-12-27T00:00:00Z" });
  assert.deepEqual([later.inputs.records.read, later.inputs.records.skipped, later.inputs.records.unique], [2, 2, 0]);
});

test("what version 6 adds to a record changes nothing the reader takes from it", () => {
  // Version 6 adds the kinds of protected path to each gate answer, a protected list to the saved
  // settings, and the file a new file was copied from. The scorecard is the same with and without them.
  const withKinds = PUBLIC.map((record) => ({
    ...record,
    record_version: 6,
    outcome: record.outcome && { ...record.outcome, protections: ["repo_list"] },
    tries: record.tries.map((entry) => ({ ...entry, gate: entry.gate && { ...entry.gate, decision: { ...entry.gate.decision, protections: ["repo_list"] } } })),
  }));
  const read = (records) => JSON.stringify(scorecard({ records, observations: [], cutoff: "2026-12-27T00:00:00Z" }));
  assert.equal(read(withKinds), read(PUBLIC));
  const kept = project(withKinds[0]);
  assert.deepEqual(Object.keys(kept.tries[0].decision), ["result", "reason", "tier", "policy_version"]);
});

test("a version 13 record, as the pipeline writes one today, is read: each try keeps its own answer", () => {
  const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.5.0" });
  const head = "c1".repeat(20);
  const done = { job: "success", hand_over_accepted: true, finished: true, complete: true };
  // Try 1 was written and sent back. Try 2 was interrupted, so the run's outcome is try 2's answer.
  const record = buildRecord({
    run: { id: 2001, attempt: 1, url: "https://example.test/run/2001" },
    repo: SERVICE,
    startedBy: "owner",
    factoryCommit: "f00",
    task: { number: 60, title: "A made-up task", url: "https://example.test/60" },
    tries: [
      { try: 1, agent: { mode: "model" }, apply: { files: ["src/a"], head_commit: head, pull_request: 12, completion: done }, checks: { passed: false }, gate: { facts: { tries: 1, agent: { job: "success", hand_over_accepted: true, finished: true } }, decision: answer("try_again", "checks_failed") } },
      { try: 2, agent: { mode: "model", finished: false }, apply: { files: [], completion: { ...done, finished: false, complete: false } }, gate: { facts: { tries: 2, agent: { job: "success", hand_over_accepted: true, finished: false } }, decision: answer("needs_person", "agent_run_interrupted") } },
    ],
  });
  assert.equal(record.record_version, RECORD_VERSION);
  assert.equal(record.record_version, 13);
  const card = scorecard({ records: [record], observations: [], cutoff: "2026-12-27T00:00:00Z" });
  assert.deepEqual([card.inputs.records.read, card.inputs.records.skipped, card.inputs.records.unique], [1, 0, 1]);
  const kept = project(record);
  assert.deepEqual(kept.tries.map((entry) => [entry.decision.result, entry.decision.reason]), [["try_again", "checks_failed"], ["needs_person", "agent_run_interrupted"]]);
  assert.deepEqual(kept.tries.map((entry) => entry.head), [head, null]);
  // Of what version 5 added, the reader keeps how the run ended, as the record's `terminal` says it.
  // The outcome, the last decision and the last published commit are not carried.
  assert.deepEqual(kept.ended, { try: 2, stage: "agent", reason: "agent_run_interrupted", next: "decide_on_pull_request" });
  for (const field of ["terminal", "last_decision", "last_published_commit", "outcome"]) assert.equal(field in kept, false, field);
  assert.equal(replayPlan([record], "0.5.0").length, 2);
});

test("the check command's result still comes from checks.passed, whatever a version 4 record's evidence says", () => {
  // Evidence is for the comment and the record. A pass written only there is not counted as a passing check.
  const evidence = (outcome) => ({ decided_at: "2026-12-27T12:04:48Z", checks: [{ name: "factory_check_command", source: "factory_checks_job", tested_commit: null, started_at: null, finished_at: null, outcome }], repo_ci: "not_read" });
  const withTry = (change) => PUBLIC.map((record) => ({ ...record, record_version: 4, tries: record.tries.map((entry) => ({ ...entry, ...change })) }));
  const counted = (records) => scorecard({ records, observations: [], cutoff: "2026-12-27T00:00:00Z" }).scopes[0].counts.configured_checks;
  assert.deepEqual(counted(withTry({ check_evidence: evidence("failed") })), counted(PUBLIC));
  assert.deepEqual(counted(withTry({ checks: null, check_evidence: evidence("passed") })), { passed: 0, failed: 0, not_run: 2 });
  assert.equal(project(withTry({ checks: null, check_evidence: evidence("passed") })[0]).tries[0].checks, null);
});

test("a record or observation that does not fit is counted and not read", () => {
  const records = [...PUBLIC, null, { ...PUBLIC[0], record_version: 1 }, { ...PUBLIC[0], repo: "not a repo | name" }, { ...PUBLIC[0], task: null, run: { id: 9, attempt: 1 } }];
  const observations = [
    null,
    "text",
    event("", "human_minutes", { issue: 13 }, { minutes: 5 }),
    event("free text | id", "human_minutes", { issue: 13 }, { minutes: 5 }),
    event("bad-kind", "made_up_kind", { issue: 13 }, { minutes: 5 }),
    { ...event("bad-time", "human_minutes", { issue: 13 }, { minutes: 5 }), at: "27 December 2026" },
    { ...event("bad-version", "human_minutes", { issue: 13 }, { minutes: 5 }), metrics_version: 2 },
    event("no-commit", "change_accepted", { issue: 13 }, { accepted: true }),
    { ...event("unknown-issue", "human_minutes", { issue: 999 }, { minutes: 5 }), repo: PUBLIC[0].repo },
  ];
  const card = scorecard({ records, observations, cutoff: "2026-12-27T23:59:59Z" });
  assert.deepEqual(card.inputs.records, { read: 6, skipped: 3, unique: 3, repeated: 0, conflicting: 0 });
  assert.deepEqual(flagged(card, "record_without_issue"), [`${PUBLIC[0].repo}#9#1`]);
  assert.deepEqual([card.inputs.observations.read, card.inputs.observations.invalid, card.inputs.observations.used], [9, 8, 1]);
  assert.deepEqual(flagged(card, "observation_for_unknown_issue"), ["unknown-issue"]);
  assert.equal(card.scopes[0].counts.issues, 2);
  assert.equal(rowOf(card, "practice/undated", "M09").value, null);
});

test("the library reads no file, clock, network or process, and imports nothing from bin", () => {
  const sourceOf = (name) => readFileSync(join(here, "..", "lib", name), "utf8");
  const source = sourceOf("metrics.mjs");
  // Three imports: the reader of the record's own check evidence, the shape of a test the author asked for, and the gate's answers.
  assert.deepEqual(source.match(/^import .*$/gm), ['import { readEvidence, REQUIREMENTS, STATES, statusOf } from "./architecture-status.mjs";', 'import { shapeAuthorTest } from "./author-test.mjs";', 'import { RESULTS } from "./decision.mjs";']);
  for (const reach of ["node:", "Date.now", "new Date", "fetch(", "process.", "import("]) assert.equal(source.includes(reach), false, reach);
  // The same holds for every file those three bring in, however far the imports go. Each is a file of lib/.
  const seen = new Set(["metrics.mjs"]);
  const waiting = ["metrics.mjs"];
  while (waiting.length > 0) {
    for (const [, from] of sourceOf(waiting.pop()).matchAll(/^import [^;]* from "([^"]+)";$/gm)) {
      assert.match(from, /^\.\/[a-z-]+\.mjs$/, from);
      if (!seen.has(from.slice(2))) waiting.push(from.slice(2));
      seen.add(from.slice(2));
    }
  }
  assert.deepEqual([...seen].sort(), ["architecture-status.mjs", "architecture.mjs", "author-test.mjs", "checks.mjs", "decision.mjs", "free-text.mjs", "metrics.mjs", "text.mjs"]);
  for (const name of seen) {
    assert.equal((sourceOf(name).match(/^import /gm) ?? []).length, (sourceOf(name).match(/^import [^;]* from "\.\/[a-z-]+\.mjs";$/gm) ?? []).length, name);
    for (const reach of ["node:", "Date.now", "new Date", "fetch(", "process.", "import("]) assert.equal(sourceOf(name).includes(reach), false, `${name}: ${reach}`);
  }
});
