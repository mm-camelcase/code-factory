// Tests for the two hard size limits: the transfer ceiling on the patch the agent's job hands over, and
// the review limit on the whole change since the run began. A change over either is never cut short
// to fit. It is not written, and it goes to a person.
// Run with: node --test pipeline/test/size.test.mjs
//
// The first half tests the plain functions in lib/size.mjs and the two commands that use them.
// The workflow cannot be run here. The second half takes the agent job's, the apply job's and the
// gate job's own step lines out of try.yml and runs them on this machine, in a made-up repo, with
// stand-ins for the scanner and for the GitHub command line, the way completion.test.mjs does.
// A stand-in notes every call, so a test can count what would have been written to GitHub.
// That is a test on this machine. It is not a run on GitHub.
// The second half needs the `opa` binary (set OPA to its path, or have it on PATH), bash, git, jq and GNU env.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { refusedTransfer, shortResult } from "../lib/early-screen.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { stamp } from "../lib/handover.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { scorecard } from "../lib/metrics.mjs";
import { buildRecord, RECORD_VERSION } from "../lib/record.mjs";
import { closingComment, gateComment } from "../lib/render.mjs";
import { DIFF_MAX, tooLarge } from "../lib/review.mjs";
import { cumulativeOf, overCeiling, readTransferRefusal, REVIEW_DIFF_OPTIONS, REVIEW_LIMIT, reviewSize, reviewStop, shapeSize, SIZE_STOPS, sizeVerdict, TRANSFER_CEILING, transferNote, transferRefusal, transferStop } from "../lib/size.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(here, "..", "bin", name);
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

// Made-up text and a made-up file name. Neither may turn up in anything that is uploaded or recorded.
const MADE_UP_TEXT = "FACTORY-TEST-MADE-UP-TEXT";
const MADE_UP_NAME = "made-up-name";
const REASON = "change_not_reviewable_whole";

// --- the two limits, and what each one counts ---

test("the two limits are fixed numbers, and the reviewer's own limit is the shared one", () => {
  assert.equal(REVIEW_LIMIT, 60000);
  assert.equal(TRANSFER_CEILING, 500000);
  assert.equal(DIFF_MAX, REVIEW_LIMIT);
  assert.deepEqual([...REVIEW_DIFF_OPTIONS], ["--no-color", "--no-ext-diff", "--full-index"]);
  assert.deepEqual([...SIZE_STOPS], ["transfer_refused_by_agent_job", "transfer_over_ceiling", "not_measured", "file_not_shown", "review_over_limit"]);
});

test("the review limit: one below, exactly at and one above", () => {
  const stopFor = (length) => reviewStop(reviewSize("x".repeat(length)));
  assert.equal(stopFor(REVIEW_LIMIT - 1), null);
  assert.equal(stopFor(REVIEW_LIMIT), null);
  assert.equal(stopFor(REVIEW_LIMIT + 1), "review_over_limit");
  assert.equal(stopFor(0), null);
  // The reviewer's program and the apply job answer alike, at every length.
  for (const length of [REVIEW_LIMIT - 1, REVIEW_LIMIT, REVIEW_LIMIT + 1]) {
    assert.equal(tooLarge("x".repeat(length)), stopFor(length) === "review_over_limit");
  }
});

test("the transfer ceiling: one below, exactly at and one above", () => {
  assert.equal(overCeiling(TRANSFER_CEILING - 1), false);
  assert.equal(overCeiling(TRANSFER_CEILING), false);
  assert.equal(overCeiling(TRANSFER_CEILING + 1), true);
  assert.equal(overCeiling(0), false);
  const stopFor = (bytes) => transferStop(transferNote({ bytes, result: {} }));
  assert.equal(stopFor(TRANSFER_CEILING - 1), null);
  assert.equal(stopFor(TRANSFER_CEILING), null);
  assert.equal(stopFor(TRANSFER_CEILING + 1), "transfer_over_ceiling");
});

test("a size that is not known is never read as a small one", () => {
  for (const odd of [null, undefined, -1, 1.5, "10", Number.NaN, Number.POSITIVE_INFINITY, {}]) {
    assert.equal(overCeiling(odd), true, String(odd));
    assert.equal(transferStop({ bytes: odd, limit: TRANSFER_CEILING }), "not_measured", String(odd));
    assert.equal(reviewStop({ characters: odd, files_not_shown: 0 }), "not_measured", String(odd));
    assert.equal(reviewStop({ characters: 10, files_not_shown: odd }), "not_measured", String(odd));
  }
  for (const missing of [undefined, null, {}, [], "small"]) {
    assert.equal(transferStop(missing), "not_measured");
    assert.equal(reviewStop(missing), "not_measured");
    assert.deepEqual(sizeVerdict({ transfer: missing, review: missing }), { within_limits: false, stopped_by: "not_measured" });
  }
  // A transfer that was measured, and no review measure at all.
  assert.deepEqual(sizeVerdict({ transfer: { bytes: 10 } }), { within_limits: false, stopped_by: "not_measured" });
  assert.deepEqual(sizeVerdict({ transfer: { bytes: 10 }, review: reviewSize("x") }), { within_limits: true });
});

test("multibyte text: bytes and characters are counted apart, and each limit reads its own count", () => {
  // "é" is two bytes and one character. "語" is three bytes and one. An emoji is four bytes and two.
  for (const [unit, bytes, characters] of [["é", 2, 1], ["語", 3, 1], ["😀", 4, 2], ["a", 1, 1]]) {
    const measured = reviewSize(unit.repeat(1000));
    assert.deepEqual([measured.bytes, measured.characters], [bytes * 1000, characters * 1000], unit);
    // The bytes git printed and the text read from them measure alike, as the reviewer's program would read them.
    assert.deepEqual(reviewSize(Buffer.from(unit.repeat(1000), "utf8")), measured, unit);
  }
  // Exactly at the review limit in characters, at twice and three times the limit in bytes: within.
  const accented = reviewSize("é".repeat(REVIEW_LIMIT));
  assert.deepEqual([accented.characters, accented.bytes, reviewStop(accented)], [REVIEW_LIMIT, 2 * REVIEW_LIMIT, null]);
  const wide = reviewSize("語".repeat(REVIEW_LIMIT));
  assert.deepEqual([wide.characters, wide.bytes, reviewStop(wide)], [REVIEW_LIMIT, 3 * REVIEW_LIMIT, null]);
  assert.equal(reviewStop(reviewSize("é".repeat(REVIEW_LIMIT + 1))), "review_over_limit");
  // An emoji counts two, as it does in the reviewer's program: half as many fit.
  assert.equal(reviewStop(reviewSize("😀".repeat(REVIEW_LIMIT / 2))), null);
  assert.equal(reviewStop(reviewSize("😀".repeat(REVIEW_LIMIT / 2 + 1))), "review_over_limit");
  // The transfer ceiling reads bytes. 250,001 accented letters are under the ceiling as characters and over it as bytes.
  const patchBytes = Buffer.byteLength("é".repeat(TRANSFER_CEILING / 2 + 1), "utf8");
  assert.equal("é".repeat(TRANSFER_CEILING / 2 + 1).length < TRANSFER_CEILING, true);
  assert.equal(overCeiling(patchBytes), true);
  assert.equal(overCeiling(Buffer.byteLength("é".repeat(TRANSFER_CEILING / 2), "utf8")), false);
  // Bytes that are not valid text are counted as the reviewer's program would read them, one mark for each.
  const broken = Buffer.from([0x61, 0xff, 0xfe, 0x62]);
  assert.deepEqual([reviewSize(broken).characters, reviewSize(broken).bytes], [readAsTheReviewerWould(broken).length, 4]);
});

// The reviewer's program reads the diff from a file as text (lib/io.mjs readText).
function readAsTheReviewerWould(bytes) {
  const file = join(mkdtempSync(join(tmpdir(), "factory-size-text-")), "change.diff");
  writeFileSync(file, bytes);
  return readFileSync(file, "utf8");
}

test("a file the reviewer's diff names without showing is counted, and stops the change", () => {
  const shown = ["diff --git a/src/a.txt b/src/a.txt", "index 1111111..2222222 100644", "--- a/src/a.txt", "+++ b/src/a.txt", "@@ -1 +1,2 @@", " hello", "+hello again", ""].join("\n");
  const notShown = ["diff --git a/logo.png b/logo.png", "new file mode 100644", "index 0000000..3333333", "Binary files /dev/null and b/logo.png differ", ""].join("\n");
  assert.equal(reviewSize(shown).files_not_shown, 0);
  assert.equal(reviewStop(reviewSize(shown)), null);
  assert.equal(reviewSize(shown + notShown).files_not_shown, 1);
  assert.equal(reviewSize(shown + notShown + notShown.replaceAll("logo", "icon")).files_not_shown, 2);
  // It stops the change however small it is.
  assert.equal(reviewStop(reviewSize(notShown)), "file_not_shown");
  assert.deepEqual(sizeVerdict({ transfer: { bytes: 10 }, review: reviewSize(notShown) }), { within_limits: false, stopped_by: "file_not_shown" });
  // A line of a file's own content that reads the same is content: it starts with a plus, a minus or a space.
  const lookalike = shown.replace("+hello again", "+Binary files a/x and b/x differ\n-Binary files a/x and b/x differ\n Binary files a/x and b/x differ");
  assert.equal(reviewSize(lookalike).files_not_shown, 0);
  // So is one that follows a carriage return or another break inside a line: for git a line ends at a line feed.
  assert.equal(reviewSize(shown.replace("+hello again", "+hello\rBinary files a/x and b/x differ\u2028Binary files a/x and b/x differ")).files_not_shown, 0);
  // Git's own line is still counted in a copy of the diff whose lines were given a carriage return.
  assert.equal(reviewSize(notShown.replaceAll("\n", "\r\n")).files_not_shown, 1);
});

test("the agent's machine can make the apply job stricter, and never less strict", () => {
  // No statement: the apply job's own count decides.
  for (const silent of [null, undefined, "refused", [], {}, { early_screen: { result: "key_found" } }]) assert.equal(readTransferRefusal(silent), null);
  // Any statement at all under `transfer` is a refusal, whatever it says.
  for (const said of [transferRefusal(TRANSFER_CEILING + 1), { result: "refused" }, { result: "within" }, { result: "ok", bytes: 1 }, null, true, "fine", 0]) {
    const refusal = readTransferRefusal({ transfer: said });
    assert.equal(refusal.refused, true, JSON.stringify(said));
    const note = transferNote({ bytes: 10, result: { transfer: said } });
    assert.equal(transferStop(note), "transfer_refused_by_agent_job", JSON.stringify(said));
    assert.deepEqual(sizeVerdict({ transfer: note, review: reviewSize("x") }), { within_limits: false, stopped_by: "transfer_refused_by_agent_job" });
  }
  // The byte count is that machine's own word. It is kept only when it is a plain count.
  assert.deepEqual(readTransferRefusal({ transfer: { bytes: 612345 } }), { refused: true, bytes: 612345 });
  assert.deepEqual(readTransferRefusal({ transfer: { bytes: MADE_UP_TEXT } }), { refused: true });
  // The statement cannot lift the apply job's own count.
  assert.equal(transferStop(transferNote({ bytes: TRANSFER_CEILING + 1, result: {} })), "transfer_over_ceiling");
  assert.deepEqual(transferRefusal(700000), { result: "refused", bytes: 700000, limit: TRANSFER_CEILING });
});

test("the note is kept in a fixed form: sizes, limits, ids and fixed words, and the verdict is worked out again", () => {
  const base = "a".repeat(40);
  const parent = "b".repeat(40);
  const tree = "c".repeat(40);
  const whole = {
    base_commit: base,
    candidate: { parent, tree },
    transfer: { bytes: 1300, limit: TRANSFER_CEILING },
    review: { characters: 1234, bytes: 1300, limit: REVIEW_LIMIT, files_not_shown: 0 },
    cumulative: { files: 2, lines: { added: 10, removed: 3 } },
  };
  assert.deepEqual(shapeSize(whole), { within_limits: true, ...whole });
  // Anything else in a note is left behind: a path, a line of the change, a claim.
  const padded = { ...whole, path: `src/${MADE_UP_NAME}.txt`, lines: [MADE_UP_TEXT], review: { ...whole.review, text: MADE_UP_TEXT }, transfer: { ...whole.transfer, file: MADE_UP_NAME }, candidate: { parent, tree, name: MADE_UP_NAME }, cumulative: { ...whole.cumulative, paths: [MADE_UP_NAME] } };
  assert.deepEqual(shapeSize(padded), { within_limits: true, ...whole });
  // A note cannot say "within the limits" for sizes that are not.
  const claimed = shapeSize({ ...whole, within_limits: true, stopped_by: null, review: { ...whole.review, characters: REVIEW_LIMIT + 1 } });
  assert.deepEqual([claimed.within_limits, claimed.stopped_by], [false, "review_over_limit"]);
  const overCeilingNote = shapeSize({ ...whole, within_limits: true, transfer: { bytes: TRANSFER_CEILING + 1, limit: TRANSFER_CEILING } });
  assert.deepEqual([overCeilingNote.within_limits, overCeilingNote.stopped_by], [false, "transfer_over_ceiling"]);
  // A limit written into a note moves nothing, and is not kept: the limits are this program's own.
  const generous = shapeSize({ ...whole, review: { ...whole.review, characters: REVIEW_LIMIT + 1, limit: 10 * REVIEW_LIMIT }, transfer: { bytes: 10, limit: 10 * TRANSFER_CEILING } });
  assert.deepEqual([generous.within_limits, generous.stopped_by, generous.review.limit, generous.transfer.limit], [false, "review_over_limit", REVIEW_LIMIT, TRANSFER_CEILING]);
  assert.deepEqual(shapeSize({ transfer: { bytes: TRANSFER_CEILING + 1 }, review: { characters: 5, files_not_shown: 0 } }), { within_limits: false, stopped_by: "transfer_over_ceiling", transfer: { bytes: TRANSFER_CEILING + 1, limit: TRANSFER_CEILING }, review: { characters: 5, limit: REVIEW_LIMIT, files_not_shown: 0 } });
  // An id in any other form is not kept. Nothing readable is "not measured".
  assert.deepEqual(shapeSize({ ...whole, base_commit: "main", candidate: { parent: "HEAD", tree: MADE_UP_NAME } }), { within_limits: true, transfer: whole.transfer, review: whole.review, cumulative: whole.cumulative });
  for (const unreadable of [null, undefined, [], "within", 7, {}]) assert.deepEqual(shapeSize(unreadable), { within_limits: false, stopped_by: "not_measured" });
  // Only the transfer was measured, as after a step that stopped half way.
  assert.deepEqual(shapeSize({ transfer: whole.transfer }), { within_limits: false, stopped_by: "not_measured", transfer: whole.transfer });
  assert.deepEqual(cumulativeOf("3\t1\tsrc/a.txt\n-\t-\tlogo.png\n7\t2\tsrc/b.txt"), { files: 3, lines: { added: 10, removed: 3 } });
  assert.deepEqual(cumulativeOf(""), { files: 0, lines: { added: 0, removed: 0 } });
});

test("the gate's facts carry the size only when the apply job left a note, and a note in any form counts", () => {
  const facts = (size) => gateFacts({ tryNumber: 1, size });
  assert.equal(Object.hasOwn(facts(undefined), "size"), false);
  assert.equal(Object.hasOwn(facts(null), "size"), false);
  assert.deepEqual(facts({}).size, { within_limits: false, stopped_by: "not_measured" });
  assert.deepEqual(facts("unreadable").size, { within_limits: false, stopped_by: "not_measured" });
  const measured = { transfer: { bytes: 10, limit: TRANSFER_CEILING }, review: { characters: 10, bytes: 10, limit: REVIEW_LIMIT, files_not_shown: 0 } };
  assert.deepEqual(facts(measured).size, { within_limits: true, ...measured });
});

test("the short result file for a refused transfer keeps five fixed fields and two numbers, and nothing the agent wrote", () => {
  const full = { ...stamp({ mode: "model", finished: true, summary: MADE_UP_TEXT, note: MADE_UP_TEXT, models: [MADE_UP_NAME] }, { place: "github-hosted", baseCommit: "a".repeat(40) }) };
  const short = refusedTransfer(full, 612345);
  assert.deepEqual(short, { hand_over_version: 1, place: "github-hosted", base_commit: "a".repeat(40), mode: "model", finished: true, transfer: { result: "refused", bytes: 612345, limit: TRANSFER_CEILING } });
  assert.equal(JSON.stringify(short).includes(MADE_UP_TEXT), false);
  // It says nothing about an early screen: the patch was not scanned, and the file does not say that it was.
  assert.equal(Object.hasOwn(short, "early_screen"), false);
  // A result file in an odd form gives a short file with only what has its fixed form.
  assert.deepEqual(refusedTransfer({ place: MADE_UP_TEXT, finished: "yes", mode: MADE_UP_NAME }, 600001), { transfer: { result: "refused", bytes: 600001, limit: TRANSFER_CEILING } });
  assert.deepEqual(refusedTransfer(null, 600001), { transfer: { result: "refused", bytes: 600001, limit: TRANSFER_CEILING } });
  // The other short result file is as it was.
  assert.deepEqual(Object.keys(shortResult(full, { result: "key_found" })), ["hand_over_version", "place", "base_commit", "mode", "finished", "early_screen"]);
});

// --- the record ---

const sizeOver = { base_commit: "a".repeat(40), candidate: { parent: "a".repeat(40), tree: "c".repeat(40) }, transfer: { bytes: 67500, limit: TRANSFER_CEILING }, review: { characters: 67336, bytes: 67336, limit: REVIEW_LIMIT, files_not_shown: 0 }, cumulative: { files: 1, lines: { added: 1600, removed: 0 } } };
const DONE = { job: "success", hand_over_accepted: true, finished: true, complete: true };
const answer = (result, reason) => ({ result, reason, tier: "low", policy_version: "0.7.0", protections: [] });
const recordOfTries = (tries) => buildRecord({ run: { id: 3001, attempt: 1, url: "https://example.test/run/3001" }, repo: "o/r", startedBy: "owner", factoryCommit: "f00", task: { number: 7, title: "A made-up task", url: "https://example.test/7" }, tries });

test("the record keeps the sizes, the limits and the reason for each try, and nothing else about the change", () => {
  const stopped = { try: 1, agent: { mode: "model" }, apply: { files: [], completion: DONE, scan: { key_found: false }, size: { ...sizeOver, path: MADE_UP_NAME, text: MADE_UP_TEXT } }, gate: { facts: { tries: 1 }, decision: answer("needs_person", REASON) } };
  const record = recordOfTries([stopped]);
  assert.equal(record.record_version, RECORD_VERSION);
  assert.deepEqual(record.tries[0].apply.size, { within_limits: false, stopped_by: "review_over_limit", ...sizeOver });
  assert.equal(JSON.stringify(record.tries[0].apply.size).includes(MADE_UP_NAME), false);
  assert.equal(JSON.stringify(record.tries[0].apply.size).includes(MADE_UP_TEXT), false);
  // It ended at scan and apply, with no pull request to read.
  assert.deepEqual(record.terminal, { try: 1, stage: "apply", reason: REASON, next: "start_again_or_take_over" });
  assert.equal(record.pull_request, null);
  // A try that left no note has none in the record, and the keys of a try are as they were.
  const plain = recordOfTries([{ try: 1, agent: { mode: "model" }, apply: { files: ["src/a"], completion: DONE }, gate: { facts: { tries: 1 }, decision: answer("needs_person", "no_review") } }]);
  assert.equal(plain.tries[0].apply.size, null);
  assert.deepEqual(Object.keys(plain.tries[0]), ["try", "agent", "apply", "checks", "check_evidence", "review", "gate"]);
});

test("a record of this version is read by the metrics reader as the earlier ones are", () => {
  const within = { ...sizeOver, review: { ...sizeOver.review, characters: 1200, bytes: 1200 }, transfer: { bytes: 1250, limit: TRANSFER_CEILING } };
  const head = "d".repeat(40);
  const tries = (size) => [{ try: 1, agent: { mode: "model" }, apply: { files: ["src/a"], head_commit: head, pull_request: 12, completion: DONE, ...(size ? { size } : {}) }, checks: { passed: true }, gate: { facts: { tries: 1, head_commit: head, ...(size ? { size: shapeSize(size) } : {}) }, decision: answer("would_merge", "low_risk_all_clear") } }];
  const read = (record) => {
    const card = scorecard({ records: [{ ...record, repo: "example/target" }], observations: [], cutoff: "2026-12-27T00:00:00Z" });
    return [card.inputs.records.read, card.inputs.records.skipped, card.inputs.records.unique];
  };
  assert.deepEqual(read(recordOfTries(tries(within))), [1, 0, 1]);
  assert.deepEqual(read(recordOfTries(tries(null))), [1, 0, 1]);
  assert.deepEqual(read({ ...recordOfTries(tries(within)), record_version: RECORD_VERSION + 1 }), [1, 1, 0]);
});

test("the gate's comment gives the sizes and says that nothing was written", () => {
  const comment = (size, more = {}) => gateComment({ tryNumber: 1, decision: answer("needs_person", REASON), facts: { tries: 1, agent: { job: "success", hand_over_accepted: true, finished: true }, changed_files: [], scan: { key_found: false }, size: shapeSize(size), ...more }, evidence: undefined, review: null, agent: null, completion: DONE });
  const overReview = comment(sizeOver);
  assert.match(overReview, /^Reason: change not reviewable whole\. Try 1 of 2\. Policy 0\.7\.0\.$/m);
  assert.match(overReview, /^\| Size \| not within the limits: it is 67,336 characters as the reviewer's diff, and the limit is 60,000 \|$/m);
  assert.match(overReview, /The whole change cannot be given to the reviewer: it is 67,336 characters as the reviewer's diff, and the limit is 60,000\. It was not cut short to fit\. Nothing from this try was written\. There is no pull request\. This is never sent back to the agent\./);
  const overTransfer = comment({ transfer: { bytes: 612345, limit: TRANSFER_CEILING } });
  assert.match(overTransfer, /its patch is 612,345 bytes, and the transfer ceiling is 500,000/);
  const refused = comment({ transfer: { bytes: 0, limit: TRANSFER_CEILING, agent_job: { refused: true, bytes: 612345 } } });
  assert.match(refused, /the agent's job did not hand its patch over, because it was over the transfer ceiling\. That job counted 612,345 bytes, and the ceiling is 500,000\./);
  const hidden = comment({ ...sizeOver, review: { ...sizeOver.review, characters: 400, files_not_shown: 2 } });
  assert.match(hidden, /the reviewer's diff names 2 file\(s\) without showing what is in them/);
  assert.match(comment({}), /The whole change cannot be given to the reviewer: its size could not be measured\./);
  // On a second try the comment says where the pull request stands.
  assert.match(comment(sizeOver, { head_commit: "e".repeat(40) }), /Nothing from this try was written\. The pull request still ends at commit `eeeeeee`\./);
  // A change within the limits has a row with both sizes. Facts with no note have no such row.
  const fine = gateComment({ tryNumber: 1, decision: answer("would_merge", "low_risk_all_clear"), facts: { tries: 1, size: shapeSize({ ...sizeOver, review: { ...sizeOver.review, characters: 1200 }, transfer: { bytes: 1250, limit: TRANSFER_CEILING } }) }, evidence: undefined, review: null, agent: null });
  assert.match(fine, /^\| Size \| 1,200 of 60,000 characters as the reviewer's diff\. The patch is 1,250 of 500,000 bytes \|$/m);
  assert.doesNotMatch(gateComment({ tryNumber: 1, decision: answer("would_merge", "low_risk_all_clear"), facts: { tries: 1 }, evidence: undefined, review: null, agent: null }), /^\| Size \|/m);
});

test("the closing comment says a second try wrote nothing when its change was not within the limits", () => {
  const head = "d".repeat(40);
  const first = { try: 1, agent: { mode: "model" }, apply: { files: ["src/a"], head_commit: head, pull_request: 12, completion: DONE }, checks: { passed: false }, gate: { facts: { tries: 1, head_commit: head }, decision: answer("try_again", "checks_failed") } };
  const second = { try: 2, agent: { mode: "model" }, apply: { files: ["src/b"], completion: DONE, scan: { key_found: false }, size: sizeOver }, gate: { facts: { tries: 2, head_commit: head }, decision: answer("needs_person", REASON) } };
  const record = recordOfTries([first, second]);
  assert.deepEqual(record.terminal, { try: 2, stage: "apply", reason: REASON, next: "decide_on_pull_request" });
  assert.equal(record.last_published_commit, head);
  assert.match(closingComment({ record }), /^Pull request: #12\. Its last published commit on record is `ddddddd`\. The second try wrote nothing to it\.$/m);
});

// --- the screen on the agent's machine: bin/early-screen.mjs ---

// A stand-in for the secret scanner. It notes that it was called, finds nothing, and leaves an empty report.
function scannerStandIn(folder) {
  const path = join(folder, "gitleaks");
  const script = [`#!${process.execPath}`, 'const fs = require("node:fs");', 'const path = require("node:path");', "const args = process.argv.slice(2);", "fs.readFileSync(0);", 'fs.appendFileSync(path.join(__dirname, "scanner-calls.txt"), "called\\n");', 'fs.writeFileSync(args[args.indexOf("--report-path") + 1], "[]");', ""];
  writeFileSync(path, script.join("\n"), { mode: 0o755 });
  return { path, calls: () => (existsSync(join(folder, "scanner-calls.txt")) ? readFileSync(join(folder, "scanner-calls.txt"), "utf8").trim().split("\n").length : 0) };
}

const resultFile = () => JSON.stringify({ ...stamp({ mode: "model", finished: true, summary: `Done. ${MADE_UP_TEXT}` }, { place: "github-hosted", baseCommit: "a".repeat(40) }) });

// Runs the screen on a made-up hand-over whose patch is `patch`. Returns what the folder to upload holds.
function screen(patch) {
  const dir = mkdtempSync(join(tmpdir(), "factory-size-screen-"));
  const raw = join(dir, "change");
  mkdirSync(raw);
  writeFileSync(join(raw, "change.patch"), patch);
  writeFileSync(join(raw, "agent.json"), resultFile());
  const scanner = scannerStandIn(dir);
  const out = join(dir, "screened");
  const output = join(dir, "output.txt");
  const ran = spawnSync(process.execPath, [bin("early-screen.mjs"), "--scanner", scanner.path, "--in", raw, "--out", out], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } });
  const uploaded = Object.fromEntries(readdirSync(out).sort().map((name) => [name, readFileSync(join(out, name))]));
  return { status: ran.status, printed: `${ran.stdout}${ran.stderr}`, uploaded, result: outputsIn(output).result, scans: scanner.calls() };
}

// A patch of exactly this many bytes. The screen counts and scans it. It does not apply it.
const patchOf = (bytes, unit = "a") => Buffer.from(`+${unit.repeat((bytes - 2) / Buffer.byteLength(unit))}\n`, "utf8");

test("the screen hands over a patch one byte below the ceiling, and one exactly at it, as they are", () => {
  for (const bytes of [TRANSFER_CEILING - 1, TRANSFER_CEILING]) {
    const patch = patchOf(bytes);
    assert.equal(patch.length, bytes);
    const screened = screen(patch);
    assert.equal(screened.status, 0, screened.printed);
    assert.equal(screened.result, "clean");
    assert.deepEqual(Object.keys(screened.uploaded), ["agent.json", "change.patch"]);
    assert.equal(screened.uploaded["change.patch"].equals(patch), true);
    assert.equal(screened.scans > 0, true);
  }
});

test("the screen uploads no patch that is one byte over the ceiling: one short result file takes its place", () => {
  const patch = patchOf(TRANSFER_CEILING + 1);
  assert.equal(patch.length, TRANSFER_CEILING + 1);
  const screened = screen(patch);
  // It ends normally, so the short result file is uploaded and the gate can say why nothing was written.
  assert.equal(screened.status, 0, screened.printed);
  assert.equal(screened.result, "too_large");
  assert.deepEqual(Object.keys(screened.uploaded), ["agent.json"]);
  assert.deepEqual(JSON.parse(screened.uploaded["agent.json"]), { hand_over_version: 1, place: "github-hosted", base_commit: "a".repeat(40), mode: "model", finished: true, transfer: { result: "refused", bytes: TRANSFER_CEILING + 1, limit: TRANSFER_CEILING } });
  // The agent's own words are not uploaded, and nothing the patch holds is printed.
  assert.equal(screened.uploaded["agent.json"].includes(MADE_UP_TEXT), false);
  assert.equal(screened.printed.includes(MADE_UP_TEXT), false);
  // The patch was not read by the scanner either.
  assert.equal(screened.scans, 0);
});

test("the screen counts bytes, not characters: accented text under the ceiling in characters is still refused", () => {
  // 250,000 accented letters: 250,002 characters and 500,002 bytes with the plus and the line break.
  const over = Buffer.from(`+${"é".repeat(TRANSFER_CEILING / 2)}\n`, "utf8");
  assert.deepEqual([over.toString("utf8").length, over.length], [TRANSFER_CEILING / 2 + 2, TRANSFER_CEILING + 2]);
  assert.equal(screen(over).result, "too_large");
  // One letter fewer is exactly at the ceiling, and is handed over.
  const at = Buffer.from(`+${"é".repeat(TRANSFER_CEILING / 2 - 1)}\n`, "utf8");
  assert.equal(at.length, TRANSFER_CEILING);
  const screened = screen(at);
  assert.equal(screened.result, "clean");
  assert.equal(screened.uploaded["change.patch"].equals(at), true);
});

// --- the apply job's command: bin/size.mjs ---

function sizeCommand(args, { cwd } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "factory-size-command-"));
  const output = join(dir, "output.txt");
  const ran = spawnSync(process.execPath, [bin("size.mjs"), ...args], { cwd: cwd ?? dir, encoding: "utf8", env: { ...process.env, ...quiet, GITHUB_OUTPUT: output } });
  return { status: ran.status, printed: `${ran.stdout}${ran.stderr}`, outputs: outputsIn(output) };
}

function handOverFolder({ patch, result = JSON.parse(resultFile()) }) {
  const folder = mkdtempSync(join(tmpdir(), "factory-size-hand-over-"));
  if (patch !== undefined) writeFileSync(join(folder, "change.patch"), patch);
  if (result !== undefined) writeJson(join(folder, "agent.json"), result);
  return folder;
}

test("the apply job counts the patch's bytes for itself: below and at the ceiling it stays, above it is removed unread", () => {
  for (const [bytes, stop] of [[TRANSFER_CEILING - 1, null], [TRANSFER_CEILING, null], [TRANSFER_CEILING + 1, "transfer_over_ceiling"]]) {
    const folder = handOverFolder({ patch: patchOf(bytes) });
    const note = join(folder, "note", "size.json");
    const ran = sizeCommand(["transfer", "--in", folder, "--note", note]);
    assert.equal(ran.status, 0, ran.printed);
    assert.equal(existsSync(join(folder, "change.patch")), stop === null, String(bytes));
    assert.deepEqual(readJson(note).transfer, { bytes, limit: TRANSFER_CEILING });
    // Until the change is measured for the reviewer too, the note does not say "within the limits".
    assert.deepEqual([readJson(note).within_limits, readJson(note).stopped_by], [false, stop ?? "not_measured"]);
    assert.equal(ran.printed.includes("a".repeat(100)), false);
  }
});

test("the apply job takes the agent's machine at its word only when that word is a refusal", () => {
  // The short result file says the patch was refused, and a patch is in the folder all the same. It is removed.
  const refused = handOverFolder({ patch: patchOf(1000), result: refusedTransfer(JSON.parse(resultFile()), 612345) });
  const note = join(refused, "note", "size.json");
  assert.equal(sizeCommand(["transfer", "--in", refused, "--note", note]).status, 0);
  assert.equal(existsSync(join(refused, "change.patch")), false);
  assert.deepEqual(readJson(note), { within_limits: false, stopped_by: "transfer_refused_by_agent_job", transfer: { bytes: 1000, limit: TRANSFER_CEILING, agent_job: { refused: true, bytes: 612345 } } });
  // No patch at all is zero bytes handed over. That is within the ceiling.
  const none = handOverFolder({});
  assert.equal(sizeCommand(["transfer", "--in", none, "--note", join(none, "size.json")]).status, 0);
  assert.deepEqual(readJson(join(none, "size.json")).transfer, { bytes: 0, limit: TRANSFER_CEILING });
  // Something named like the patch that is not an ordinary file cannot be counted, and is removed.
  const odd = handOverFolder({});
  mkdirSync(join(odd, "change.patch"));
  assert.equal(sizeCommand(["transfer", "--in", odd, "--note", join(odd, "size.json")]).status, 0);
  assert.equal(existsSync(join(odd, "change.patch")), false);
  assert.deepEqual(readJson(join(odd, "size.json")), { within_limits: false, stopped_by: "not_measured", transfer: { bytes: null, limit: TRANSFER_CEILING } });
});

test("the size command stops on a call it cannot read", () => {
  assert.equal(sizeCommand(["transfer", "--in", tmpdir()]).status, 1);
  assert.equal(sizeCommand(["measure", "--note", join(tmpdir(), "unused-size.json")]).status, 1);
  assert.equal(sizeCommand(["--note", join(tmpdir(), "unused-size.json")]).status, 1);
});

// --- the reviewer's program holds to the same definition: bin/review.mjs ---

// The review step's command for a model, with no key in reach. It stops before any request is made.
function reviewOf(diff) {
  const dir = mkdtempSync(join(tmpdir(), "factory-size-review-"));
  writeJson(join(dir, "task.json"), { number: 7, title: "Greet twice", body: "Say hello again." });
  writeFileSync(join(dir, "change.diff"), diff);
  const ran = spawnSync(process.execPath, [bin("review.mjs"), "--commit", "a".repeat(40), "--out", join(dir, "review.json"), "--task", join(dir, "task.json"), "--diff", join(dir, "change.diff"), "--model", "made-up-model"], { encoding: "utf8", env: { ...process.env, OPENAI_API_KEY: "", GITHUB_OUTPUT: join(dir, "output.txt") } });
  assert.equal(ran.status, 0, ran.stderr);
  return readJson(join(dir, "review.json"));
}

test("the reviewer's program gives no verdict on a diff over the limit, or one that hides a file, and sends neither", () => {
  // Exactly at the limit the size check lets it through. With no key, that is where it stops.
  assert.equal(reviewOf("x".repeat(REVIEW_LIMIT)).note, "the reviewer has no key");
  assert.equal(reviewOf("é".repeat(REVIEW_LIMIT)).note, "the reviewer has no key");
  const over = reviewOf("x".repeat(REVIEW_LIMIT + 1));
  assert.deepEqual([over.verdict, over.note], [null, "the change is too large to review whole"]);
  const hidden = reviewOf(["diff --git a/logo.png b/logo.png", "new file mode 100644", "Binary files /dev/null and b/logo.png differ", ""].join("\n"));
  assert.deepEqual([hidden.verdict, hidden.note], [null, "the diff names a file and does not show what is in it"]);
});

// ---------- the workflow's own step lines, run on this machine ----------

const workflow = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
// The steps of one job, as text, without the comments above jobs and steps. A job starts at "  <name>:" and a step at "      - ".
const uncommented = workflow.replace(/^(?: {2}| {6})#.*\n/gm, "");
const jobText = (job) => uncommented.split(/^ {2}(?=[a-z]+:\n)/m).find((part) => part.startsWith(`${job}:\n`)) ?? "";
const stepsOf = (job) => jobText(job).split(/^ {6}- /m).slice(1);

// One step, read from the workflow's text: its id, its condition, its variables and its command lines.
function stepNamed(job, name) {
  const text = stepsOf(job).find((step) => step.startsWith(`name: ${name}\n`));
  assert.ok(text, `the ${job} job has no step named "${name}"`);
  const variables = /^ {8}env:\n((?: {10}.*\n)+)/m.exec(text)?.[1] ?? "";
  return {
    name,
    id: /^ {8}id: (.*)$/m.exec(text)?.[1] ?? null,
    condition: /^ {8}if: (.*)$/m.exec(text)?.[1] ?? null,
    env: Object.fromEntries(variables.trimEnd().split("\n").filter(Boolean).map((line) => /^ {10}([A-Z_]+): (.*)$/.exec(line).slice(1))),
    commands: (text.split(/^ {8}run: \|\n/m)[1] ?? "").replace(/^ {10}/gm, ""),
  };
}

// A value written as `${{ a.b.c }}` or `${{ a.b || c.d }}`, looked up the way GitHub would. Any other form stops the test.
function lookUp(path, context) {
  if (!/^[A-Za-z_][\w.]*$/.test(path)) throw new Error(`this test cannot read the expression "${path}"`);
  return path.split(".").reduce((at, key) => at?.[key], context) ?? "";
}
function valueOf(written, context) {
  const expression = /^\$\{\{ (.*) \}\}$/.exec(written);
  if (!expression) {
    if (written.includes("${{")) throw new Error(`this test cannot read the value "${written}"`);
    return written.replace(/^"(.*)"$/, "$1");
  }
  for (const part of expression[1].split(" || ")) {
    const found = String(lookUp(part.trim(), context));
    if (found !== "") return found;
  }
  return "";
}
// What a condition names. A step, a job or an input this file was not given is an error, and so is a "!=" on an output
// nobody wrote: read as empty, a mistyped name would make a "!=" hold. In an "==" an output that a known step did not
// write is empty, as GitHub reads it.
function named(path, context, mustBeWritten) {
  const keys = path.split(".");
  const owner = keys.slice(0, 2).reduce((at, key) => (at !== null && typeof at === "object" && Object.hasOwn(at, key) ? at[key] : undefined), context);
  const value = keys.reduce((at, key) => at?.[key], context);
  if (owner === undefined || (mustBeWritten && value === undefined)) throw new Error(`this test was given nothing named "${path}" to read a condition with`);
  return value ?? "";
}
// A step's condition, in the one form this test reads: `a == 'x' && b != 'y'`.
function holds(condition, context) {
  const expression = /^\$\{\{ (.*) \}\}$/.exec(condition);
  if (!expression) throw new Error(`this test cannot read the condition "${condition}"`);
  return expression[1].split(" && ").every((term) => {
    const compared = /^([A-Za-z_][\w.]*) (==|!=) '([^']*)'$/.exec(term.trim());
    if (!compared) throw new Error(`this test cannot read the condition "${term}"`);
    return (String(named(compared[1], context, compared[2] === "!=")) === compared[3]) === (compared[2] === "==");
  });
}

test("a condition that names something this file was not given stops the test, and is not read as empty", () => {
  const context = { steps: { change: { outputs: { applied: "true" } }, request: { outputs: { due: "false" } }, scan: { outputs: {} } }, inputs: { try: 1, pr_number: "" } };
  assert.equal(holds("${{ steps.change.outputs.applied == 'true' && steps.request.outputs.due != 'true' && inputs.pr_number == '' }}", context), true);
  assert.equal(holds("${{ steps.request.outputs.due != 'false' }}", context), false);
  // An output that a known step did not write is empty in an "==", as GitHub reads it.
  assert.equal(holds("${{ steps.scan.outputs.key_found == 'false' }}", context), false);
  // A step, a job or an input that is not known is an error. So is a "!=" on an output nobody wrote. Read as empty, each of these would hold.
  for (const mistyped of ["steps.reqest.outputs.due != 'true'", "steps.chnge.outputs.applied == 'true'", "needs.agent.result != 'failure'", "inputs.pr_numbr == ''", "inputs.pr_numbr != 'x'", "steps.request.outputs.du != 'true'", "steps.scan.outputs.key_found != 'true'"]) {
    assert.throws(() => holds(`\${{ ${mistyped} }}`, context), /was given nothing named/, mistyped);
  }
});

// What a step wrote to GITHUB_OUTPUT: `name=value` lines, and the `name<<marker` blocks lib/io.mjs writes.
function outputsIn(file) {
  const found = {};
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  for (let index = 0; index < lines.length; index += 1) {
    const block = /^([\w-]+)<<(.+)$/.exec(lines[index]);
    const plain = /^([\w-]+)=(.*)$/.exec(lines[index]);
    if (block) {
      const end = lines.indexOf(block[2], index + 1);
      found[block[1]] = lines.slice(index + 1, end).join("\n");
      index = end;
    } else if (plain) {
      found[plain[1]] = plain[2];
    }
  }
  return found;
}

const tools = ["bash", "git", "jq"].every((tool) => spawnSync("bash", ["-c", `command -v ${tool}`]).status === 0);
const gnuShell = spawnSync("bash", ["-c", 'env --ignore-environment true && rmdir "$(mktemp --directory)"']).status === 0;
const canRun = hasOpa && tools && gnuShell;
const realGit = tools ? execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim() : "git";

// Git runs without the user's or the machine's settings, so it behaves the same everywhere.
const quiet = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.test", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.test" };
const gitBytes = (dir, ...args) => execFileSync(realGit, args, { cwd: dir, env: { ...process.env, ...quiet }, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const git = (dir, ...args) => gitBytes(dir, ...args).toString("utf8").trim();

// A made-up target repo: a bare copy that stands for GitHub, with one commit on main.
// Its settings file holds what every repo's does and nothing about size: there is no setting for the limits.
function world() {
  const dir = mkdtempSync(join(tmpdir(), "factory-size-"));
  const origin = join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  const seed = join(dir, "seed");
  git(dir, "clone", "--quiet", origin, seed);
  mkdirSync(join(seed, "src"));
  writeFileSync(join(seed, "src", "greeting.txt"), "hello\n");
  git(seed, "add", "--all");
  git(seed, "commit", "--quiet", "--message", "base");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  writeJson(join(dir, "task", "task.json"), { number: 7, title: "Greet twice", body: "Say hello again.", url: "https://example.test/7", author: "owner" });
  writeJson(join(dir, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  const head = (ref) => {
    const found = spawnSync(realGit, ["--git-dir", origin, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" });
    return found.status === 0 ? found.stdout.trim() : null;
  };
  return { dir, origin, base: git(seed, "rev-parse", "HEAD"), head, jobs: 0 };
}

// One job's machine: its own temp folder, a copy of the target repo at `ref`, and stand-ins on the PATH.
// The git stand-in notes each call and then runs git. The gh stand-in notes each call and writes nothing anywhere.
function machine(place, ref) {
  place.jobs += 1;
  const temp = join(place.dir, `job-${place.jobs}`);
  const toolsDir = join(temp, "tools");
  mkdirSync(toolsDir, { recursive: true });
  const script = (name, lines) => writeFileSync(join(toolsDir, name), `${["#!/usr/bin/env bash", ...lines].join("\n")}\n`, { mode: 0o755 });
  script("git", [`printf '%s\\n' "$*" >> "${join(temp, "git-calls.txt")}"`, `exec "${realGit}" "$@"`]);
  script("gh", [
    `printf '%s\\n' "$*" >> "${join(temp, "gh-calls.txt")}"`,
    'if [ "$1 $2" = "pr create" ]; then echo "https://github.com/example/target/pull/12"; fi',
    'if [ "$1 $2" = "pr view" ]; then echo "$FACTORY_TEST_PR_HEAD"; fi',
  ]);
  const scanner = scannerStandIn(temp);
  const work = join(temp, "work");
  git(place.dir, "clone", "--quiet", place.origin, work);
  git(work, "checkout", "--quiet", "--detach", ref);
  const calls = (name) => (existsSync(join(temp, `${name}-calls.txt`)) ? readFileSync(join(temp, `${name}-calls.txt`), "utf8").trim().split("\n") : []);
  const environment = { ...process.env, ...quiet, PATH: `${toolsDir}:${dirname(process.execPath)}:${process.env.PATH}`, OPA: opa, RUNNER_TEMP: temp, GITHUB_REPOSITORY: "example/target", GITHUB_RUN_ID: "1001", GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com", GITHUB_ACTOR: "owner" };
  return { temp, work, calls, environment, scans: scanner.calls };
}

// Runs one step's command lines as the runner would: bash, stopping at the first error, with the step's own variables.
function runStep(step, on, context) {
  const output = join(on.temp, `output-${step.id ?? "step"}.txt`);
  const env = { ...on.environment, GITHUB_OUTPUT: output };
  for (const [name, written] of Object.entries(step.env)) env[name] = valueOf(written, context);
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", step.commands], { cwd: on.work, encoding: "utf8", env });
  if (step.id) context.steps[step.id] = { outputs: outputsIn(output) };
  return ran;
}

// The agent job's side, without a model: what the agent left in its copy, a result file in the job's own form, the
// patch, collected with the workflow's own lines, and then the workflow's own screen step.
// `screened: false` stands for an agent's machine that did not keep to the ceiling: the collected folder is handed over as it is.
function agentSide(place, { ref = place.base, edit, screened = true }) {
  const on = machine(place, ref);
  edit(on.work);
  writeJson(join(on.temp, "change", "agent.json"), stamp({ mode: "model", finished: true, summary: `Done. ${MADE_UP_TEXT}` }, { place: "github-hosted", baseCommit: git(on.work, "rev-parse", "HEAD") }));
  const context = { steps: { factory: { outputs: { path: root } } } };
  const collected = runStep(stepNamed("agent", "Collect the proposed change"), on, context);
  assert.equal(collected.status, 0, collected.stderr);
  const patchBytes = statSync(join(on.temp, "change", "change.patch")).size;
  if (!screened) return { handOver: join(on.temp, "change"), patchBytes };
  const screenStep = runStep(stepNamed("agent", "Screen the proposal before it leaves this machine"), on, context);
  assert.equal(screenStep.status, 0, screenStep.stderr);
  // The job ends as failed only when the step after the upload runs: the one for a screen that gave no result.
  const stops = holds(stepNamed("agent", "Stop when the screen gave no result").condition, context);
  return { handOver: join(on.temp, "screened"), patchBytes, result: context.steps.screen.outputs.result, agentJob: stops ? "failure" : "success", printed: `${screenStep.stdout}${screenStep.stderr}`, scans: on.scans() };
}

const APPLY_STEPS = ["Check the hand-over against the contract", "Apply it to this machine's copy only", "Scan the added lines for keys", "Write the branch and the pull request"];

// The apply job, step by step, as try.yml has it. `handOver` is the folder it downloads.
// The scanner's install step is left out: a stand-in is in place.
function applyJob(place, { tryNumber = 1, ref = place.base, handOver, agentJob = "success", branch = "", pr = "", baseSha = place.base }) {
  const on = machine(place, ref);
  cpSync(join(place.dir, "task"), join(on.temp, "task"), { recursive: true });
  cpSync(handOver, join(on.temp, "change"), { recursive: true });
  const context = { steps: { factory: { outputs: { path: root } } }, needs: { agent: { result: agentJob } }, inputs: { try: tryNumber, base_sha: baseSha, branch, pr_number: pr }, github: { token: "made-up", event: { repository: { default_branch: "main" } } } };
  // Every step this harness runs is known from the start, and has no outputs until it has run. The step that decides
  // about a test the author asked for is not run here. These repos have not switched such requests on, and that step
  // then says "due=false": author-tests.test.mjs runs it, with requests on and off.
  const notRun = new Set([(context.steps.request = { outputs: { due: "false" } })]);
  for (const name of APPLY_STEPS) notRun.add((context.steps[stepNamed("apply", name).id] ??= { outputs: {} }));
  const ran = {};
  let printed = "";
  let failed = false;
  for (const name of APPLY_STEPS) {
    const step = stepNamed("apply", name);
    // A step with a condition of its own, and no status check in it, also needs every step before it to have passed.
    if (failed || (step.condition && !holds(step.condition, context))) {
      ran[name] = "skipped";
      continue;
    }
    const done = runStep(step, on, context);
    printed += `${done.stdout}${done.stderr}`;
    ran[name] = done.status === 0 ? "passed" : "failed";
    if (done.status !== 0) failed = true;
  }
  // The outputs of the steps that ran. A step that did not run, and the one this harness stands in for, have none here.
  const outputs = Object.fromEntries(Object.entries(context.steps).filter(([, step]) => !notRun.has(step)).map(([id, step]) => [id, step.outputs]));
  // What would have gone to GitHub: every push, and every call to the GitHub command line.
  const published = [...on.calls("git").filter((call) => call.startsWith("push")), ...on.calls("gh")];
  return { on, ran, outputs, published, printed, staged: git(on.work, "diff", "--cached", "--name-only"), read: (name) => readJson(join(on.temp, "apply", name)) };
}

// The gate job's one step that decides, as try.yml has it, on what the earlier jobs left behind.
function gateJob(place, applied, { tryNumber = 1, handOver, agentJob = "success", pr = "", branch = "", checks = null, review = null }) {
  const on = machine(place, place.base);
  const steps = join(on.temp, "steps");
  cpSync(join(place.dir, "task"), join(steps, "task"), { recursive: true });
  cpSync(join(applied.on.temp, "apply"), join(steps, "apply"), { recursive: true });
  // The gate job downloads the hand-over too, and deletes the patch before anything else.
  if (existsSync(join(handOver, "agent.json"))) cpSync(join(handOver, "agent.json"), join(steps, "change", "agent.json"));
  if (checks) writeJson(join(steps, "checks", "checks.json"), checks);
  if (review) writeJson(join(steps, "review", "review.json"), review);
  const published = applied.outputs.write ?? {};
  const context = { steps: { factory: { outputs: { path: root } } }, needs: { agent: { result: agentJob }, apply: { outputs: published } }, inputs: { try: tryNumber, pr_number: pr }, github: { token: "made-up" } };
  const prBranch = published.branch || branch;
  on.environment.FACTORY_TEST_PR_HEAD = prBranch ? (place.head(`refs/heads/${prBranch}`) ?? "") : "";
  const asked = runStep(stepNamed("gate", "Ask the policy"), on, context);
  assert.equal(asked.status, 0, asked.stderr);
  const read = (name) => readJson(join(steps, "gate", name));
  return { steps, outputs: context.steps.gate.outputs, decision: read("decision.json"), facts: read("facts.json"), comment: readFileSync(join(steps, "gate", "comment.md"), "utf8"), calls: on.calls("gh") };
}

// The record job's command, on the folders the tries left: what "Keep everything this try found" uploads.
function recordOf(place, tries) {
  const input = mkdtempSync(join(place.dir, "record-"));
  cpSync(join(place.dir, "task"), join(input, "task"), { recursive: true });
  tries.forEach((steps, index) => steps && cpSync(steps, join(input, `try-${index + 1}`), { recursive: true }));
  const out = join(input, "out");
  const on = machine(place, place.base);
  const ran = spawnSync(process.execPath, [bin("record.mjs"), "--in", input, "--out", out, "--factory-commit", "f00"], { encoding: "utf8", env: on.environment });
  assert.equal(ran.status, 0, ran.stderr);
  return { record: readJson(join(out, "record.json")), comment: readFileSync(join(out, "comment.md"), "utf8") };
}

const BRANCH = "factory/issue-7-run-1001";
const refs = (place) => ({ main: place.head("refs/heads/main"), branch: place.head(`refs/heads/${BRANCH}`) });
const passed = { passed: true, exit_code: 0, log_tail: "" };
const approvalOf = (commit) => ({ verdict: "approve", commit, summary: "Fine.", problems: [] });

// Zero calls that write: no push, and no call to the GitHub command line. The bare copy that stands for GitHub is unchanged.
function assertNothingWritten(place, applied, before) {
  assert.deepEqual(applied.published, [], "nothing may be pushed, and the GitHub command line may not be called");
  assert.equal(applied.ran["Write the branch and the pull request"], "skipped");
  assert.equal(applied.read("apply.json"), null);
  assert.deepEqual(applied.outputs.write, undefined);
  assert.deepEqual(refs(place), before, "the branches on GitHub are as they were");
}

// Every file under a folder, as one text. For checking that made-up text from a change is nowhere in it.
function everythingIn(folder) {
  if (!existsSync(folder)) return "";
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1")).join("\n");
}

// What a change measures on a machine of its own, with the commands the workflow uses: the patch as the agent job
// collects it, in bytes, and the whole change since the run began as the reviewer is given it, in characters.
function sizesOf(place, edit, ref = place.base) {
  place.jobs += 1;
  const work = join(place.dir, `measure-${place.jobs}`);
  git(place.dir, "clone", "--quiet", place.origin, work);
  git(work, "checkout", "--quiet", "--detach", ref);
  edit(work);
  git(work, "add", "--all");
  const review = gitBytes(work, "diff", "--cached", ...REVIEW_DIFF_OPTIONS, place.base, "--");
  return { transfer: gitBytes(work, "diff", "--cached", "--binary", "--full-index").length, review: review.toString("utf8").length, reviewBytes: review.length };
}

// An edit that adds one new file holding one long line, sized so that the change measures exactly `target`:
// "review" for characters of the whole change as the reviewer's diff, "transfer" for bytes of this try's patch.
function longLine(place, measure, target, { unit = "a", ref = place.base, name = "long.txt" } = {}) {
  const edit = (length) => (work) => writeFileSync(join(work, "src", name), `${unit.repeat(length)}\n`);
  const sized = (length) => sizesOf(place, edit(length), ref)[measure];
  const each = sized(2) - sized(1);
  const length = 1 + (target - sized(1)) / each;
  assert.ok(Number.isInteger(length) && length > 0, "this size cannot be hit with whole letters");
  return edit(length);
}

// --- the review limit, held before a branch is written ---

test("a change exactly at the review limit is written, and the reviewer is given the same text the apply job measured", { skip: !canRun }, () => {
  const place = world();
  const edit = longLine(place, "review", REVIEW_LIMIT);
  const agent = agentSide(place, { edit });
  assert.deepEqual([agent.result, agent.agentJob], ["clean", "success"]);
  const applied = applyJob(place, { handOver: agent.handOver });
  assert.deepEqual(applied.ran, Object.fromEntries(APPLY_STEPS.map((name) => [name, "passed"])));
  assert.equal(applied.outputs.change.within_limits, "true");
  assert.equal(applied.published.length, 2);
  const head = place.head(`refs/heads/${BRANCH}`);
  assert.equal(applied.outputs.write.head_commit, head);

  // The note: this try's patch in bytes, the whole change in characters, what was measured and against what.
  const note = applied.read("size.json");
  assert.deepEqual(note, {
    within_limits: true,
    base_commit: place.base,
    candidate: { parent: place.base, tree: git(applied.on.work, "rev-parse", `${head}^{tree}`) },
    transfer: { bytes: agent.patchBytes, limit: TRANSFER_CEILING },
    review: { characters: REVIEW_LIMIT, bytes: REVIEW_LIMIT, limit: REVIEW_LIMIT, files_not_shown: 0 },
    cumulative: { files: 1, lines: { added: 1, removed: 0 } },
  });

  // The review job's own line, in a copy with the whole history, as that job checks it out.
  const reviewer = machine(place, head);
  const line = /^git diff .* > "\$RUNNER_TEMP\/change\.diff"$/m.exec(stepNamed("review", "Ask for a verdict on this exact commit").commands)[0];
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", line], { cwd: reviewer.work, encoding: "utf8", env: { ...reviewer.environment, BASE_SHA: place.base } });
  assert.equal(ran.status, 0, ran.stderr);
  const given = readFileSync(join(reviewer.temp, "change.diff"), "utf8");
  assert.equal(given.length, note.review.characters);
  assert.equal(tooLarge(given), false);
  assert.equal(reviewOf(given).note, "the reviewer has no key");

  const gated = gateJob(place, applied, { handOver: agent.handOver, checks: passed, review: approvalOf(head) });
  assert.deepEqual(gated.facts.size, note);
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["would_merge", "low_risk_all_clear"]);
  assert.match(gated.comment, /^\| Size \| 60,000 of 60,000 characters as the reviewer's diff\. The patch is [\d,]+ of 500,000 bytes \|$/m);
  const { record } = recordOf(place, [gated.steps]);
  assert.equal(record.record_version, RECORD_VERSION);
  assert.deepEqual(record.tries[0].apply.size, note);
  assert.equal(record.tries[0].apply.head_commit, head);
});

test("a change one character over the review limit is not written: no branch, no pull request, and a person is told why", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const agent = agentSide(place, { edit: longLine(place, "review", REVIEW_LIMIT + 1) });
  // Its patch is far below the transfer ceiling, so the agent's job hands it over.
  assert.deepEqual([agent.result, agent.agentJob], ["clean", "success"]);
  const applied = applyJob(place, { handOver: agent.handOver });
  assert.equal(applied.outputs.change.applied, "true");
  assert.equal(applied.outputs.change.within_limits, "false");
  // It is still applied on this machine and scanned for keys, like any other change that will not be written.
  assert.equal(applied.staged, "src/long.txt");
  assert.equal(applied.ran["Scan the added lines for keys"], "passed");
  assert.deepEqual(applied.read("scan.json"), { key_found: false, findings: 0, rules: [] });
  assertNothingWritten(place, applied, before);
  assert.equal(git(applied.on.work, "rev-parse", "HEAD"), place.base, "no commit may be made on the apply job's machine");
  const note = applied.read("size.json");
  assert.deepEqual([note.within_limits, note.stopped_by, note.review.characters, note.review.limit], [false, "review_over_limit", REVIEW_LIMIT + 1, REVIEW_LIMIT]);
  assert.match(applied.printed, /60,001 characters as the reviewer's diff, over the limit of 60,000\. It is not cut short to fit\./);

  const gated = gateJob(place, applied, { handOver: agent.handOver });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON]);
  assert.deepEqual(gated.facts.agent, { job: "success", hand_over_accepted: true, finished: true });
  assert.deepEqual(gated.facts.size, note);
  assert.equal(existsSync(join(gated.steps, "gate", "feedback.json")), false, "nothing is sent back to the agent");
  assert.match(gated.comment, /it is 60,001 characters as the reviewer's diff, and the limit is 60,000\. It was not cut short to fit\. Nothing from this try was written\. There is no pull request\./);
  const { record, comment } = recordOf(place, [gated.steps]);
  assert.deepEqual(record.terminal, { try: 1, stage: "apply", reason: REASON, next: "start_again_or_take_over" });
  assert.deepEqual([record.pull_request, record.last_published_commit], [null, null]);
  assert.deepEqual(record.tries[0].apply.size, note);
  assert.match(comment, /^No pull request was opened\.$/m);
});

test("accented text: a change at the limit in characters is written though it is twice that in bytes, and one more letter stops it", { skip: !canRun }, () => {
  const place = world();
  const within = applyJob(place, { handOver: agentSide(place, { edit: longLine(place, "review", REVIEW_LIMIT, { unit: "é" }) }).handOver });
  const note = within.read("size.json");
  assert.deepEqual([note.within_limits, note.review.characters], [true, REVIEW_LIMIT]);
  // The same text is more bytes than characters, and well over the review limit as bytes.
  assert.equal(note.review.bytes > REVIEW_LIMIT * 1.9, true);
  assert.equal(note.transfer.bytes > REVIEW_LIMIT * 1.9, true);
  assert.equal(within.published.length, 2);

  const other = world();
  const before = refs(other);
  const over = applyJob(other, { handOver: agentSide(other, { edit: longLine(other, "review", REVIEW_LIMIT + 1, { unit: "é" }) }).handOver });
  assert.deepEqual([over.read("size.json").stopped_by, over.read("size.json").review.characters], ["review_over_limit", REVIEW_LIMIT + 1]);
  assertNothingWritten(other, over, before);
});

// --- the transfer ceiling, on the agent's machine and again in the apply job ---

// A change far over the ceiling, with made-up text in it and a made-up file name.
const farOver = (work) => writeFileSync(join(work, "src", `${MADE_UP_NAME}.txt`), `${`${MADE_UP_TEXT} `.repeat(40)}\n`.repeat(600));

test("a refused transfer leaves only the safe hand-off: no patch in what is uploaded, no branch, no pull request", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const agent = agentSide(place, { edit: farOver });
  assert.equal(agent.patchBytes > TRANSFER_CEILING, true);
  // The agent's job: one short result file is all it would upload, and it ends normally.
  assert.deepEqual([agent.result, agent.agentJob, agent.scans], ["too_large", "success", 0]);
  assert.deepEqual(readdirSync(agent.handOver), ["agent.json"]);
  const short = readJson(join(agent.handOver, "agent.json"));
  assert.deepEqual(short, { hand_over_version: 1, place: "github-hosted", base_commit: place.base, mode: "model", finished: true, transfer: { result: "refused", bytes: agent.patchBytes, limit: TRANSFER_CEILING } });
  assert.equal(agent.printed.includes(MADE_UP_TEXT), false);

  // The apply job: the hand-over is well formed, there is nothing to apply, and nothing is written.
  const applied = applyJob(place, { handOver: agent.handOver, agentJob: agent.agentJob });
  assert.deepEqual(applied.outputs.handover, { accepted: "true", complete: "true", early_screen: "" });
  assert.deepEqual([applied.outputs.change.applied, applied.outputs.change.within_limits], ["false", "false"]);
  assert.equal(applied.staged, "");
  assertNothingWritten(place, applied, before);
  assert.deepEqual(applied.read("size.json"), { within_limits: false, stopped_by: "transfer_refused_by_agent_job", transfer: { bytes: 0, limit: TRANSFER_CEILING, agent_job: { refused: true, bytes: agent.patchBytes } } });

  // The gate: a reason of its own, not "no change", and never a second try.
  const gated = gateJob(place, applied, { handOver: agent.handOver, agentJob: agent.agentJob });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON]);
  assert.deepEqual(gated.facts.changed_files, []);
  assert.equal(gated.outputs.label, "factory: needs a person");
  assert.equal(existsSync(join(gated.steps, "gate", "feedback.json")), false);
  assert.match(gated.comment, /the agent's job did not hand its patch over, because it was over the transfer ceiling\. That job counted [\d,]+ bytes, and the ceiling is 500,000\. It was not cut short to fit\. Nothing from this try was written\. There is no pull request\. This is never sent back to the agent\./);
  const { record, comment } = recordOf(place, [gated.steps]);
  assert.deepEqual(record.terminal, { try: 1, stage: "apply", reason: REASON, next: "start_again_or_take_over" });
  assert.equal(record.pull_request, null);
  assert.deepEqual(record.tries[0].agent.transfer, { result: "refused", bytes: agent.patchBytes, limit: TRANSFER_CEILING });

  // Sizes, the limit and the reason are recorded. The change's own text and its file name are in none of it.
  const kept = [everythingIn(agent.handOver), everythingIn(join(applied.on.temp, "apply")), everythingIn(gated.steps), JSON.stringify(record), comment, applied.printed].join("\n");
  assert.equal(kept.includes(MADE_UP_TEXT), false);
  assert.equal(kept.includes(MADE_UP_NAME), false);
});

test("the apply job holds the ceiling itself when the agent's machine did not: the patch is removed unread and nothing is written", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  // The whole collected folder is handed over, patch and all, with no word about its size.
  const agent = agentSide(place, { edit: farOver, screened: false });
  assert.deepEqual(readdirSync(agent.handOver).sort(), ["agent.json", "change.patch"]);
  const applied = applyJob(place, { handOver: agent.handOver });
  assert.deepEqual(applied.outputs.handover, { accepted: "true", complete: "true", early_screen: "" });
  assert.equal(existsSync(join(applied.on.temp, "change", "change.patch")), false, "the patch is removed from the apply job's machine");
  assert.equal(applied.on.calls("git").some((call) => call.startsWith("apply")), false, "git apply is never run on it");
  assert.equal(applied.staged, "");
  assertNothingWritten(place, applied, before);
  assert.deepEqual(applied.read("size.json"), { within_limits: false, stopped_by: "transfer_over_ceiling", transfer: { bytes: agent.patchBytes, limit: TRANSFER_CEILING } });
  assert.match(applied.printed, /over the transfer ceiling of 500,000\. It was removed from this machine before anything read it\./);
  const gated = gateJob(place, applied, { handOver: agent.handOver });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON]);
  assert.match(gated.comment, /its patch is [\d,]+ bytes, and the transfer ceiling is 500,000/);
  const kept = [everythingIn(join(applied.on.temp, "apply")), everythingIn(join(gated.steps, "gate")), applied.printed].join("\n");
  assert.equal(kept.includes(MADE_UP_TEXT), false);
  assert.equal(kept.includes(MADE_UP_NAME), false);
});

test("a patch exactly at the ceiling is handed over and applied, and one byte more is not", { skip: !canRun }, () => {
  const place = world();
  const before = refs(place);
  const at = agentSide(place, { edit: longLine(place, "transfer", TRANSFER_CEILING) });
  assert.deepEqual([at.patchBytes, at.result], [TRANSFER_CEILING, "clean"]);
  const applied = applyJob(place, { handOver: at.handOver });
  // The ceiling let it through, so it was applied here and measured. As text it is far over the review limit, and that stops it.
  assert.equal(applied.staged, "src/long.txt");
  const note = applied.read("size.json");
  assert.deepEqual([note.transfer.bytes, note.stopped_by], [TRANSFER_CEILING, "review_over_limit"]);
  assertNothingWritten(place, applied, before);

  const over = agentSide(place, { edit: longLine(place, "transfer", TRANSFER_CEILING + 1) });
  assert.deepEqual([over.patchBytes, over.result], [TRANSFER_CEILING + 1, "too_large"]);
  assert.deepEqual(readdirSync(over.handOver), ["agent.json"]);
  // And on the apply job's own count, without the agent's machine saying so.
  const unscreened = agentSide(place, { edit: longLine(place, "transfer", TRANSFER_CEILING + 1), screened: false });
  const refused = applyJob(place, { handOver: unscreened.handOver });
  assert.equal(refused.staged, "");
  assert.deepEqual(refused.read("size.json"), { within_limits: false, stopped_by: "transfer_over_ceiling", transfer: { bytes: TRANSFER_CEILING + 1, limit: TRANSFER_CEILING } });
  assertNothingWritten(place, refused, before);
});

// --- growth across two tries ---

// A first try that is written and sent back: its checks fail, so the gate says "try again".
function firstTry(place, edit) {
  const agent = agentSide(place, { edit });
  const applied = applyJob(place, { handOver: agent.handOver });
  assert.equal(applied.published.length, 2, "the first try is written");
  const gated = gateJob(place, applied, { handOver: agent.handOver, checks: { passed: false, exit_code: 1, log_tail: "one test failed" } });
  assert.deepEqual([gated.decision.result, gated.decision.reason], ["try_again", "checks_failed"]);
  return { head: applied.outputs.write.head_commit, branch: applied.outputs.write.branch, pr: applied.outputs.write.pr_number, gated, note: applied.read("size.json") };
}

test("the second try is measured with the first: together at the limit they are written, one character more and they are not", { skip: !canRun }, () => {
  for (const [target, written] of [[REVIEW_LIMIT, true], [REVIEW_LIMIT + 1, false]]) {
    const place = world();
    const first = firstTry(place, longLine(place, "review", 40000, { name: "one.txt" }));
    assert.deepEqual([first.note.within_limits, first.note.review.characters], [true, 40000]);
    const before = refs(place);
    assert.equal(before.branch, first.head);

    // The second try's own part is small. Only the whole change since the run began reaches the limit.
    const edit = longLine(place, "review", target, { ref: first.head, name: "two.txt" });
    const agent = agentSide(place, { ref: first.head, edit });
    assert.equal(agent.patchBytes < 25000, true);
    const applied = applyJob(place, { tryNumber: 2, ref: first.head, handOver: agent.handOver, branch: first.branch, pr: first.pr });
    const note = applied.read("size.json");
    // Measured against the commit the run started from, on top of the first try's commit.
    assert.deepEqual([note.base_commit, note.candidate.parent], [place.base, first.head]);
    assert.deepEqual([note.review.characters, note.transfer.bytes], [target, agent.patchBytes]);
    assert.deepEqual(note.cumulative, { files: 2, lines: { added: 2, removed: 0 } });
    assert.deepEqual(applied.read("changed-files.json").files, ["src/two.txt"]);

    if (written) {
      assert.equal(note.within_limits, true);
      assert.equal(applied.published.length, 2);
      assert.equal(applied.published[0], `push --quiet origin HEAD:refs/heads/${first.branch}`);
      assert.match(applied.published[1], /^pr comment 12 /);
      const head = place.head(`refs/heads/${first.branch}`);
      assert.equal(note.candidate.tree, git(applied.on.work, "rev-parse", `${head}^{tree}`));
      const gated = gateJob(place, applied, { tryNumber: 2, handOver: agent.handOver, pr: first.pr, checks: passed, review: approvalOf(head) });
      assert.deepEqual([gated.decision.result, gated.decision.reason], ["would_merge", "low_risk_all_clear"]);
      continue;
    }

    // Over the limit: the pull request from the first try stays exactly as it is.
    assert.deepEqual([note.within_limits, note.stopped_by], [false, "review_over_limit"]);
    assertNothingWritten(place, applied, before);
    assert.equal(place.head(`refs/heads/${first.branch}`), first.head);
    assert.equal(git(applied.on.work, "rev-parse", "HEAD"), first.head, "no commit may be made on the apply job's machine");
    const gated = gateJob(place, applied, { tryNumber: 2, handOver: agent.handOver, pr: first.pr, branch: first.branch });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON]);
    assert.equal(gated.facts.head_commit, first.head);
    // The gate job reads the pull request's head and writes nothing with that call.
    assert.equal(gated.calls.length, 1);
    assert.match(gated.calls[0], /^pr view 12 /);
    assert.match(gated.comment, new RegExp(`it is 60,001 characters as the reviewer's diff, and the limit is 60,000\\. It was not cut short to fit\\. Nothing from this try was written\\. The pull request still ends at commit \`${first.head.slice(0, 7)}\`\\.`));
    const { record, comment } = recordOf(place, [first.gated.steps, gated.steps]);
    assert.equal(record.record_version, RECORD_VERSION);
    assert.deepEqual(record.outcome, gated.decision);
    assert.deepEqual(record.terminal, { try: 2, stage: "apply", reason: REASON, next: "decide_on_pull_request" });
    assert.deepEqual([record.pull_request, record.last_published_commit], [12, first.head]);
    assert.deepEqual(record.last_decision, { try: 2, ...gated.decision });
    assert.match(comment, /The second try wrote nothing to it\./);
  }
});

test("a second try whose patch is over the ceiling leaves the first try's pull request as it is", { skip: !canRun }, () => {
  for (const screened of [true, false]) {
    const place = world();
    const first = firstTry(place, (work) => writeFileSync(join(work, "src", "greeting.txt"), "hello\nhello again\n"));
    const before = refs(place);
    const agent = agentSide(place, { ref: first.head, edit: farOver, screened });
    const applied = applyJob(place, { tryNumber: 2, ref: first.head, handOver: agent.handOver, branch: first.branch, pr: first.pr });
    assert.equal(applied.staged, "");
    assertNothingWritten(place, applied, before);
    assert.equal(place.head(`refs/heads/${first.branch}`), first.head);
    assert.equal(applied.read("size.json").stopped_by, screened ? "transfer_refused_by_agent_job" : "transfer_over_ceiling");
    const gated = gateJob(place, applied, { tryNumber: 2, handOver: agent.handOver, pr: first.pr, branch: first.branch });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON]);
    assert.match(gated.comment, new RegExp(`Nothing from this try was written\\. The pull request still ends at commit \`${first.head.slice(0, 7)}\`\\.`));
    const { record } = recordOf(place, [first.gated.steps, gated.steps]);
    assert.deepEqual(record.terminal, { try: 2, stage: "apply", reason: REASON, next: "decide_on_pull_request" });
    assert.equal(record.last_published_commit, first.head);
  }
});

// --- a file that cannot be shown, and a size that cannot be measured ---

test("a change with a file the reviewer's diff does not show is not written", { skip: !canRun }, () => {
  const cases = [
    { name: "a binary file", edit: (work) => writeFileSync(join(work, "src", "logo.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x00])), files: 1 },
    // A line in .gitattributes makes git leave a text file out of the diff, as it does for a binary one.
    { name: "a text file the change tells git not to show", edit: (work) => [writeFileSync(join(work, "src", "notes.txt"), `${MADE_UP_TEXT}\n`), writeFileSync(join(work, ".gitattributes"), "src/notes.txt -diff\n")], files: 2 },
  ];
  for (const { name, edit, files } of cases) {
    const place = world();
    const before = refs(place);
    // Handed over as collected: the screen on the agent's machine is not what this test is about.
    const agent = agentSide(place, { edit, screened: false });
    const applied = applyJob(place, { handOver: agent.handOver });
    assert.equal(applied.outputs.change.applied, "true", name);
    assert.equal(applied.ran["Scan the added lines for keys"], "passed", name);
    assertNothingWritten(place, applied, before);
    const note = applied.read("size.json");
    assert.deepEqual([note.within_limits, note.stopped_by, note.review.files_not_shown, note.cumulative.files], [false, "file_not_shown", 1, files], name);
    assert.equal(note.review.characters < 1000, true, name);
    const gated = gateJob(place, applied, { handOver: agent.handOver });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON], name);
    assert.match(gated.comment, /the reviewer's diff names 1 file\(s\) without showing what is in them, as it does for a binary file/, name);
  }
});

test("a change whose size cannot be measured is not written", { skip: !canRun }, () => {
  const edit = (work) => writeFileSync(join(work, "src", "greeting.txt"), "hello\nhello again\n");
  // The commit the run started from is not a commit id, and then is one that nobody holds.
  for (const baseSha of ["", "main", "f".repeat(40)]) {
    const place = world();
    const before = refs(place);
    const agent = agentSide(place, { edit });
    const applied = applyJob(place, { handOver: agent.handOver, baseSha });
    assert.deepEqual([applied.outputs.change.applied, applied.outputs.change.within_limits], ["true", "false"], baseSha);
    assert.deepEqual(applied.read("size.json"), { within_limits: false, stopped_by: "not_measured", transfer: { bytes: agent.patchBytes, limit: TRANSFER_CEILING } }, baseSha);
    assertNothingWritten(place, applied, before);
    const gated = gateJob(place, applied, { handOver: agent.handOver });
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON], baseSha);
    assert.match(gated.comment, /its size could not be measured/, baseSha);
  }
});

test("the review measure alone, without the transfer measure before it, never says within the limits", { skip: !canRun }, () => {
  const place = world();
  const on = machine(place, place.base);
  writeFileSync(join(on.work, "src", "greeting.txt"), "hello\nhello again\n");
  git(on.work, "add", "--all");
  const note = join(on.temp, "apply", "size.json");
  const ran = sizeCommand(["review", "--base", place.base, "--note", note], { cwd: on.work });
  assert.equal(ran.status, 0, ran.printed);
  assert.equal(ran.outputs.within_limits, "false");
  assert.deepEqual(readJson(note), { within_limits: false, stopped_by: "not_measured" });
  // With the transfer measure in place the same change is within both.
  assert.equal(sizeCommand(["transfer", "--in", handOverFolder({ patch: patchOf(200) }), "--note", note]).status, 0);
  const again = sizeCommand(["review", "--base", place.base, "--note", note], { cwd: on.work });
  assert.equal(again.outputs.within_limits, "true");
  assert.equal(readJson(note).within_limits, true);
});

// --- the gate job's command on what the apply job left ---

// bin/gate.mjs on a folder of made-up files. The agent step's facts are supplied, as the apply job would leave them.
function gateOn(size, { files = ["src/greeting.txt"], head = "c1".repeat(20) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "factory-size-gate-"));
  const input = join(dir, "steps");
  writeJson(join(input, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  writeJson(join(input, "apply", "changed-files.json"), { files });
  writeJson(join(input, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  writeJson(join(input, "apply", "scan.json"), { key_found: false });
  writeJson(join(input, "checks", "checks.json"), passed);
  writeJson(join(input, "review", "review.json"), approvalOf(head));
  if (typeof size === "string") writeFileSync(join(input, "apply", "size.json"), size);
  else if (size !== undefined) writeJson(join(input, "apply", "size.json"), size);
  const out = join(dir, "gate");
  const ran = spawnSync(process.execPath, [bin("gate.mjs"), "--try", "1", "--in", input, "--policy", join(root, "policy"), "--head", head, "--agent-job", "success", "--out", out], { encoding: "utf8", env: { ...process.env, OPA: opa, GITHUB_OUTPUT: join(dir, "output.txt") } });
  assert.equal(ran.status, 0, ran.stderr);
  return { facts: readJson(join(out, "facts.json")), decision: readJson(join(out, "decision.json")) };
}

test("the gate answers on the note: none is the older rules, one in any other form is a person", { skip: !hasOpa }, () => {
  // No note at all: facts as they were written before the limits. Everything else is clear, so the answer is as before.
  const none = gateOn(undefined);
  assert.equal(Object.hasOwn(none.facts, "size"), false);
  assert.deepEqual([none.decision.result, none.decision.reason], ["would_merge", "low_risk_all_clear"]);
  // A note within both limits changes nothing.
  const within = { transfer: { bytes: 300, limit: TRANSFER_CEILING }, review: { characters: 280, bytes: 280, limit: REVIEW_LIMIT, files_not_shown: 0 } };
  assert.deepEqual([gateOn(within).decision.result, gateOn(within).decision.reason], ["would_merge", "low_risk_all_clear"]);
  // A note that cannot be read, an empty one, one with a claim and no sizes, and one over a limit.
  for (const note of ["this is not a note", "", {}, { within_limits: true }, { ...within, review: { ...within.review, characters: REVIEW_LIMIT + 1 } }, { ...within, transfer: { bytes: TRANSFER_CEILING + 1 } }]) {
    const gated = gateOn(note);
    assert.equal(gated.facts.size.within_limits, false, JSON.stringify(note));
    assert.deepEqual([gated.decision.result, gated.decision.reason], ["needs_person", REASON], JSON.stringify(note));
  }
  // Four answers only.
  assert.deepEqual(Object.keys(gateOn(within).decision), ["result", "reason", "tier", "policy_version", "protections"]);
});

// --- what the workflow file says ---

test("the review job asks git for the diff with the options the apply job measured with", () => {
  const review = stepNamed("review", "Ask for a verdict on this exact commit");
  assert.equal(review.commands.includes(`git diff ${REVIEW_DIFF_OPTIONS.join(" ")} "$BASE_SHA" HEAD > "$RUNNER_TEMP/change.diff"`), true);
  assert.equal((review.commands.match(/git diff /g) ?? []).length, 1);
  // The model path still reads that file, and the reviewer's key is still withheld in a rehearsal.
  assert.match(review.commands, /--diff "\$RUNNER_TEMP\/change\.diff" --model "\$MODEL"/);
  assert.equal(review.env.OPENAI_API_KEY, "${{ inputs.rehearsal == '' && secrets.OPENAI_API_KEY || '' }}");
});

test("the apply job counts the patch before it applies it, measures the change after, and writes only within the limits", () => {
  const apply = stepNamed("apply", "Apply it to this machine's copy only");
  const lines = apply.commands.split("\n").filter((line) => line !== "" && !line.trimStart().startsWith("#"));
  const at = (pattern) => lines.findIndex((line) => pattern.test(line));
  const transfer = at(/^node "\$FACTORY\/pipeline\/bin\/size\.mjs" transfer --in "\$RUNNER_TEMP\/change" --note "\$RUNNER_TEMP\/apply\/size\.json"$/);
  const applies = at(/^\s*git apply --index "\$proposal"/);
  const measure = at(/^node "\$FACTORY\/pipeline\/bin\/size\.mjs" review --base "\$BASE_SHA" --note "\$RUNNER_TEMP\/apply\/size\.json"$/);
  assert.equal(transfer >= 0 && applies > transfer && measure > applies, true);
  // The patch the transfer measure looks at is the one the next lines would apply.
  assert.equal(lines[0], 'proposal="$RUNNER_TEMP/change/change.patch"');
  assert.equal(apply.env.BASE_SHA, "${{ inputs.base_sha }}");
  // The note goes into the folder the job uploads, so the gate and the record get it.
  const kept = stepsOf("apply").find((step) => step.startsWith("name: Keep what this step found\n"));
  assert.match(kept, /^ {10}path: \$\{\{ runner\.temp \}\}\/apply$/m);
  const write = stepNamed("apply", "Write the branch and the pull request");
  assert.equal(write.condition.includes("steps.change.outputs.within_limits == 'true'"), true);
  assert.doesNotMatch(write.condition, /always\(\)|cancelled\(\)|failure\(\)|success\(\)|\|\|/);
});

test("the agent job still uploads only the folder the screen filled, and a refused transfer does not fail the job", () => {
  const steps = stepsOf("agent");
  const uploads = steps.filter((step) => step.includes("uses: actions/upload-artifact@"));
  assert.equal(uploads.length, 1);
  assert.match(uploads[0], /^ {10}path: \$\{\{ runner\.temp \}\}\/screened$/m);
  const screenStep = stepNamed("agent", "Screen the proposal before it leaves this machine");
  assert.match(screenStep.commands, /early-screen\.mjs" --scanner "\$RUNNER_TEMP\/gitleaks" \\\n\s+--in "\$RUNNER_TEMP\/change" --out "\$RUNNER_TEMP\/screened"/);
  assert.equal(stepNamed("agent", "Stop when the screen gave no result").condition, "${{ steps.screen.outputs.result == 'unknown' }}");
  // The two model steps are still behind their condition.
  for (const name of ["Install Claude Code", "Run the agent"]) assert.equal(stepNamed("agent", name).condition, "${{ inputs.rehearsal == '' }}");
});
