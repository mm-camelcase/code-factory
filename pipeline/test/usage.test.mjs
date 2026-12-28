// Tests for model usage and for how a run ended: what the record keeps for each try, and what the metrics reader reports.
// Every record here is made up and built by the pipeline's own record builder, except the two public records under
// fixtures/metrics/public/. No amount is written in this file. The made-up records borrow their amounts from the
// made-up cohort fixture, and every expected total is worked out from the records a test reads.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { project, scorecard, scorecardMarkdown } from "../lib/metrics.mjs";
import { buildRecord, RECORD_VERSION } from "../lib/record.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures", "metrics");
const recordBin = join(here, "..", "bin", "record.mjs");
const metricsBin = join(here, "..", "bin", "metrics.mjs");
const readFolder = (folder) => readdirSync(join(fixtures, folder)).sort().map((name) => JSON.parse(readFileSync(join(fixtures, folder, name), "utf8")));
const PUBLIC = readFolder("public");
const COHORT = readFolder("cohort/records");
const COHORT_EVENTS = readFileSync(join(fixtures, "cohort", "observations.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

// Borrowed from the made-up cohort fixture: distinct amounts, a stated zero and one set of limits.
const SPENT = [...new Set(COHORT.flatMap((record) => record.tries.map((entry) => entry.agent?.spent_usd)).filter((usd) => usd > 0))];
const NOTHING = COHORT_EVENTS.find((one) => one.kind === "cost").value.usd.infrastructure;
const LIMITS = COHORT[0].tries[0].agent.limits;

const REPO = "example/notes";
const MARK = "MARKER-NOT-FOR-THE-SCORECARD";
const AUTHOR = "made-up-author-model";
const REVIEWER = "made-up-reviewer-model";
const CUTOFF = "2026-12-27T00:00:00Z";
const commit = (pair) => pair.repeat(20);
const passed = { passed: true, exit_code: 0 };
const failed = { passed: false, exit_code: 1 };
const ended = { job: "success", hand_over_accepted: true, finished: true };
// No policy has this version, so the command never replays these made-up answers.
const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.0.0" });
const authorRun = (change = {}) => ({ hand_over_version: 1, place: "github-hosted", mode: "model", finished: true, exit_code: 0, models: [AUTHOR], turns: 6, spent_usd: SPENT[0], stopped_because: "completed", tool_calls_denied: 0, limits: LIMITS, summary: `${MARK} agent`, ...change });
const modelReview = (head, change = {}) => ({ verdict: "approve", commit: head, mode: "model", model: REVIEWER, summary: `${MARK} review`, problems: [], tokens: { input: 1200, output: 300 }, ...change });
const handOver = { version: 1, place: "github-hosted", accepted: true, problems: [] };
const applied = (head, pullRequest) => ({ files: ["src/a"], lines: { added: 1, removed: 0 }, scan: { key_found: false }, hand_over: handOver, completion: { ...ended, complete: true }, head_commit: head, pull_request: pullRequest });
const gated = (number, decision, agent = ended) => ({ facts: { tries: number, agent }, decision });
const recordOf = (id, issue, tries) =>
  buildRecord({
    run: { id, attempt: 1, url: `https://example.test/runs/${id}` },
    repo: REPO,
    startedBy: "owner",
    factoryCommit: "f00",
    task: { number: issue, title: `${MARK} title`, url: `https://example.test/issues/${issue}` },
    tries,
  });

// One try: written, checked, reviewed by a model and recommended.
const ONE = recordOf(7001, 71, [
  { try: 1, agent: authorRun(), apply: applied(commit("a1"), 31), checks: passed, review: modelReview(commit("a1")), gate: gated(1, answer("would_merge", "low_risk_all_clear")) },
]);
// A retry: the first try's checks failed, and the second try was recommended.
const RETRY = recordOf(7002, 72, [
  { try: 1, agent: authorRun({ spent_usd: SPENT[1] }), apply: applied(commit("b1"), 32), checks: failed, gate: gated(1, answer("try_again", "checks_failed")) },
  { try: 2, agent: authorRun({ spent_usd: SPENT[2] }), apply: applied(commit("b2"), 32), checks: passed, review: modelReview(commit("b2"), { tokens: { input: 2000, output: 500 } }), gate: gated(2, answer("would_merge", "low_risk_all_clear")) },
]);
// A stopped run: the second try's agent job was cancelled and left no result file.
// A job that ran into its time limit would leave the same, and the record cannot tell the two apart.
const cutOff = { job: "cancelled", hand_over_accepted: false };
const STOPPED = recordOf(7003, 73, [
  { try: 1, agent: authorRun(), apply: applied(commit("c1"), 33), checks: passed, review: modelReview(commit("c1"), { verdict: "changes_requested", problems: [{ file: "src/a", note: `${MARK} problem` }], tokens: { input: 1500, output: 400 } }), gate: gated(1, answer("try_again", "reviewer_objection")) },
  { try: 2, agent: null, apply: { hand_over: { version: null, place: null, accepted: false, problems: ["there is no readable result file"] }, completion: { ...cutOff, complete: false } }, gate: gated(2, answer("needs_person", "agent_run_interrupted"), cutOff) },
]);
// A second try was due and left nothing at all. The last answer any gate gave is the first try's "try again".
const NO_ANSWER = recordOf(7004, 74, [
  { try: 1, agent: authorRun({ spent_usd: SPENT[1] }), apply: applied(commit("d1"), 34), checks: failed, gate: gated(1, answer("try_again", "checks_failed")) },
]);
// Stopped at a limit: the agent's own result names the limit.
const unfinished = { ...ended, finished: false };
const limitStop = (id, issue, word, usd) =>
  recordOf(id, issue, [
    { try: 1, agent: authorRun({ finished: false, spent_usd: usd, stopped_because: word }), apply: { hand_over: handOver, completion: { ...unfinished, complete: false } }, gate: gated(1, answer("needs_person", "agent_run_interrupted"), unfinished) },
  ]);
const AT_TURNS = limitStop(7005, 75, "error_max_turns", SPENT[2]);
const AT_SPEND = limitStop(7006, 76, "error_max_budget_usd", SPENT[0]);
// Missing usage: the author's result gave no spend, no model and no stop reason, and the reviewer's API refused the call.
const MISSING = recordOf(7007, 77, [
  { try: 1, agent: authorRun({ models: [], spent_usd: null, stopped_because: "" }), apply: applied(commit("e1"), 37), checks: passed, review: { verdict: null, summary: "", problems: [], note: "the reviewer's API answered 429 (insufficient_quota)", mode: "model", commit: commit("e1") }, gate: gated(1, answer("needs_person", "no_review")) },
]);
// A rehearsal: fixture files in place of both models.
const REHEARSAL = recordOf(7008, 78, [
  { try: 1, agent: { hand_over_version: 1, place: "github-hosted", mode: "rehearsal", finished: true, note: "no model was called" }, apply: applied(commit("f1"), 38), checks: passed, review: { verdict: "approve", summary: "Fine.", problems: [], mode: "rehearsal", commit: commit("f1") }, gate: gated(1, answer("would_merge", "low_risk_all_clear")) },
]);
const WITH_MODELS = [ONE, RETRY, STOPPED, NO_ANSWER, AT_TURNS, AT_SPEND, MISSING];

// What the owner observed afterwards. Issue 71 was assessed and merged as it was recommended.
// On issue 72 the owner pushed one more commit, merged that one, and assessed that one.
const event = (event_id, kind, ids, value) => ({ metrics_version: 1, event_id, kind, at: "2026-12-20T00:00:00Z", repo: REPO, ...ids, source: "owner", value });
const OWNER = [
  event("as-71", "decision_assessed", { issue: 71, run_id: 7001, run_attempt: 1, try: 1, commit: commit("a1") }, { expected: "would_merge" }),
  event("mg-71", "merged", { issue: 71, commit: commit("a1") }, {}),
  event("as-72-later", "decision_assessed", { issue: 72, run_id: 7002, run_attempt: 1, try: 2, commit: commit("b9") }, { expected: "would_merge" }),
  event("mg-72", "merged", { issue: 72, commit: commit("b9") }, {}),
];

const read = (records, observations = []) => scorecard({ records, observations, cutoff: CUTOFF });
const scopeOf = (card, name) => card.scopes.find((scope) => scope.scope === name);
const rowOf = (scope, id) => [...scope.headline, ...scope.measures].find((row) => row.id === id);
const spentIn = (records) => records.flatMap((record) => record.tries).map((entry) => entry.agent?.spent_usd).filter(Number.isFinite);
const total = (amounts) => Number(amounts.reduce((sum, usd) => sum + usd, 0).toFixed(4));
const tryRow = (scope, key) => scope.usage.tries.find((row) => row.try === `${REPO}#${key}`);
const runRow = (scope, key) => scope.endings.by_run.find((row) => row.run === `${REPO}#${key}`);
const proposalRow = (scope, key) => scope.endings.by_run.flatMap((row) => row.proposals).find((row) => row.try === `${REPO}#${key}`);
const withModels = (observations = OWNER) => scopeOf(read([...WITH_MODELS, REHEARSAL], observations), "practice/undated");

test("the borrowed amounts are enough to tell the made-up tries apart", () => {
  assert.ok(SPENT.length >= 3);
  assert.ok(SPENT.every((usd) => Number.isFinite(usd) && usd > NOTHING));
  assert.ok(Number.isFinite(NOTHING) && !NOTHING);
  assert.ok(Number.isInteger(LIMITS.max_turns) && Number.isFinite(LIMITS.cap_usd));
});

// --- the record ---

test("the record keeps the reviewer's token counts with each try, as the reviewer's API reported them", () => {
  assert.equal(ONE.record_version, RECORD_VERSION);
  assert.deepEqual(ONE.tries[0].review.tokens, { input: 1200, output: 300 });
  // The first try of the retry had no review. The second had one.
  assert.deepEqual(RETRY.tries.map((entry) => entry.review?.tokens ?? null), [null, { input: 2000, output: 500 }]);
  // The rest of the review is what the record's allowlist keeps. Since version 10 the reviewer's summary is not
  // among it: `words` says what became of the reviewer's words, and `left_out` names what was not kept.
  assert.deepEqual(Object.keys(ONE.tries[0].review), ["verdict", "commit", "mode", "model", "tokens", "note", "words", "left_out"]);
  assert.deepEqual(ONE.tries[0].review.left_out, ["summary"]);
  // The model ids, the limits and the stop reason were already in the record, and they are still kept.
  assert.deepEqual([ONE.tries[0].agent.models, ONE.tries[0].agent.limits, ONE.tries[0].agent.stopped_because, ONE.tries[0].review.model], [[AUTHOR], LIMITS, "completed", REVIEWER]);
});

test("a token count that is not known is kept as not known, and a reported zero is kept as zero", () => {
  const kept = (tokens) => recordOf(7100, 71, [{ try: 1, agent: authorRun(), apply: applied(commit("a1"), 31), checks: passed, review: modelReview(commit("a1"), { tokens }), gate: gated(1, answer("would_merge", "low_risk_all_clear")) }]).tries[0].review.tokens;
  assert.deepEqual(kept({ input: 0, output: 0 }), { input: 0, output: 0 });
  assert.deepEqual(kept({ input: 900, output: null }), { input: 900, output: null });
  assert.deepEqual(kept({ input: "900", output: 40 }), { input: null, output: 40 });
  for (const unknown of [undefined, null, {}, { input: null, output: null }, { input: -1, output: 1.5 }, { input: Number.NaN, output: "40" }, "900", [900, 40]]) assert.equal(kept(unknown), null);
  // A verdict that comes from a rehearsal file has no counts, and neither has a call the reviewer's API refused.
  assert.equal(REHEARSAL.tries[0].review.tokens, null);
  assert.equal(MISSING.tries[0].review.tokens, null);
});

test("the record command carries the token counts from the review file into the record, and the reader reads that record", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-usage-"));
  const put = (path, value) => {
    mkdirSync(dirname(join(dir, "steps", path)), { recursive: true });
    writeFileSync(join(dir, "steps", path), JSON.stringify(value));
  };
  // The files each step leaves behind, in the places the record job finds them.
  put("task/task.json", { number: 71, title: "A made-up task", url: "https://example.test/issues/71" });
  put("try-1/change/agent.json", authorRun());
  put("try-1/apply/changed-files.json", { files: ["src/a"], lines: { added: 1, removed: 0 } });
  put("try-1/apply/completion.json", { ...ended, complete: true });
  put("try-1/apply/apply.json", { head_commit: commit("a1"), branch: "factory/issue-71", pull_request: 31 });
  put("try-1/checks/checks.json", passed);
  put("try-1/review/review.json", modelReview(commit("a1")));
  put("try-1/gate/facts.json", { tries: 1, agent: ended });
  put("try-1/gate/decision.json", answer("would_merge", "low_risk_all_clear"));
  const env = { ...process.env, GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: "7001", GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://example.test", GITHUB_ACTOR: "owner" };
  execFileSync(process.execPath, [recordBin, "--in", join(dir, "steps"), "--out", join(dir, "out"), "--factory-commit", "f00"], { env, stdio: "pipe" });
  const record = JSON.parse(readFileSync(join(dir, "out", "record.json"), "utf8"));
  assert.equal(record.record_version, RECORD_VERSION);
  assert.deepEqual(record.tries[0].review.tokens, { input: 1200, output: 300 });
  const { usage } = read([record]).scopes[0];
  assert.deepEqual([usage.reviewer.input_tokens, usage.reviewer.output_tokens, usage.reviewer.partial], [1200, 300, false]);
});

// --- usage, try by try ---

test("one try: its id, models, limits, stop reason, spend and token counts are reported together", () => {
  const scope = read([ONE]).scopes[0];
  assert.deepEqual(scope.usage.tries, [
    {
      try: `${REPO}#7001#1#1`,
      issue: 71,
      author: { models: [AUTHOR], max_turns: LIMITS.max_turns, spend_cap_usd: LIMITS.cap_usd, stop_reason: "completed", limit_reached: "none", agent_job: "success", spend_usd: SPENT[0] },
      reviewer: { model: REVIEWER, verdict: "approve", input_tokens: 1200, output_tokens: 300 },
    },
  ]);
  assert.deepEqual(scope.usage.author, { tries: 1, tries_with_spend: 1, spend_usd: SPENT[0], partial: false, starts_with_no_record: 0, models: [AUTHOR] });
  assert.deepEqual(scope.usage.reviewer, { reviews: 1, reviews_with_tokens: 1, input_tokens: 1200, output_tokens: 300, partial: false, models: [REVIEWER] });
});

test("a retry: the spend of both tries is summed, and each try keeps its own row", () => {
  const scope = read([RETRY]).scopes[0];
  assert.equal(scope.counts.issues, 1);
  assert.deepEqual(scope.usage.tries.map((row) => [row.try, row.author.spend_usd, row.reviewer?.input_tokens ?? null]), [
    [`${REPO}#7002#1#1`, SPENT[1], null],
    [`${REPO}#7002#1#2`, SPENT[2], 2000],
  ]);
  assert.deepEqual([scope.usage.author.tries, scope.usage.author.tries_with_spend, scope.usage.author.partial], [2, 2, false]);
  assert.equal(scope.usage.author.spend_usd, total(spentIn([RETRY])));
  // The first try had no review, so nothing is missing from the reviewer's total.
  assert.deepEqual(scope.usage.reviewer, { reviews: 1, reviews_with_tokens: 1, input_tokens: 2000, output_tokens: 500, partial: false, models: [REVIEWER] });
});

test("a stopped run: a try that left no result is still an author try, and the total is flagged as partial", () => {
  const scope = read([STOPPED]).scopes[0];
  // The second try's job was cut off. The author's model may have been called before that, so its spend is not known. It is not zero.
  assert.deepEqual(tryRow(scope, "7003#1#2").author, { models: [], max_turns: null, spend_cap_usd: null, stop_reason: null, limit_reached: "not_known", agent_job: "cancelled", spend_usd: null });
  assert.equal(tryRow(scope, "7003#1#2").reviewer, null);
  assert.deepEqual(scope.usage.author, { tries: 2, tries_with_spend: 1, spend_usd: total(spentIn([STOPPED])), partial: true, starts_with_no_record: 0, models: [AUTHOR] });
  // The plain counts and the cost row say the same: one of two.
  assert.deepEqual([scope.counts.tries.author, scope.counts.author_tries_with_spend, scope.counts.recorded_author_spend_usd], [2, 1, scope.usage.author.spend_usd]);
  const m12 = rowOf(scope, "M12");
  assert.deepEqual([m12.value, m12.status, m12.detail.known_of_wanted.author], [null, "unavailable", "1 of 2"]);
  assert.ok(m12.missing_evidence.includes("author spend for every author try, and for every start with no final record"));
  assert.match(scorecardMarkdown(read([STOPPED])), /from 1 of 2 author tries/);
});

test("a try that left no result is no author try when its job was skipped, or when the run is a rehearsal", () => {
  const without = (record, job) => {
    const changed = structuredClone(record);
    const last = changed.tries.at(-1);
    last.agent = null;
    last.apply.completion.job = job;
    last.gate.facts.agent.job = job;
    return changed;
  };
  // A skipped job did not run, so no model was called: nothing is missing from the total.
  const skipped = read([without(STOPPED, "skipped")]).scopes[0];
  assert.equal(tryRow(skipped, "7003#1#2").author, null);
  assert.deepEqual([skipped.usage.author.tries, skipped.usage.author.tries_with_spend, skipped.usage.author.partial], [1, 1, false]);
  assert.deepEqual([rowOf(skipped, "M13").eligible, rowOf(skipped, "M13").status], [1, "observed"]);
  // A result that does not say what made it may be a model's. Its try is an author try, and the spend it reports is counted.
  const unsaid = structuredClone(ONE);
  unsaid.tries[0].agent.mode = "not said";
  assert.deepEqual(read([unsaid]).scopes[0].usage.author, read([ONE]).scopes[0].usage.author);
  // A run the record marks as a rehearsal called no author model, whatever its tries left behind.
  const rehearsed = scopeOf(read([{ ...without(REHEARSAL, "failure"), rehearsal: true }]), "rehearsal/undated");
  assert.deepEqual([rehearsed.usage.author.tries, rehearsed.usage.tries[0].author, rehearsed.counts.tries.author], [0, null, 0]);
  // The same record without the mark is not known to be a rehearsal, and its try is counted as an author try.
  const unmarked = scopeOf(read([{ ...without(REHEARSAL, "failure"), rehearsal: false }]), "practice/undated");
  assert.deepEqual([unmarked.usage.author.tries, unmarked.usage.author.spend_usd, unmarked.usage.tries[0].author.agent_job], [1, null, "failure"]);
});

test("a start with no final record makes the author's total partial too", () => {
  const started = event("st-7050", "run_started", { issue: 71, run_id: 7050, run_attempt: 1 }, { rehearsal: false });
  const { usage } = read([ONE], [started]).scopes[0];
  assert.deepEqual([usage.author.tries, usage.author.tries_with_spend, usage.author.starts_with_no_record, usage.author.partial], [1, 1, 1, true]);
  // A start marked as a rehearsal called no model, so it leaves nothing out of the author's total. It is still a start with no record.
  const rehearsed = event("st-7051", "run_started", { issue: 71, run_id: 7051, run_attempt: 1 }, { rehearsal: true });
  const mixed = read([ONE], [rehearsed]).scopes.find((scope) => scope.usage.tries.length > 0);
  assert.equal(mixed.scope, "other/undated");
  assert.deepEqual([mixed.usage.author.starts_with_no_record, mixed.usage.author.partial, mixed.endings.runs.no_final_record], [0, false, 1]);
});

test("missing usage is not known, a reported zero is a zero, and the two never read alike", () => {
  const missing = read([MISSING]).scopes[0];
  assert.deepEqual(missing.usage.author, { tries: 1, tries_with_spend: 0, spend_usd: null, partial: false, starts_with_no_record: 0, models: [] });
  assert.deepEqual(missing.usage.reviewer, { reviews: 1, reviews_with_tokens: 0, input_tokens: null, output_tokens: null, partial: false, models: [] });
  assert.deepEqual(tryRow(missing, "7007#1#1").reviewer, { model: null, verdict: null, input_tokens: null, output_tokens: null });
  assert.deepEqual([tryRow(missing, "7007#1#1").author.stop_reason, tryRow(missing, "7007#1#1").author.limit_reached], [null, "not_known"]);
  assert.equal(missing.counts.recorded_author_spend_usd, null);
  // The same try, with a spend of nothing and counts of nothing reported.
  const zero = recordOf(7009, 79, [{ try: 1, agent: authorRun({ spent_usd: NOTHING }), apply: applied(commit("a9"), 39), checks: passed, review: modelReview(commit("a9"), { tokens: { input: 0, output: 0 } }), gate: gated(1, answer("would_merge", "low_risk_all_clear")) }]);
  const stated = read([zero]).scopes[0];
  assert.deepEqual([stated.usage.author.spend_usd, stated.usage.author.tries_with_spend, stated.usage.author.partial], [NOTHING, 1, false]);
  assert.deepEqual([stated.usage.reviewer.input_tokens, stated.usage.reviewer.output_tokens, stated.usage.reviewer.reviews_with_tokens], [0, 0, 1]);
  assert.notEqual(stated.usage.author.spend_usd, null);
  const text = scorecardMarkdown(read([MISSING]));
  assert.match(text, /Reported author spend: not known, for 1 author try\./);
  assert.match(text, /Reviewer tokens: not known, for 1 review by a model\./);
});

test("the totals over every made-up run are worked out from what the records hold, and say what is missing", () => {
  const { usage, counts } = withModels();
  // Nine author tries. Seven reported a spend. The cut-off try and the try with missing usage did not.
  assert.deepEqual([usage.author.tries, usage.author.tries_with_spend, usage.author.partial], [9, 7, true]);
  assert.equal(spentIn(WITH_MODELS).length, 7);
  assert.equal(usage.author.spend_usd, total(spentIn(WITH_MODELS)));
  assert.equal(counts.recorded_author_spend_usd, usage.author.spend_usd);
  // Four reviews by a model. Three came with counts: 1200 + 2000 + 1500 in, and 300 + 500 + 400 out.
  assert.deepEqual(usage.reviewer, { reviews: 4, reviews_with_tokens: 3, input_tokens: 4700, output_tokens: 1200, partial: true, models: [REVIEWER] });
  assert.equal(usage.tries.length, 9);
});

// --- how a run ended ---

test("the stage and the reason a run ended at are reported apart from the last answer the gate gave", () => {
  const scope = withModels();
  // One try, recommended: the run ended at the gate, with the gate's own reason.
  assert.deepEqual(runRow(scope, "7001#1"), {
    run: `${REPO}#7001#1`,
    issue: 71,
    tries: 1,
    retried: false,
    stopped: false,
    ended: { try: 1, stage: "gate", reason: "low_risk_all_clear", next: "merge_by_hand" },
    last_gate_answer: { try: 1, result: "would_merge", reason: "low_risk_all_clear" },
    proposals: [{ try: `${REPO}#7001#1#1`, commit: commit("a1"), gate_answer: "would_merge", recommended: true, merged_later: true, commit_changed: false, assessed: true, assessed_as: "would_merge" }],
  });
  // The second try was cut off: the run ended at the agent step, and the gate's last answer says so too.
  const stopped = runRow(scope, "7003#1");
  assert.deepEqual([stopped.tries, stopped.retried, stopped.stopped], [2, true, true]);
  assert.deepEqual(stopped.ended, { try: 2, stage: "agent", reason: "agent_run_interrupted", next: "decide_on_pull_request" });
  assert.deepEqual(stopped.last_gate_answer, { try: 2, result: "needs_person", reason: "agent_run_interrupted" });
  // The second try left nothing. The last gate answer is the first try's "try again", and it is not how the run ended.
  const silent = runRow(scope, "7004#1");
  assert.deepEqual([silent.tries, silent.retried, silent.stopped], [1, true, true]);
  assert.deepEqual(silent.ended, { try: 2, stage: "not_known", reason: "second_try_left_no_answer", next: "decide_on_pull_request" });
  assert.deepEqual(silent.last_gate_answer, { try: 1, result: "try_again", reason: "checks_failed" });
  // A run with no review ended at the review step, and it did not stop: the gate answered on finished work.
  assert.deepEqual([runRow(scope, "7007#1").ended.stage, runRow(scope, "7007#1").ended.reason, runRow(scope, "7007#1").stopped], ["review", "no_review", false]);
});

test("the runs of one scope are counted by how they ended, with retries and stopped runs", () => {
  const { endings } = withModels();
  assert.deepEqual(endings.runs, { with_final_record: 7, no_final_record: 0, retried: 3, stopped: 4, ending_not_recorded: 0 });
  assert.deepEqual(endings.ended_at, { agent: 3, gate: 2, not_known: 1, review: 1 });
  assert.deepEqual(endings.ended_because, { agent_run_interrupted: 3, low_risk_all_clear: 2, no_review: 1, second_try_left_no_answer: 1 });
  assert.deepEqual(endings.last_gate_answers, { try_again: 1, would_merge: 2, needs_person: 4, refused: 0, none: 0 });
});

test("recommended, merged later, commit changed and not assessed are separate observations of the exact commit", () => {
  const card = read([...WITH_MODELS, REHEARSAL], OWNER);
  const scope = scopeOf(card, "practice/undated");
  // Six tries had their change written as a commit. The gate recommended two of them.
  assert.deepEqual(scope.endings.proposals, { total: 6, recommended: 2, merged_later: 3, merge_not_observed: 3, commit_changed: 2, assessed: 1, not_assessed: 5 });
  // Issue 72: the gate recommended the second try's commit. A later commit was merged, and the owner assessed that one.
  // The assessment names another commit, so it is flagged and the recommendation stays not assessed.
  assert.deepEqual(proposalRow(scope, "7002#1#2"), { try: `${REPO}#7002#1#2`, commit: commit("b2"), gate_answer: "would_merge", recommended: true, merged_later: true, commit_changed: true, assessed: false, assessed_as: null });
  assert.deepEqual(card.flags.filter((flag) => flag.flag === "assessment_of_another_commit").map((flag) => flag.ref), ["as-72-later"]);
  // The first try of the same run was not recommended. The merge is seen on it too, with another commit.
  assert.deepEqual([proposalRow(scope, "7002#1#1").recommended, proposalRow(scope, "7002#1#1").merged_later, proposalRow(scope, "7002#1#1").commit_changed], [false, true, true]);
  // Nothing was observed after the stopped run. That is not known. It is not "not merged".
  assert.deepEqual([proposalRow(scope, "7003#1#1").merged_later, proposalRow(scope, "7003#1#1").commit_changed, proposalRow(scope, "7003#1#1").assessed], [null, null, false]);
  // An observation made after the cutoff changes nothing in a report made for that cutoff.
  const late = OWNER.map((one) => ({ ...one, at: "2026-12-28T00:00:00Z" }));
  assert.deepEqual(withModels(late).endings.proposals, { total: 6, recommended: 2, merged_later: 0, merge_not_observed: 6, commit_changed: 0, assessed: 0, not_assessed: 6 });
  // No rate is worked out from these counts.
  assert.equal(JSON.stringify(scope.endings).includes("rate"), false);
});

test("a rehearsal is kept apart from the runs written as runs with models, and shows no model usage", () => {
  const card = read([...WITH_MODELS, REHEARSAL], OWNER);
  assert.deepEqual(card.scopes.map((scope) => scope.scope), ["practice/undated", "rehearsal/undated"]);
  const rehearsal = scopeOf(card, "rehearsal/undated");
  assert.deepEqual(rehearsal.usage.author, { tries: 0, tries_with_spend: 0, spend_usd: null, partial: false, starts_with_no_record: 0, models: [] });
  assert.deepEqual(rehearsal.usage.reviewer, { reviews: 0, reviews_with_tokens: 0, input_tokens: null, output_tokens: null, partial: false, models: [] });
  assert.deepEqual(rehearsal.usage.tries, [{ try: `${REPO}#7008#1#1`, issue: 78, author: null, reviewer: null }]);
  assert.deepEqual(rehearsal.endings.runs, { with_final_record: 1, no_final_record: 0, retried: 0, stopped: 0, ending_not_recorded: 0 });
  assert.deepEqual(rehearsal.endings.proposals, { total: 1, recommended: 1, merged_later: 0, merge_not_observed: 1, commit_changed: 0, assessed: 0, not_assessed: 1 });
  // The rehearsal's try and its proposal are in no count of the other runs.
  assert.equal(scopeOf(card, "practice/undated").usage.tries.some((row) => row.try.includes("#7008#")), false);
  assert.equal(scopeOf(card, "practice/undated").endings.runs.with_final_record, 7);
});

// --- the budget measure ---

test("M13 counts a try that completed, a try stopped at a limit and a try with no stop reason apart", () => {
  const scope = withModels();
  // Nine author tries. Five completed. One stopped at the turn limit and one at the spend limit: their own results say so.
  // Two have no stop reason: the try whose job was cut off, and the try whose result gave none.
  const m13 = rowOf(scope, "M13");
  assert.deepEqual([m13.numerator, m13.denominator, m13.value, m13.eligible, m13.observed, m13.missing, m13.status], [2, 7, 0.2857, 9, 7, 2, "partial"]);
  assert.deepEqual(m13.detail, { stopped_by_turn_limit: 1, stopped_by_spend_limit: 1, workflow_timeouts: null });
  assert.ok(m13.missing_evidence.includes("a stop reason for each author try"));
  assert.ok(m13.missing_evidence.includes("workflow timeouts: the run record does not hold them"));
  const reached = (key) => tryRow(scope, key).author.limit_reached;
  assert.deepEqual([reached("7001#1#1"), reached("7005#1#1"), reached("7006#1#1"), reached("7003#1#2"), reached("7007#1#1")], ["none", "turns", "spend", "not_known", "not_known"]);
  assert.deepEqual([tryRow(scope, "7005#1#1").author.stop_reason, tryRow(scope, "7006#1#1").author.stop_reason], ["error_max_turns", "error_max_budget_usd"]);
});

test("a spend-limit stop is counted only when the agent's own result names it, never for a job that was cut off", () => {
  // The same cut-off try three ways: cancelled, failed, and with a result that spent up to its cap and gave no reason.
  const cut = (job, agent) => {
    const record = structuredClone(STOPPED);
    record.tries[1].agent = agent;
    record.tries[1].apply.completion.job = job;
    record.tries[1].gate.facts.agent.job = job;
    return record;
  };
  const atCap = authorRun({ finished: false, spent_usd: LIMITS.cap_usd, stopped_because: "" });
  for (const record of [cut("cancelled", null), cut("failure", null), cut("failure", atCap)]) {
    const scope = read([record]).scopes[0];
    const m13 = rowOf(scope, "M13");
    assert.deepEqual([m13.numerator, m13.denominator, m13.eligible, m13.detail.stopped_by_spend_limit, m13.detail.workflow_timeouts], [0, 1, 2, 0, null]);
    assert.equal(tryRow(scope, "7003#1#2").author.limit_reached, "not_known");
  }
  // With the agent's own word for it, the same try is a confirmed stop at the spend limit.
  const confirmed = read([cut("failure", { ...atCap, stopped_because: "error_max_budget_usd" })]).scopes[0];
  assert.deepEqual([rowOf(confirmed, "M13").numerator, rowOf(confirmed, "M13").denominator, rowOf(confirmed, "M13").detail.stopped_by_spend_limit], [1, 2, 1]);
  assert.deepEqual([tryRow(confirmed, "7003#1#2").author.limit_reached, tryRow(confirmed, "7003#1#2").author.agent_job], ["spend", "failure"]);
});

// --- older records, and the two public ones ---

test("an older record is still read, and what it does not hold is not known", () => {
  // A version 6 record says how the run ended, and holds no token counts.
  const asSix = (record) => ({ ...record, record_version: 6, tries: record.tries.map((entry) => ({ ...entry, review: entry.review && Object.fromEntries(Object.entries(entry.review).filter(([name]) => name !== "tokens")) })) });
  const six = read([ONE, RETRY].map(asSix));
  assert.deepEqual([six.inputs.records.read, six.inputs.records.skipped], [2, 0]);
  const scope = six.scopes[0];
  assert.deepEqual(scope.usage.reviewer, { reviews: 2, reviews_with_tokens: 0, input_tokens: null, output_tokens: null, partial: false, models: [REVIEWER] });
  assert.equal(scope.usage.author.spend_usd, total(spentIn([ONE, RETRY])));
  assert.deepEqual(scope.endings.runs, { with_final_record: 2, no_final_record: 0, retried: 1, stopped: 0, ending_not_recorded: 0 });
  // A version 4 record holds neither. Its last gate answer is still read from its tries.
  const asFour = (record) => {
    const { terminal: _terminal, last_decision: _last, last_published_commit: _published, ...older } = asSix(record);
    return { ...older, record_version: 4 };
  };
  const four = read([ONE, RETRY].map(asFour)).scopes[0];
  assert.deepEqual(four.endings.runs, { with_final_record: 2, no_final_record: 0, retried: 1, stopped: 0, ending_not_recorded: 2 });
  assert.deepEqual(four.endings.by_run.map((run) => [run.ended, run.stopped, run.last_gate_answer.result]), [[null, null, "would_merge"], [null, null, "would_merge"]]);
  assert.deepEqual([four.endings.ended_at, four.endings.ended_because], [{}, {}]);
  // The version the pipeline writes today is read, and the next one is not.
  assert.deepEqual(read([ONE]).inputs.records, { read: 1, skipped: 0, unique: 1, repeated: 0, conflicting: 0 });
  assert.equal(read([{ ...ONE, record_version: RECORD_VERSION + 1 }]).inputs.records.skipped, 1);
});

test("the two public records: the reported author spend is the sum of what they hold, and nothing else is inferred", () => {
  const card = read(PUBLIC);
  assert.deepEqual(card.scopes.map((scope) => scope.scope), ["practice/undated"]);
  const { usage, endings } = card.scopes[0];
  // The sum is worked out here from the two records, and compared with what the reader reports.
  const held = spentIn(PUBLIC);
  assert.equal(held.length, 2);
  assert.deepEqual(usage.author, { tries: 2, tries_with_spend: 2, spend_usd: total(held), partial: false, starts_with_no_record: 0, models: [...new Set(PUBLIC.flatMap((record) => record.tries[0].agent.models))].sort() });
  // Both are version 2 records. The reviewer's model is named, and its token counts are not known: no cost of review follows from them.
  assert.deepEqual(usage.reviewer, { reviews: 2, reviews_with_tokens: 0, input_tokens: null, output_tokens: null, partial: false, models: [PUBLIC[0].tries[0].review.model] });
  assert.equal(JSON.stringify(usage.reviewer).includes("usd"), false);
  assert.deepEqual(usage.tries.map((row) => [row.author.stop_reason, row.author.limit_reached, row.author.agent_job, row.reviewer.input_tokens]), [["completed", "none", null, null], ["completed", "none", null, null]]);
  // Neither record says how its run ended. The last gate answers are read from the tries.
  assert.deepEqual(endings.runs, { with_final_record: 2, no_final_record: 0, retried: 0, stopped: 0, ending_not_recorded: 2 });
  assert.deepEqual(endings.last_gate_answers, { try_again: 0, would_merge: 1, needs_person: 1, refused: 0, none: 0 });
  // One recommendation. Whether it was merged, and whether the owner agreed, was not observed: no agreement and no rate of success.
  assert.deepEqual(endings.proposals, { total: 2, recommended: 1, merged_later: 0, merge_not_observed: 2, commit_changed: 0, assessed: 0, not_assessed: 2 });
  const row = (id) => rowOf(card.scopes[0], id);
  assert.deepEqual([row("M12").value, row("M12").status, row("M04").value, row("M04").status, row("M01").value], [null, "unavailable", null, "unavailable", null]);
  assert.ok(row("M12").missing_evidence.includes("reviewer cost for every started issue: a zero has to be stated"));
});

// --- what leaves the reader ---

test("only plain codes and model ids are copied from a record, so free text cannot reach the scorecard", () => {
  const odd = structuredClone(ONE);
  odd.tries[0].agent.models = [`${MARK} model`, "https://example.test/model", AUTHOR];
  odd.tries[0].agent.stopped_because = `${MARK} stop`;
  odd.tries[0].agent.limits = { max_turns: `${MARK} turns`, cap_usd: `${MARK} cap` };
  odd.tries[0].review.model = `${MARK} reviewer`;
  odd.tries[0].gate.decision.reason = `${MARK} gate`;
  odd.tries[0].gate.facts.agent.job = `${MARK} job`;
  odd.tries[0].apply.completion.job = `${MARK} job`;
  odd.terminal = { try: `${MARK} try`, stage: `${MARK} stage`, reason: `${MARK} reason`, next: "https://example.test/next" };
  const card = read([odd]);
  const written = JSON.stringify(card) + scorecardMarkdown(card);
  for (const marker of [MARK, "https://", "src/", "title"]) assert.equal(written.includes(marker), false, marker);
  const scope = card.scopes[0];
  assert.deepEqual(scope.usage.tries[0].author, { models: [AUTHOR, "other"], max_turns: null, spend_cap_usd: null, stop_reason: "other", limit_reached: "none", agent_job: "other", spend_usd: SPENT[0] });
  assert.equal(scope.usage.tries[0].reviewer.model, "other");
  assert.deepEqual(scope.endings.by_run[0].ended, { try: null, stage: "other", reason: "other", next: "other" });
  assert.equal(scope.endings.by_run[0].last_gate_answer.reason, "other");
  // What the reader keeps of a record holds no summary, title, link or account name.
  const kept = JSON.stringify(project(ONE), (key, value) => (key === "facts" ? undefined : value));
  for (const marker of [MARK, "https://", "url", "summary", "started_by", "title"]) assert.equal(kept.includes(marker), false, marker);
});

test("the Markdown summary shows the usage and the endings of each scope, and says what the spend is not", () => {
  const card = read([...WITH_MODELS, REHEARSAL], OWNER);
  const text = scorecardMarkdown(card);
  assert.equal(text.match(/^### Model usage$/gm).length, 2);
  assert.equal(text.match(/^### How the runs ended$/gm).length, 2);
  assert.ok(text.indexOf("## practice/undated") < text.indexOf("## rehearsal/undated"));
  assert.match(text, /A token count is not a cost, and no price is applied to one\./);
  assert.match(text, /This is author spend only\. It is not the total cost\./);
  const spend = scopeOf(card, "practice/undated").usage.author.spend_usd;
  assert.ok(text.includes(`- Reported author spend: ${spend} USD, from 7 of 9 author tries. The total is partial.`));
  assert.ok(text.includes("- Reviewer tokens: 4700 input and 1200 output, from 3 of 4 reviews by a model. The total is partial."));
  assert.ok(text.includes("- Runs with a final record: 7. Retried: 3. Stopped: 4. Ending not recorded: 0. Starts with no final record: 0."));
  assert.ok(text.includes("- Proposals: 6. Recommended: 2. Merged later: 3. No merge observed: 3. Commit changed: 2. Assessed: 1. Not assessed: 5."));
  assert.ok(text.includes(`| ${REPO}#7004#1 | 1 | yes | yes | not_known | second_try_left_no_answer | decide_on_pull_request | try_again (checks_failed), try 1 |`));
  assert.ok(text.includes(`| ${REPO}#7003#1#2 | not known | not known | not known | not known | not_known | cancelled | not known | — | — | — | — |`));
});

test("the worked summary in docs/metrics.md is what the reader writes for these made-up records", () => {
  const doc = readFileSync(join(here, "..", "..", "docs", "metrics.md"), "utf8");
  const section = doc.slice(doc.indexOf("\n## A worked summary\n"), doc.indexOf("\n## Counting rules\n"));
  const written = scorecardMarkdown(read([...WITH_MODELS, REHEARSAL], OWNER)).split("\n");
  const rows = section.split("\n").filter((line) => line.startsWith(`| ${REPO}#`));
  const totals = section.split("\n").filter((line) => /^- (Runs with a final record|Reviewer tokens|Proposals): /.test(line));
  // Seven runs and six proposals, and the three lines of totals. No amount is among them.
  assert.deepEqual([rows.length, totals.length], [13, 3]);
  for (const line of [...rows, ...totals]) assert.ok(written.includes(line), `docs/metrics.md shows a line the reader does not write: ${line}`);
  assert.equal(/USD|usd/.test(section), false);
});

test("the command writes the same usage and endings, and input files in another order give the same bytes", () => {
  const write = (records, lines) => {
    const folder = mkdtempSync(join(tmpdir(), "factory-usage-in-"));
    records.forEach((record, index) => writeFileSync(join(folder, `${String(index).padStart(2, "0")}.json`), JSON.stringify(record)));
    writeFileSync(join(folder, "observations.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    return folder;
  };
  const run = (folder) => {
    const out = mkdtempSync(join(tmpdir(), "factory-usage-out-"));
    // No opa is given to the command: nothing here needs a replay, and the scorecard is written without one.
    execFileSync(process.execPath, [metricsBin, "--records", folder, "--observations", join(folder, "observations.jsonl"), "--cutoff", CUTOFF, "--out", out], { env: { ...process.env, OPA: join(out, "no-such-opa") }, stdio: "pipe" });
    return { json: readFileSync(join(out, "scorecard.json"), "utf8"), text: readFileSync(join(out, "scorecard.md"), "utf8") };
  };
  const straight = run(write([...WITH_MODELS, REHEARSAL], OWNER));
  const card = JSON.parse(straight.json);
  assert.deepEqual([scopeOf(card, "practice/undated").usage.author.tries, scopeOf(card, "practice/undated").endings.runs.stopped], [9, 4]);
  assert.deepEqual(scopeOf(card, "practice/undated").usage, withModels().usage);
  assert.deepEqual(scopeOf(card, "practice/undated").endings, withModels().endings);
  assert.equal(straight.text, scorecardMarkdown(read([...WITH_MODELS, REHEARSAL], OWNER)));
  assert.deepEqual(run(write([...WITH_MODELS, REHEARSAL].reverse(), [...OWNER].reverse())), straight);
});
