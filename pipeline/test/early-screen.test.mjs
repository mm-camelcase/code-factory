// Tests for the early screen: the look for keys on the agent's machine, before anything is uploaded,
// and what the apply job does with its answer. Run with: node --test pipeline/test/*.test.mjs
// The scanner here is a stand-in script and the "key" is an inert made-up marker.
// No test holds a credential, or a string a real scanner would flag.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { rehearsalResult } from "../lib/agent.mjs";
import { hasBinarySection, partsToScreen, readEarlyScreen, screenOutcome, shortResult, withEarlyScreen } from "../lib/early-screen.mjs";
import { checkHandOver, stamp } from "../lib/handover.mjs";
import { writeJson } from "../lib/io.mjs";
import { buildRecord } from "../lib/record.mjs";
import { scanResult } from "../lib/scan.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = (name) => join(here, "..", "bin", name);
const root = join(here, "..", "..");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

// An inert made-up marker. It is not a credential and does not look like one.
// The stand-in scanner below is told to treat it as a finding.
const MARKER = "MADE-UP-MARKER-not-a-key";
const SUMMARY = "I changed the greeting. One odd value turned up on the way";
const baseCommit = "a".repeat(40);

const patchWith = (line) =>
  ["diff --git a/src/greeting.txt b/src/greeting.txt", `index ${"1".repeat(40)}..${"2".repeat(40)} 100644`, "--- a/src/greeting.txt", "+++ b/src/greeting.txt", "@@ -1 +1,2 @@", " hello", `+${line}`, ""].join("\n");
const binaryPatch = ["diff --git a/logo.bin b/logo.bin", "new file mode 100644", `index ${"0".repeat(40)}..${"3".repeat(40)}`, "GIT binary patch", "literal 4", "LcmZQzWMT#Y01f~L", "", "literal 0", "HcmV?d00001", "", ""].join("\n");
const reported = (changes = {}) => stamp({ mode: "model", finished: true, models: ["model-a"], turns: 3, summary: SUMMARY, note: "a note", ...changes }, { place: "github-hosted", baseCommit });
const resultWith = (changes) => `${JSON.stringify(reported(changes), null, 2)}\n`;
const SHORT = { hand_over_version: 1, place: "github-hosted", base_commit: baseCommit, mode: "model", finished: true };
const report = (...rules) => JSON.stringify(rules.map((RuleID) => ({ RuleID, Match: `value = ${MARKER}`, Secret: MARKER })));

// --- what the scanner is given ---

test("the scanner gets each file as it will be uploaded, and the result file's text with its line breaks back", () => {
  const patch = Buffer.from(patchWith("hello again"));
  const result = Buffer.from(resultWith({ summary: `The value is:\n${MARKER}` }));
  const prepared = partsToScreen({ patch, result });
  assert.deepEqual(prepared.parts.map((part) => part.of), ["the patch", "the result file", "the result file"]);
  assert.ok(prepared.parts[0].bytes.equals(patch));
  assert.ok(prepared.parts[1].bytes.equals(result));
  // In the file a line break is the two characters \ and n, so the marker does not start a word there.
  assert.ok(prepared.parts[1].bytes.toString().includes(`is:\\n${MARKER}`));
  assert.match(prepared.parts[2].bytes.toString(), new RegExp(`^${MARKER}$`, "m"));
  assert.equal(prepared.reported.mode, "model");
  assert.equal(prepared.problem, undefined);
});

test("a hand-over the scanner cannot read into is never screened as clean", () => {
  const result = Buffer.from(resultWith());
  assert.match(partsToScreen({ patch: null, result }).problem, /missing/);
  assert.match(partsToScreen({ patch: Buffer.from(""), result: null }).problem, /missing/);
  assert.match(partsToScreen({ patch: Buffer.from(binaryPatch), result }).problem, /binary/);
  assert.match(partsToScreen({ patch: Buffer.from(""), result: Buffer.from("not json") }).problem, /result file/);
  assert.match(partsToScreen({ patch: Buffer.from(""), result: Buffer.from("[1]") }).problem, /result file/);
  for (const refused of [{ patch: null, result }, { patch: Buffer.from(binaryPatch), result }]) {
    assert.equal(partsToScreen(refused).parts, undefined);
    assert.equal(partsToScreen(refused).reported.mode, "model");
  }
  // A line of the change that only says the words is not a binary file. An empty patch is no change, and is fine.
  assert.equal(hasBinarySection(patchWith("GIT binary patch")), false);
  assert.equal(hasBinarySection(binaryPatch), true);
  assert.equal(partsToScreen({ patch: Buffer.from(""), result }).problem, undefined);
});

// --- the outcome ---

test("a clean report for every part is clean, a finding is a key, and no result is unknown", () => {
  const clean = { exitCode: 0, report: "[]" };
  assert.deepEqual(screenOutcome([{ of: "the patch", ...clean }, { of: "the result file", ...clean }]), { result: "clean" });
  assert.deepEqual(
    screenOutcome([{ of: "the patch", ...clean }, { of: "the result file", exitCode: 0, report: report("rule-b") }, { of: "the result file", exitCode: 0, report: report("rule-b", "rule-a") }]),
    { result: "key_found", found_in: ["the result file"], rules: ["rule-a", "rule-b"] },
  );
  const unknown = { result: "unknown", reason: "scanner_failed" };
  assert.deepEqual(screenOutcome([{ of: "the patch", exitCode: 2, report: null }, { of: "the result file", ...clean }]), unknown);
  assert.deepEqual(screenOutcome([{ of: "the patch", exitCode: null, report: "[]" }]), unknown);
  assert.deepEqual(screenOutcome([{ of: "the patch", exitCode: 0, report: "this is not a report" }]), unknown);
  assert.deepEqual(screenOutcome([{ of: "the patch", exitCode: 0, report: null }]), unknown);
  assert.deepEqual(screenOutcome([]), unknown);
});

test("a finding and a scanner failure are kept apart", () => {
  // A report left by a scanner run that failed is not believed.
  assert.equal(screenOutcome([{ of: "the patch", exitCode: 1, report: report("rule-a") }]).result, "unknown");
  // A finding in one part stands, even when another part gave no result.
  assert.equal(screenOutcome([{ of: "the patch", exitCode: 0, report: report("rule-a") }, { of: "the result file", exitCode: 2, report: null }]).result, "key_found");
});

test("a rule name that is not a plain id is not passed on", () => {
  const outcome = screenOutcome([{ of: "the patch", exitCode: 0, report: JSON.stringify([{ RuleID: `rule ${MARKER} <b>` }, { RuleID: "plain-rule" }]) }]);
  assert.deepEqual(outcome.rules, ["other", "plain-rule"]);
});

// --- the short result file ---

test("the short result keeps the five required fields and nothing anyone wrote", () => {
  const full = reported({ summary: `${SUMMARY}: ${MARKER}`, note: MARKER, stopped_because: MARKER, models: [MARKER], limits: { cli_version: MARKER } });
  assert.deepEqual(shortResult(full, { result: "key_found", found_in: ["the patch"], rules: ["rule-a"] }), { ...SHORT, early_screen: { result: "key_found" } });
  assert.deepEqual(shortResult(full, { result: "unknown", reason: "not_inspectable" }), { ...SHORT, early_screen: { result: "unknown", reason: "not_inspectable" } });
  assert.deepEqual(shortResult(full, { result: "unknown", reason: MARKER }).early_screen, { result: "unknown", reason: "scanner_failed" });
});

test("a required field that is not in its fixed form is left out of the short result", () => {
  const odd = { hand_over_version: MARKER, place: `somewhere ${MARKER}`, base_commit: MARKER, mode: MARKER, finished: MARKER, early_screen: { result: "clean" } };
  assert.deepEqual(shortResult(odd, { result: "key_found" }), { early_screen: { result: "key_found" } });
  assert.deepEqual(shortResult(null, { result: "unknown", reason: "scanner_failed" }), { early_screen: { result: "unknown", reason: "scanner_failed" } });
});

test("a short result still fits the contract, and a rehearsal stays marked as one", () => {
  const rehearsal = stamp(rehearsalResult({ name: "made-up-key", fixtureFound: true }), { place: "github-hosted", baseCommit });
  const short = shortResult(rehearsal, { result: "key_found" });
  assert.equal(short.note, undefined);
  assert.equal(checkHandOver(short, { baseCommit, places: [{ id: "github-hosted", status: "practice mode" }] }).accepted, true);
  const record = buildRecord({ run: { id: 1 }, repo: "o/r", startedBy: "owner", factoryCommit: "f00", task: null, tries: [{ try: 1, agent: short, apply: null, gate: null }] });
  assert.equal(record.rehearsal, true);
});

// --- what the apply job reads ---

test("the apply job reads the early screen's answer, and anything it does not know is unknown", () => {
  assert.equal(readEarlyScreen(reported()), null);
  assert.equal(readEarlyScreen(null), null);
  assert.deepEqual(readEarlyScreen({ early_screen: { result: "key_found" } }), { result: "key_found" });
  assert.deepEqual(readEarlyScreen({ early_screen: { result: "unknown", reason: "not_inspectable" } }), { result: "unknown", reason: "not_inspectable" });
  for (const odd of [null, "clean", { result: "clean" }, { result: MARKER, reason: MARKER }, [], 0]) {
    assert.deepEqual(readEarlyScreen({ early_screen: odd }), { result: "unknown", reason: null });
  }
});

test("the early screen can only make the apply job's own scan stricter", () => {
  const clean = scanResult("[]");
  const found = scanResult(report("rule-a"));
  assert.equal(withEarlyScreen(clean, ""), clean);
  assert.equal(withEarlyScreen(found, ""), found);
  assert.deepEqual(withEarlyScreen(clean, "key_found"), { key_found: true, findings: 0, rules: [], early_screen: "key_found" });
  assert.equal(withEarlyScreen(found, "key_found").key_found, true);
  assert.equal(withEarlyScreen(clean, "unknown"), null);
  assert.equal(withEarlyScreen(clean, "clean"), null);
});

// --- the screen itself, with a stand-in scanner ---

// A stand-in for the secret scanner. It takes the real scanner's options, reads what it is given and
// writes a report in the real scanner's shape. It "finds" only the made-up marker, and only where a
// word starts, as the real scanner's rules do. Like a real report, its report repeats the text it
// matched: that is why a report is never uploaded. It notes how it was called, for the tests to read.
function standIn(dir, mode) {
  const folder = join(dir, "scanner");
  mkdirSync(folder);
  const path = join(folder, "gitleaks");
  const script = [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "const args = process.argv.slice(2);",
    'const report = args[args.indexOf("--report-path") + 1];',
    'const given = fs.readFileSync(0, "utf8");',
    'const call = { args, report, given, folder: process.cwd(), inFolder: fs.readdirSync("."), env: Object.keys(process.env) };',
    'fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify(call) + "\\n");',
    `const mode = ${JSON.stringify(mode)};`,
    'if (mode === "fails") process.exit(2);',
    'if (mode === "leaves no report") process.exit(0);',
    'if (mode === "leaves an unreadable report") { fs.writeFileSync(report, "this is not a report"); process.exit(0); }',
    `const marker = new RegExp("(^|[^A-Za-z0-9])" + ${JSON.stringify(MARKER)});`,
    'const line = given.split("\\n").find((text) => marker.test(text));',
    `fs.writeFileSync(report, JSON.stringify(line === undefined ? [] : [{ RuleID: "stand-in-rule", Match: line, Secret: ${JSON.stringify(MARKER)} }]));`,
    "",
  ].join("\n");
  writeFileSync(path, script, { mode: 0o755 });
  const calls = () => (existsSync(join(folder, "calls.jsonl")) ? readFileSync(join(folder, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { path, calls };
}

// Runs the screen on a made-up hand-over. `raw` is the folder the agent job collected into, `out` the folder it would upload.
function screen({ patch = patchWith("hello again"), result = resultWith(), mode = "works", scanner, leftOver = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "factory-screen-"));
  const raw = join(dir, "change");
  mkdirSync(raw);
  if (patch !== null) writeFileSync(join(raw, "change.patch"), patch);
  if (result !== null) writeFileSync(join(raw, "agent.json"), result);
  const scannerStandIn = standIn(dir, mode);
  const out = join(dir, "screened");
  if (leftOver) writeJson(join(out, "left-over.json"), {});
  const ran = spawnSync(process.execPath, [bin("early-screen.mjs"), "--scanner", scanner ?? scannerStandIn.path, "--in", raw, "--out", out], {
    encoding: "utf8",
    // Two things the scanner must not be handed: a stand-in for the model key, and a settings file named by a variable.
    env: { ...process.env, GITHUB_OUTPUT: "", FACTORY_TEST_MODEL_KEY: "made-up", GITLEAKS_CONFIG: join(dir, "settings.toml") },
  });
  const staged = existsSync(out) ? Object.fromEntries(readdirSync(out).sort().map((name) => [name, readFileSync(join(out, name), "utf8")])) : null;
  return { out, status: ran.status, printed: `${ran.stdout}${ran.stderr}`, staged, calls: scannerStandIn.calls() };
}

// Nothing that would be uploaded, and nothing printed to the job log, may hold what the agent or the scanner wrote.
function assertNothingRaw({ staged, printed }) {
  const leaving = `${JSON.stringify(staged)}\n${printed}`;
  assert.ok(!leaving.includes(MARKER), "the marker must not leave the machine");
  assert.doesNotMatch(leaving, /odd value turned up|a note|model-a|RuleID|Secret/);
}

test("nothing found: both files are handed over exactly as they were", () => {
  const patch = patchWith("hello again");
  const result = resultWith();
  const ran = screen({ patch, result });
  assert.equal(ran.status, 0);
  assert.match(ran.printed, /^result=clean$/m);
  assert.deepEqual(ran.staged, { "agent.json": result, "change.patch": patch });
  // The scanner read those same bytes, and the text inside the result file.
  assert.equal(ran.calls.length, 3);
  assert.deepEqual([ran.calls[0].given, ran.calls[1].given], [patch, result]);
  assert.ok(ran.calls[2].given.includes(SUMMARY));
});

test("the scanner runs where nothing from the repo or the job can steer it, and its reports are not kept", () => {
  const ran = screen();
  for (const call of ran.calls) {
    assert.deepEqual(call.args.slice(0, -1), ["stdin", "--no-banner", "--redact", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path"]);
    assert.deepEqual(call.inFolder, []);
    for (const name of ["FACTORY_TEST_MODEL_KEY", "GITLEAKS_CONFIG", "GITHUB_OUTPUT", "PATH", "HOME"]) assert.ok(!call.env.includes(name), `${name} reached the scanner`);
    assert.ok(!call.report.startsWith(ran.out) && !call.folder.startsWith(ran.out));
    assert.equal(existsSync(call.report), false);
    assert.equal(existsSync(call.folder), false);
  }
});

test("a marker in the patch: only a short result file is uploaded, and nothing raw is printed", () => {
  const ran = screen({ patch: patchWith(`value = ${MARKER}`) });
  assert.equal(ran.status, 0);
  assert.match(ran.printed, /^result=key_found$/m);
  assert.match(ran.printed, /found a possible key in the patch \(stand-in-rule\)/);
  assert.deepEqual(Object.keys(ran.staged), ["agent.json"]);
  assert.deepEqual(JSON.parse(ran.staged["agent.json"]), { ...SHORT, early_screen: { result: "key_found" } });
  assertNothingRaw(ran);
});

test("a marker in the agent's own words, right after a line break, is found too", () => {
  const ran = screen({ result: resultWith({ summary: `${SUMMARY}:\n${MARKER}` }) });
  assert.match(ran.printed, /^result=key_found$/m);
  assert.match(ran.printed, /found a possible key in the result file \(stand-in-rule\)/);
  // The patch did not hold it, and the result file as stored did not show it. The text inside the file did.
  const startsAWord = new RegExp(`(^|[^A-Za-z0-9])${MARKER}`, "m");
  assert.deepEqual(ran.calls.map((call) => startsAWord.test(call.given)), [false, false, true]);
  assert.deepEqual(JSON.parse(ran.staged["agent.json"]), { ...SHORT, early_screen: { result: "key_found" } });
  assert.deepEqual(Object.keys(ran.staged), ["agent.json"]);
  assertNothingRaw(ran);
});

test("no result from the scanner is unknown, never clean, and still uploads nothing raw", () => {
  const withMarker = { patch: patchWith(`value = ${MARKER}`), result: resultWith({ summary: `${SUMMARY}: ${MARKER}` }) };
  const cases = [{ mode: "fails" }, { mode: "leaves no report" }, { mode: "leaves an unreadable report" }, { scanner: join(tmpdir(), "factory-no-scanner-here") }, { scanner: join(root, "README.md") }];
  for (const given of cases) {
    const ran = screen({ ...withMarker, ...given });
    assert.equal(ran.status, 0);
    assert.match(ran.printed, /^result=unknown$/m);
    assert.match(ran.printed, /could not give a result/);
    assert.deepEqual(Object.keys(ran.staged), ["agent.json"]);
    assert.deepEqual(JSON.parse(ran.staged["agent.json"]), { ...SHORT, early_screen: { result: "unknown", reason: "scanner_failed" } });
    assertNothingRaw(ran);
  }
});

test("a patch with a binary file, or a hand-over with a file missing, is unknown and is not handed over", () => {
  const binary = screen({ patch: binaryPatch });
  assert.match(binary.printed, /^result=unknown$/m);
  assert.match(binary.printed, /binary file/);
  assert.equal(binary.calls.length, 0);
  assert.deepEqual(binary.staged, { "agent.json": `${JSON.stringify({ ...SHORT, early_screen: { result: "unknown", reason: "not_inspectable" } }, null, 2)}\n` });
  assertNothingRaw(binary);

  const noResult = screen({ patch: patchWith(`value = ${MARKER}`), result: null });
  assert.match(noResult.printed, /^result=unknown$/m);
  assert.deepEqual(JSON.parse(noResult.staged["agent.json"]), { early_screen: { result: "unknown", reason: "not_inspectable" } });
  assert.deepEqual(Object.keys(noResult.staged), ["agent.json"]);
  assertNothingRaw(noResult);
});

test("the screen fills a new folder only: it stops if the folder to upload already holds something", () => {
  const ran = screen({ leftOver: true });
  assert.equal(ran.status, 1);
  assert.doesNotMatch(ran.printed, /^result=/m);
  assert.deepEqual(Object.keys(ran.staged), ["left-over.json"]);
  assert.equal(ran.calls.length, 0);
});

// --- the apply job and the gate, given what the screen uploaded ---

const node = (script, args, cwd) => spawnSync(process.execPath, [bin(script), ...args], { cwd, encoding: "utf8", env: { ...process.env, OPA: opa, GITHUB_OUTPUT: "" } });

// What the apply job does with a hand-over folder: checks it against the contract, then turns its own
// scanner's report into the scan result. `ownReport` is what its own scanner run left behind.
function applyJob(handOver, { ownReport = "[]", files = [] } = {}) {
  const steps = mkdtempSync(join(tmpdir(), "factory-apply-"));
  const checked = node("handover.mjs", ["--result", join(handOver, "agent.json"), "--base", baseCommit, "--places", join(root, "factory", "places.json"), "--agent-job", "success", "--completion", join(steps, "apply", "completion.json"), "--out", join(steps, "apply", "hand-over.json")]);
  const early = /^early_screen=(.*)$/m.exec(checked.stdout)[1];
  writeJson(join(steps, "apply", "changed-files.json"), { files });
  writeFileSync(join(steps, "report.json"), ownReport);
  const scanned = node("scan.mjs", [join(steps, "report.json"), join(steps, "apply", "scan.json"), early]);
  const read = (...parts) => (existsSync(join(steps, ...parts)) ? JSON.parse(readFileSync(join(steps, ...parts), "utf8")) : null);
  return { steps, read, early, accepted: /^accepted=true$/m.test(checked.stdout), scanStatus: scanned.status, keyFound: /^key_found=(.*)$/m.exec(scanned.stdout)?.[1] ?? "", printed: `${checked.stdout}${checked.stderr}${scanned.stdout}${scanned.stderr}` };
}

// Then the gate, with the real policy.
function gateAfter(applied, { checks = null, review = null, head = "" } = {}) {
  writeJson(join(applied.steps, "task", "settings.json"), { tiers: { low: ["src/**"] }, checks: { run: "make" } });
  if (checks) writeJson(join(applied.steps, "checks", "checks.json"), checks);
  if (review) writeJson(join(applied.steps, "review", "review.json"), review);
  const gated = node("gate.mjs", ["--try", "1", "--in", applied.steps, "--policy", join(root, "policy"), "--head", head, "--agent-job", "success", "--out", join(applied.steps, "gate")]);
  assert.equal(gated.status, 0, gated.stderr);
  return { decision: applied.read("gate", "decision.json"), facts: applied.read("gate", "facts.json") };
}

test("the apply job takes a key found early as a key found: nothing can be written", () => {
  const applied = applyJob(screen({ patch: patchWith(`value = ${MARKER}`) }).out);
  assert.equal(applied.accepted, true);
  assert.equal(applied.early, "key_found");
  assert.deepEqual(applied.read("apply", "hand-over.json").early_screen, { result: "key_found" });
  assert.equal(applied.scanStatus, 0);
  assert.equal(applied.keyFound, "true");
  assert.deepEqual(applied.read("apply", "scan.json"), { key_found: true, findings: 0, rules: [], early_screen: "key_found" });
});

test("the apply job takes no early result as no scan result: it stops and writes none", () => {
  for (const ran of [screen({ mode: "fails" }), screen({ patch: binaryPatch })]) {
    const applied = applyJob(ran.out);
    assert.equal(applied.early, "unknown");
    assert.equal(applied.scanStatus, 1);
    assert.equal(applied.keyFound, "");
    assert.equal(applied.read("apply", "scan.json"), null);
    assert.match(applied.printed, /scan result is unknown/);
  }
});

test("nothing found early: the apply job's own scan still runs, and still decides", () => {
  const out = screen().out;
  const clean = applyJob(out, { files: ["src/greeting.txt"] });
  assert.equal(clean.accepted, true);
  assert.equal(clean.early, "");
  assert.equal(clean.keyFound, "false");
  assert.deepEqual(clean.read("apply", "scan.json"), { key_found: false, findings: 0, rules: [] });
  assert.deepEqual(clean.read("apply", "hand-over.json"), { version: 1, place: "github-hosted", accepted: true, problems: [] });
  // The early screen saying nothing does not make the second scan milder.
  const found = applyJob(out, { files: ["src/greeting.txt"], ownReport: report("rule-a") });
  assert.equal(found.keyFound, "true");
  assert.deepEqual(found.read("apply", "scan.json"), { key_found: true, findings: 1, rules: ["rule-a"] });
});

test("a key found early: the gate refuses, through the scan fact it already reads", { skip: !hasOpa }, () => {
  const { decision, facts } = gateAfter(applyJob(screen({ result: resultWith({ summary: `${SUMMARY}:\n${MARKER}` }) }).out));
  assert.deepEqual([decision.result, decision.reason], ["refused", "key_in_change"]);
  assert.deepEqual(facts.scan, { key_found: true });
  assert.deepEqual(facts.changed_files, []);
});

test("no early result: the gate sends it to a person for a missing scan result, not for an empty change", { skip: !hasOpa }, () => {
  const { decision, facts } = gateAfter(applyJob(screen({ mode: "leaves an unreadable report" }).out));
  assert.deepEqual([decision.result, decision.reason], ["needs_person", "scan_result_missing"]);
  assert.equal(facts.scan, undefined);
});

test("nothing found early: the gate answers as it did before", { skip: !hasOpa }, () => {
  const head = "c".repeat(40);
  const all = { checks: { passed: true, log_tail: "" }, review: { verdict: "approve", commit: head, summary: "Fine.", problems: [] }, head };
  const out = screen().out;
  assert.equal(gateAfter(applyJob(out, { files: ["src/greeting.txt"] }), all).decision.result, "would_merge");
  assert.equal(gateAfter(applyJob(out, { files: [] })).decision.reason, "no_change");
  assert.equal(gateAfter(applyJob(out, { files: ["src/greeting.txt"], ownReport: report("rule-a") }), all).decision.reason, "key_in_change");
});

// --- what the workflow uploads ---

test("the added lines of a change are written outside the folder the apply job uploads", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-lines-"));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "--quiet"], { cwd: repo });
  writeFileSync(join(repo, "notes.txt"), `first line\n${MARKER}\n`);
  execFileSync("git", ["add", "--all"], { cwd: repo });
  const ran = node("change.mjs", ["--out", join(dir, "apply"), "--lines", join(dir, "added-lines.txt")], repo);
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(readdirSync(join(dir, "apply")), ["changed-files.json"]);
  assert.ok(readFileSync(join(dir, "added-lines.txt"), "utf8").includes(MARKER));
});

test("a line in the change cannot keep a file's added lines from the apply job's scan", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-lines-"));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "--quiet"], { cwd: repo });
  // The change tells git to treat its own file as binary. Git would then leave that file's lines out of a diff.
  writeFileSync(join(repo, ".gitattributes"), "notes.txt -diff\n");
  writeFileSync(join(repo, "notes.txt"), `first line\n${MARKER}\n`);
  execFileSync("git", ["add", "--all"], { cwd: repo });
  const ran = node("change.mjs", ["--out", join(dir, "apply"), "--lines", join(dir, "added-lines.txt")], repo);
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(readFileSync(join(dir, "added-lines.txt"), "utf8").includes(MARKER), "the hidden file's lines did not reach the scan");
});

// The workflow cannot be run here. These read it as text and hold on to what this change depends on.
const workflow = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
// The steps of one job, as text, without the comments above jobs and steps. A job starts at "  <name>:" and a step at "      - ".
const uncommented = workflow.replace(/^(?: {2}| {6})#.*\n/gm, "");
const stepsOf = (job) => (uncommented.split(/^ {2}(?=[a-z]+:\n)/m).find((part) => part.startsWith(`${job}:\n`)) ?? "").split(/^ {6}- /m).slice(1);
const named = (steps, name) => steps.findIndex((step) => step.startsWith(`name: ${name}\n`));

test("the agent job uploads only the folder the screen filled, and the model key stays in one step", () => {
  const steps = stepsOf("agent");
  const order = ["Run the agent", "Collect the proposed change", "Install the secret scanner", "Screen the proposal before it leaves this machine", "Hand the proposal to the apply job"].map((name) => named(steps, name));
  assert.ok(order.every((index) => index >= 0), "a step this test names is missing");
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // The key is named once in the whole file, in the step that runs the agent.
  assert.equal(workflow.split("secrets.ANTHROPIC_API_KEY").length - 1, 1);
  assert.ok(steps[order[0]].includes("secrets.ANTHROPIC_API_KEY"));
  // One upload in this job, of the folder the screen filled, not of the folder the raw files were collected into.
  // It has no condition of its own, so it never runs after a step that failed.
  const uploads = steps.filter((step) => step.includes("uses: actions/upload-artifact@"));
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0], steps[order[4]]);
  assert.match(uploads[0], /^ {10}path: \$\{\{ runner\.temp \}\}\/screened$/m);
  assert.match(uploads[0], /^ {10}retention-days: 1$/m);
  assert.doesNotMatch(uploads[0], /^ {8}if:/m);
  assert.match(steps[order[3]], /--in "\$RUNNER_TEMP\/change" --out "\$RUNNER_TEMP\/screened"/);
});

test("both jobs fetch the scanner at the one pinned version and checksum, and the apply job's scan is not skipped", () => {
  assert.equal(workflow.match(/^ {2}GITLEAKS_VERSION: /gm).length, 1);
  assert.equal(workflow.match(/^ {2}GITLEAKS_SHA256: /gm).length, 1);
  const commands = (steps) => steps[named(steps, "Install the secret scanner")].split("run: |\n")[1];
  assert.match(commands(stepsOf("apply")), /sha256sum --check --strict/);
  assert.equal(commands(stepsOf("agent")).trimEnd(), commands(stepsOf("apply")).trimEnd());
  const apply = stepsOf("apply");
  for (const name of ["Check the hand-over against the contract", "Install the secret scanner", "Scan the added lines for keys"]) {
    assert.doesNotMatch(apply[named(apply, name)], /^ {8}(if|continue-on-error):/m);
  }
  assert.match(apply[named(apply, "Scan the added lines for keys")], /gitleaks" stdin --no-banner --redact --ignore-gitleaks-allow --exit-code 0/);
  // The raw added lines and the scanner's report stay out of the folder the apply job uploads.
  assert.doesNotMatch(workflow, /RUNNER_TEMP\/apply\/(added-lines|gitleaks)/);
});

// The lines of the apply job's scan step, run here as the workflow would run them, with the stand-in scanner.
// The folder they start in stands for the target repo after the change was applied. The change brought a
// scanner settings file and an ignore file with it, and the line it adds excuses itself with a comment.
const gnuShell = spawnSync("bash", ["-c", 'env --ignore-environment true && rmdir "$(mktemp --directory)"']).status === 0;

test("the apply job's own scan cannot be switched off by the change it scans", { skip: !gnuShell }, () => {
  const apply = stepsOf("apply");
  const commands = apply[named(apply, "Scan the added lines for keys")].split("run: |\n")[1];
  const dir = mkdtempSync(join(tmpdir(), "factory-apply-scan-"));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, ".gitleaks.toml"), 'title = "no rules"\n');
  writeFileSync(join(repo, ".gitleaksignore"), ":stand-in-rule:1\n");
  // The workflow calls "$RUNNER_TEMP/gitleaks": the stand-in's own folder plays the part of RUNNER_TEMP.
  const scanner = standIn(dir, "works");
  const temp = dirname(scanner.path);
  mkdirSync(join(temp, "apply"));
  writeFileSync(join(temp, "added-lines.txt"), `value = ${MARKER} // gitleaks:allow\n`);
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", commands], {
    cwd: repo,
    encoding: "utf8",
    env: {
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      FACTORY: root,
      EARLY_SCREEN: "",
      GITHUB_OUTPUT: "",
      // Two things the scanner must not be handed: a stand-in for a key, and a settings file named by a variable.
      FACTORY_TEST_MODEL_KEY: "made-up",
      GITLEAKS_CONFIG: join(repo, ".gitleaks.toml"),
    },
  });
  assert.equal(ran.status, 0, ran.stderr);
  const calls = scanner.calls();
  assert.equal(calls.length, 1);
  const [call] = calls;
  // The same options as the early screen gives the scanner.
  assert.deepEqual(call.args.slice(0, -1), ["stdin", "--no-banner", "--redact", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path"]);
  // It did not start in the repo folder, the folder it started in was empty, and no variable reached it.
  assert.notEqual(call.folder, repo);
  assert.deepEqual(call.inFolder, []);
  assert.deepEqual(call.env, []);
  // The finding stands, and the raw added lines are gone afterwards.
  assert.deepEqual(JSON.parse(readFileSync(join(temp, "apply", "scan.json"), "utf8")), { key_found: true, findings: 1, rules: ["stand-in-rule"] });
  assert.match(ran.stdout, /^key_found=true$/m);
  assert.equal(existsSync(join(temp, "added-lines.txt")), false);
  assert.ok(!`${ran.stdout}${ran.stderr}`.includes(MARKER), "the marker must not be printed");
});
