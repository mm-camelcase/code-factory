// When is a reviewer's answer a usable verdict? One set of rules, for a model's answer and for
// a rehearsal fixture. An answer that breaks them gives no verdict, with a fixed short reason.
// Fixtures only: no model is called. The last tests need the `opa` binary: set OPA to its path,
// or have it on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeJson } from "../lib/io.mjs";
import { checkAnswer, NO_VERDICT, parseReview, reviewRequest } from "../lib/review.mjs";

// A made-up string planted in the bad answers below. It must never reach what is written down.
const MARK = "made-up-marker-7f3a";

const finding = { file: "src/Forecast.java", note: "The empty list case has no test." };
const approval = { verdict: "approve", summary: "It does what the task asks.", problems: [] };
const objection = { verdict: "changes_requested", summary: "One case is not tested.", problems: [finding] };

const REASONS = {
  not_json: "the reviewer's answer was not valid JSON",
  refused: "the reviewer refused to answer",
  cut_short: "the reviewer's answer was cut short",
  no_verdict: "the reviewer gave no usable verdict",
  no_summary: "the reviewer's answer had no summary",
  no_problem_list: "the reviewer's answer had no list of problems",
  approved_with_problems: "the reviewer approved and listed problems",
  objected_without_problems: "the reviewer asked for changes and named no usable problem",
};

function without(answer, key) {
  const copy = { ...answer };
  delete copy[key];
  return copy;
}

function assertNoVerdict(review, reason) {
  assert.deepEqual(review, { verdict: null, summary: "", problems: [], note: reason });
  assert.ok(!JSON.stringify(review).includes(MARK), "the answer's own text was kept");
}

test("the reasons for no verdict are a fixed set of short phrases", () => {
  assert.deepEqual({ ...NO_VERDICT }, REASONS);
});

// --- answers that stand ---

test("the reviewer is told the rule its answer is held to", () => {
  const sent = JSON.stringify(reviewRequest({ task: { title: "t", body: "b" }, diff: "+x", model: "reviewer-model" }));
  assert.match(sent, /Empty when the verdict is approve\./);
  assert.match(sent, /When it is changes_requested, at least one problem, each naming a file and what is wrong in it\./);
});

test("an approval with a summary and an empty list of problems stands", () => {
  assert.deepEqual(checkAnswer(approval), approval);
});

test("a change request with a summary and one finding stands", () => {
  assert.deepEqual(checkAnswer(objection), objection);
});

test("a change request keeps its usable findings and leaves out the blank ones", () => {
  const review = checkAnswer({ ...objection, problems: [{ file: "", note: MARK }, finding, { file: MARK, note: " " }, null] });
  assert.equal(review.verdict, "changes_requested");
  assert.deepEqual(review.problems, [finding]);
});

test("an answer that stands is still clipped", () => {
  const many = Array.from({ length: 30 }, (_, index) => ({ file: `src/file-${index}`, note: "n".repeat(700) }));
  const review = checkAnswer({ verdict: "changes_requested", summary: "s".repeat(2000), problems: many });
  assert.equal(review.summary, `${"s".repeat(1500)}\n[cut: 500 more characters]`);
  assert.equal(review.problems.length, 20);
  assert.equal(review.problems[0].note, `${"n".repeat(600)}\n[cut: 100 more characters]`);
});

// --- answers that give no verdict ---

const UNUSABLE = [
  // An approval with anything in its list contradicts itself.
  ["an approval with problems", { ...approval, problems: [{ file: "src/a", note: MARK }] }, REASONS.approved_with_problems],
  ["an approval with a blank finding", { ...approval, problems: [{ file: "", note: "" }] }, REASONS.approved_with_problems],
  ["an approval with more problems than are kept", { ...approval, problems: Array(25).fill({ file: "src/a", note: MARK }) }, REASONS.approved_with_problems],
  // The list has to be there, as a list. It is never filled in.
  ["an approval with no problems array", without(approval, "problems"), REASONS.no_problem_list],
  ["an approval whose problems are null", { ...approval, problems: null }, REASONS.no_problem_list],
  ["an approval whose problems are text", { ...approval, problems: MARK }, REASONS.no_problem_list],
  ["an approval whose problems are an object", { ...approval, problems: {} }, REASONS.no_problem_list],
  ["a change request with no problems array", without(objection, "problems"), REASONS.no_problem_list],
  // A change request has to say what is wrong, and where.
  ["a change request with an empty list", { ...objection, problems: [] }, REASONS.objected_without_problems],
  ["a finding with a blank file", { ...objection, problems: [{ file: "", note: MARK }] }, REASONS.objected_without_problems],
  ["a finding with a blank note", { ...objection, problems: [{ file: MARK, note: "" }] }, REASONS.objected_without_problems],
  ["a finding of spaces only", { ...objection, problems: [{ file: " \n\t", note: "  " }] }, REASONS.objected_without_problems],
  ["a finding with no file", { ...objection, problems: [{ note: MARK }] }, REASONS.objected_without_problems],
  ["a finding whose file is not text", { ...objection, problems: [{ file: 7, note: MARK }] }, REASONS.objected_without_problems],
  ["findings that are not objects", { ...objection, problems: [null, MARK, 3] }, REASONS.objected_without_problems],
  // Both verdicts need a reason in words.
  ["an approval with no summary", without(approval, "summary"), REASONS.no_summary],
  ["an approval with a blank summary", { ...approval, summary: "" }, REASONS.no_summary],
  ["an approval with a summary of spaces", { ...approval, summary: " \n " }, REASONS.no_summary],
  ["an approval whose summary is not text", { ...approval, summary: 42 }, REASONS.no_summary],
  ["a change request with no summary", without(objection, "summary"), REASONS.no_summary],
  // The verdict is one of two exact words.
  ["an unknown verdict", { ...approval, verdict: "merge it" }, REASONS.no_verdict],
  ["a verdict in capitals", { ...approval, verdict: "APPROVE" }, REASONS.no_verdict],
  ["no verdict field", { summary: MARK, problems: [] }, REASONS.no_verdict],
  ["an empty object", {}, REASONS.no_verdict],
  ["nothing", null, REASONS.no_verdict],
  ["a list", [approval], REASONS.no_verdict],
  ["plain text", `approve ${MARK}`, REASONS.no_verdict],
];

for (const [name, answer, reason] of UNUSABLE) {
  test(`no verdict: ${name}`, () => {
    assertNoVerdict(checkAnswer(answer), reason);
  });
}

test("the answer is checked before it is clipped", () => {
  // Clipping adds a "[cut: ...]" line. Checked after clipping, these blanks would look like text.
  const spaces = " ".repeat(5000);
  assertNoVerdict(checkAnswer({ ...approval, summary: spaces }), REASONS.no_summary);
  assertNoVerdict(checkAnswer({ ...objection, problems: [{ file: spaces, note: spaces }] }), REASONS.objected_without_problems);
  // Only the first 20 findings are kept. A usable one further down still counts.
  const blanks = Array(20).fill({ file: "", note: "" });
  assert.deepEqual(checkAnswer({ ...objection, problems: [...blanks, finding] }).problems, [finding]);
});

// --- the same rules, for what the reviewer's API sends back ---

const apiAnswer = (text) => ({ status: "completed", model: "reviewer-model", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text }] }] });

test("a well-formed answer from the API stands", () => {
  assert.deepEqual(parseReview(apiAnswer(JSON.stringify(approval))), approval);
  assert.deepEqual(parseReview(apiAnswer(JSON.stringify(objection))), objection);
});

const UNUSABLE_RESPONSES = [
  ["text that is not JSON", apiAnswer(`Looks good to me! ${MARK}`), REASONS.not_json],
  ["JSON that stops half way", apiAnswer(`{"verdict":"approve","summary":"${MARK}`), REASONS.not_json],
  ["no text at all", apiAnswer(""), REASONS.not_json],
  ["an empty response", {}, REASONS.not_json],
  ["no response", null, REASONS.not_json],
  ["output that is not a list", { output: MARK }, REASONS.not_json],
  ["a message whose content is not a list", { output: [{ type: "message", content: MARK }] }, REASONS.not_json],
  ["a refusal", { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: `I cannot help with that. ${MARK}` }] }] }, REASONS.refused],
  ["a refusal beside an answer", { output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(approval) }, { type: "refusal", refusal: MARK }] }] }, REASONS.refused],
  ["an answer that was cut short", { ...apiAnswer(JSON.stringify(approval)), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }, REASONS.cut_short],
  ["JSON that fits the form and contradicts itself", apiAnswer(JSON.stringify({ ...approval, problems: [{ file: "src/a", note: MARK }] })), REASONS.approved_with_problems],
  ["JSON with a verdict and nothing else", apiAnswer(JSON.stringify({ verdict: "approve" })), REASONS.no_summary],
  ["JSON that is not an object", apiAnswer(JSON.stringify(MARK)), REASONS.no_verdict],
];

for (const [name, response, reason] of UNUSABLE_RESPONSES) {
  test(`no verdict from the API: ${name}`, () => {
    assertNoVerdict(parseReview(response), reason);
  });
}

// --- through the real gate ---

const here = dirname(fileURLToPath(import.meta.url));
const reviewBin = join(here, "..", "bin", "review.mjs");
const gateBin = join(here, "..", "bin", "gate.mjs");
const policy = join(here, "..", "..", "policy");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;
const commit = "a".repeat(40);
const env = { ...process.env, OPA: opa, GITHUB_OUTPUT: "", OPENAI_API_KEY: "" };

// A low-risk change that passed its checks, on the given try, put to the real policy.
// `writeReview` puts review/review.json in place, the way the review step would.
function gate({ tryNumber, writeReview }) {
  const dir = mkdtempSync(join(tmpdir(), "factory-verdict-"));
  const input = join(dir, "in");
  writeJson(join(input, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  writeJson(join(input, "apply", "changed-files.json"), { files: ["src/Forecast.java"] });
  writeJson(join(input, "apply", "scan.json"), { key_found: false });
  writeJson(join(input, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  writeJson(join(input, "checks", "checks.json"), { passed: true, log_tail: "" });
  const said = writeReview(dir, join(input, "review", "review.json"));
  const out = join(dir, "out");
  execFileSync(process.execPath, [gateBin, "--try", String(tryNumber), "--in", input, "--policy", policy, "--head", commit, "--agent-job", "success", "--out", out], { env });
  const read = (name) => JSON.parse(readFileSync(join(out, name), "utf8"));
  return {
    said,
    review: JSON.parse(readFileSync(join(input, "review", "review.json"), "utf8")),
    decision: read("decision.json"),
    facts: read("facts.json"),
    hasFeedback: existsSync(join(out, "feedback.json")),
    comment: readFileSync(join(out, "comment.md"), "utf8"),
  };
}

// The rehearsal path: the review step's own command reads a fixture file.
function fromFixture(answer) {
  return (dir, reviewFile) => {
    const fixture = join(dir, "review-fixture.json");
    writeJson(fixture, answer);
    return execFileSync(process.execPath, [reviewBin, "--commit", commit, "--out", reviewFile, "--fixture", fixture], { env, encoding: "utf8" });
  };
}

// The model path, without the call: what the review step writes for this API response.
function fromApi(response) {
  return (dir, reviewFile) => {
    writeJson(reviewFile, { ...parseReview(response), mode: "model", commit });
    return "";
  };
}

test("an approval that lists problems goes to a person as no review, not to would merge", { skip: !hasOpa }, () => {
  const { said, review, decision, facts, hasFeedback, comment } = gate({ tryNumber: 1, writeReview: fromFixture({ ...approval, problems: [{ file: "src/Forecast.java", note: MARK }] }) });
  assert.match(said, /Reviewer: no verdict \(the reviewer approved and listed problems\)\./);
  assert.deepEqual(review, { verdict: null, summary: "", problems: [], note: REASONS.approved_with_problems, mode: "rehearsal", commit });
  assert.equal(facts.review, undefined);
  assert.deepEqual({ result: decision.result, reason: decision.reason }, { result: "needs_person", reason: "no_review" });
  assert.equal(hasFeedback, false);
  assert.match(comment, /\| Reviewer \| no verdict \(the reviewer approved and listed problems\) \|/);
  assert.ok(!comment.includes(MARK));
});

test("a change request that names no problem spends no second try", { skip: !hasOpa }, () => {
  // On a first try a usable objection sends the run back to the agent. This one is not usable.
  const usable = gate({ tryNumber: 1, writeReview: fromFixture(objection) });
  assert.deepEqual({ result: usable.decision.result, reason: usable.decision.reason }, { result: "try_again", reason: "reviewer_objection" });
  assert.equal(usable.hasFeedback, true);

  const { review, decision, hasFeedback } = gate({ tryNumber: 1, writeReview: fromFixture({ ...objection, problems: [] }) });
  assert.equal(review.note, REASONS.objected_without_problems);
  assert.deepEqual({ result: decision.result, reason: decision.reason }, { result: "needs_person", reason: "no_review" });
  assert.equal(hasFeedback, false);
});

test("a model's answer that contradicts itself takes the same path", { skip: !hasOpa }, () => {
  const response = apiAnswer(JSON.stringify({ ...approval, problems: [{ file: "src/Forecast.java", note: MARK }] }));
  const { review, decision, hasFeedback } = gate({ tryNumber: 1, writeReview: fromApi(response) });
  assert.equal(review.verdict, null);
  assert.deepEqual({ result: decision.result, reason: decision.reason }, { result: "needs_person", reason: "no_review" });
  assert.equal(hasFeedback, false);
});
