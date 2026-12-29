// Tests for add-only paths: on a path the target repo lists in "tiers.add_only",
// only a plainly new file is low risk. Most of these build a small git repo in a
// temporary folder, stage a change, and run the same two entry points the pipeline
// runs: bin/change.mjs (the apply job) and bin/gate.mjs (the gate job, with OPA).
// Needs `git`, and the `opa` binary: set OPA to its path, or have it on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blobsHoldingNul, changesFromBase, newBlobIds } from "../lib/change.mjs";
import { gateFacts } from "../lib/facts.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { buildRecord } from "../lib/record.mjs";
import { parseSettings } from "../lib/settings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const changeBin = join(here, "..", "bin", "change.mjs");
const gateBin = join(here, "..", "bin", "gate.mjs");
const policy = join(here, "..", "..", "policy");
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;
const commit = "a".repeat(40);

// Code may be edited. Tests may only be added.
const addOnly = { tiers: { low: ["src/**"], add_only: ["src/test/**"] } };
const noList = { tiers: { low: ["src/**"] } };
const newFile = (path) => ({ path, status: "A", old_mode: "000000", new_mode: "100644", binary: false });

// --- the settings file ---

const settingsFile = (tiers) => JSON.stringify({ tiers, checks: { run: "make" } });

test("a settings file without the add-only list reads exactly as before", () => {
  const { settings, problems } = parseSettings(settingsFile({ low: ["src/**", "README.md"] }));
  assert.deepEqual(problems, []);
  assert.deepEqual(settings, { tiers: { low: ["src/**", "README.md"] }, checks: { run: "make", java: "", node: "" } });
});

test("a well-formed add-only list is read", () => {
  const { settings, problems } = parseSettings(settingsFile({ low: ["src/**", "README.md"], add_only: ["src/test/**"] }));
  assert.deepEqual(problems, []);
  assert.deepEqual(settings.tiers, { low: ["src/**", "README.md"], add_only: ["src/test/**"] });
});

test("a malformed add-only list makes the settings unusable", () => {
  const broken = ["src/test/**", [], [""], ["  "], [7], [null], [["src/test/**"]], ["../outside/**"], ["/etc/**"], ["src\\test\\**"], null, {}, true, 0];
  for (const addOnly of broken) {
    const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], add_only: addOnly }));
    assert.equal(settings, null, JSON.stringify(addOnly));
    assert.match(problems.join("; "), /tiers\.add_only|must be a plain path/, JSON.stringify(addOnly));
  }
});

// Such a pattern is harmless in the low-risk list, where it makes nothing low risk. Here it would guard nothing.
test("an add-only pattern that can match no file is refused", () => {
  for (const pattern of ["./src/test/**", "src/test/", "src/test/**/", " src/test/**", "src/test/** "]) {
    const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], add_only: [pattern] }));
    assert.equal(settings, null, pattern);
    assert.deepEqual(problems, [`pattern "${pattern}" in "tiers.add_only" can match no file`]);
    assert.deepEqual(parseSettings(settingsFile({ low: ["src/**", pattern] })).problems, [], pattern);
  }
});

test("the add-only list cannot stand in for the low-risk list", () => {
  const { settings, problems } = parseSettings(settingsFile({ add_only: ["src/test/**"] }));
  assert.equal(settings, null);
  assert.match(problems.join("; "), /"tiers\.low" must be a list/);
});

// A misspelt name would otherwise be dropped in silence, and the paths it lists would be left unguarded.
test("a key under tiers that the factory does not know is refused", () => {
  for (const key of ["add-only", "addOnly", "add_olny", "high"]) {
    const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], [key]: ["src/test/**"] }));
    assert.equal(settings, null, key);
    assert.deepEqual(problems, [`unknown key "tiers.${key}"`]);
  }
});

// --- reading git's output ---

const id = (letter) => letter.repeat(40);
const none = id("0");

test("git's outputs are read into one entry per path", () => {
  const raw = [
    `:000000 100644 ${none} ${id("a")} A`, "src/test/New Test.java",
    `:100644 100644 ${id("b")} ${id("c")} M`, "src/main/App.java",
    `:100644 000000 ${id("d")} ${none} D`, "src/test/OldTest.java",
    `:100644 100755 ${id("e")} ${id("e")} R100`, "src/main/Helper.java", "src/test/HelperTest.java",
    `:100644 100644 ${id("c")} ${id("c")} C75`, "src/main/App.java", "src/main/Copy.java",
    `:100644 120000 ${id("f")} ${id("1")} T`, "docs/link",
    `:000000 160000 ${none} ${id("2")} A`, "vendor/lib",
    `:000000 100644 ${none} ${id("3")} A`, "img/logo.png",
    `:000000 100644 ${none} ${id("4")} A`, "odd\tname.txt",
    `:000000 100644 ${none} ${id("5")} A`, "data/late-nul.dat",
    `:000000 100644 ${none} ${id("6")} A`, "notes/not-counted.txt",
    `:000000 100644 ${none} ${id("7")} A`, "notes/not-read.txt",
    "",
  ].join("\0");
  const numstat = [
    "8\t0\tsrc/test/New Test.java", "1\t1\tsrc/main/App.java", "0\t8\tsrc/test/OldTest.java", "0\t8\tsrc/main/Helper.java",
    "8\t0\tsrc/test/HelperTest.java", "8\t0\tsrc/main/Copy.java", "1\t1\tdocs/link", "1\t0\tvendor/lib", "-\t-\timg/logo.png",
    "1\t0\todd\tname.txt", "1\t0\tdata/late-nul.dat", "1\t0\tnotes/not-read.txt", "",
  ].join("\0");
  // Git calls data/late-nul.dat text. Its content says otherwise.
  const contents = new Map([[id("a"), false], [id("c"), false], [id("e"), false], [id("3"), true], [id("4"), false], [id("5"), true], [id("6"), false]]);
  assert.deepEqual(changesFromBase(raw, numstat, contents), [
    { path: "src/test/New Test.java", status: "A", old_mode: "000000", new_mode: "100644", binary: false },
    { path: "src/main/App.java", status: "M", old_mode: "100644", new_mode: "100644", binary: false },
    { path: "src/test/OldTest.java", status: "D", old_mode: "100644", new_mode: "000000", binary: false },
    { path: "src/main/Helper.java", status: "R", old_mode: "100644", new_mode: "000000", binary: false },
    { path: "src/test/HelperTest.java", status: "R", old_mode: "000000", new_mode: "100755", binary: false },
    { path: "src/main/Copy.java", status: "C", old_mode: "000000", new_mode: "100644", binary: false, copy_of: "src/main/App.java" },
    { path: "docs/link", status: "T", old_mode: "100644", new_mode: "120000", binary: false },
    { path: "vendor/lib", status: "A", old_mode: "000000", new_mode: "160000", binary: false },
    { path: "img/logo.png", status: "A", old_mode: "000000", new_mode: "100644", binary: true },
    { path: "odd\tname.txt", status: "A", old_mode: "000000", new_mode: "100644", binary: false },
    { path: "data/late-nul.dat", status: "A", old_mode: "000000", new_mode: "100644", binary: true },
    { path: "notes/not-counted.txt", status: "A", old_mode: "000000", new_mode: "100644" },
    { path: "notes/not-read.txt", status: "A", old_mode: "000000", new_mode: "100644" },
  ]);
  assert.deepEqual(newBlobIds(raw), [id("a"), id("c"), id("e"), id("3"), id("4"), id("5"), id("6"), id("7")]);
  assert.deepEqual(changesFromBase("", "", new Map()), []);
  assert.deepEqual(changesFromBase(null, null), []);
  assert.deepEqual(newBlobIds(""), []);
});

test("a file's content says whether it holds a NUL byte, wherever the byte is", () => {
  const object = (name, type, content) => Buffer.concat([Buffer.from(`${name} ${type} ${content.length}\n`), content, Buffer.from("\n")]);
  const late = Buffer.concat([Buffer.alloc(9000, "a"), Buffer.from([0])]);
  const printed = Buffer.concat([
    object(id("a"), "blob", Buffer.from("plain text\nwith two lines\n")),
    object(id("b"), "blob", late),
    Buffer.from(`${id("c")} missing\n`),
    object(id("d"), "blob", Buffer.alloc(0)),
    object(id("e"), "commit", Buffer.from("tree 0\n")),
    object(id("f"), "blob", Buffer.from([255, 254, 0, 65])),
  ]);
  assert.deepEqual([...blobsHoldingNul(printed)], [[id("a"), false], [id("b"), true], [id("d"), false], [id("f"), true]]);
  assert.deepEqual([...blobsHoldingNul(Buffer.alloc(0))], []);
  // Output that stops short says nothing about the blob it stops in.
  assert.deepEqual([...blobsHoldingNul(printed.subarray(0, 60))], []);
});

// --- the facts ---

test("the whole change and the add-only list reach the gate, and neither is made up", () => {
  const settings = { tiers: { low: ["src/**"], add_only: ["src/test/**"] }, checks: { run: "make" } };
  const known = gateFacts({ tryNumber: 2, changedFiles: ["src/test/NewTest.java"], changesFromBase: [newFile("src/test/NewTest.java")], settings });
  assert.deepEqual(known, {
    tries: 2,
    agent: {},
    changed_files: ["src/test/NewTest.java"],
    changes_from_base: [newFile("src/test/NewTest.java")],
    settings: { tiers: { low: ["src/**"], add_only: ["src/test/**"] } },
  });
  const bare = gateFacts({ tryNumber: 1, changedFiles: ["src/a"], settings: noList });
  assert.deepEqual(bare, { tries: 1, agent: {}, changed_files: ["src/a"], settings: noList });
  assert.equal("changes_from_base" in gateFacts({ tryNumber: 1, changesFromBase: "A src/a" }), false);
  assert.equal("changes_from_base" in gateFacts({ tryNumber: 1, changesFromBase: null }), false);
});

// --- the record ---

test("the record keeps the facts the gate read, with what happened to each file", () => {
  const decision = { result: "would_merge", reason: "low_risk_all_clear", tier: "low", policy_version: "0.4.0" };
  const facts = { tries: 1, changed_files: ["src/test/NewTest.java"], changes_from_base: [newFile("src/test/NewTest.java")], settings: addOnly };
  const earlier = { tries: 1, changed_files: ["src/a"], settings: noList };
  const record = buildRecord({
    run: { id: 1, attempt: 1, url: "https://example.test/run/1" },
    repo: "o/r",
    startedBy: "owner",
    factoryCommit: "f00",
    task: { number: 7, title: "Add a test", url: "https://example.test/7" },
    tries: [
      { try: 1, gate: { facts, decision } },
      { try: 2, gate: { facts: earlier, decision } },
    ],
  });
  assert.equal(record.record_version, 13);
  assert.deepEqual(record.tries[0].gate.facts, facts);
  // Facts in the form older records hold are kept as they are, with nothing added.
  assert.deepEqual(record.tries[1].gate.facts, earlier);
});

// Git runs without the user's or the machine's settings, so it behaves the same everywhere.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
  GITHUB_OUTPUT: "",
};

function git(dir, ...args) {
  return execFileSync("git", args, { cwd: dir, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function write(dir, path, text) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

const body = (name) => Array.from({ length: 8 }, (_, line) => `${name} line ${line + 1}\n`).join("");

// A repo with one commit: two code files, two tests that are already there, and a build file.
// Everything sits in one temporary folder, removed when the test ends.
function startRepo(t) {
  const root = mkdtempSync(join(tmpdir(), "factory-add-only-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "repo");
  mkdirSync(dir);
  git(dir, "init", "--quiet", "--initial-branch=main");
  write(dir, "src/main/App.java", body("app"));
  write(dir, "src/main/Helper.java", body("helper"));
  write(dir, "src/test/GuardTest.java", body("guard"));
  write(dir, "src/test/OldTest.java", body("old"));
  write(dir, "pom.xml", "<project/>\n");
  git(dir, "add", "--all");
  git(dir, "commit", "--quiet", "--message", "base");
  return { root, dir, base: git(dir, "rev-parse", "HEAD") };
}

// Lists the staged change as the apply job does, then asks the policy as the gate job does.
// Everything else about the run is clear: the agent run finished, no key, checks passed, the reviewer approved this commit.
function judge({ root, dir, base, settings = addOnly, tryNumber = 1, name = "steps" }) {
  const steps = join(root, name);
  const listing = [changeBin, "--out", join(steps, "apply")];
  if (base) listing.push("--base", base);
  execFileSync(process.execPath, listing, { cwd: dir, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] });
  writeJson(join(steps, "task", "settings.json"), { ...settings, checks: { run: "make" } });
  writeJson(join(steps, "apply", "scan.json"), { key_found: false });
  writeJson(join(steps, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  writeJson(join(steps, "checks", "checks.json"), { passed: true, log_tail: "" });
  writeJson(join(steps, "review", "review.json"), { verdict: "approve", commit, summary: "Fine.", problems: [] });
  execFileSync(process.execPath, [gateBin, "--try", String(tryNumber), "--in", steps, "--policy", policy, "--head", commit, "--agent-job", "success", "--out", join(steps, "gate")], {
    env: { ...gitEnv, OPA: opa },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const listed = readJson(join(steps, "apply", "changed-files.json"));
  const entry = (path) => (listed.from_base ?? []).find((found) => found.path === path);
  return { listed, entry, facts: readJson(join(steps, "gate", "facts.json")), decision: readJson(join(steps, "gate", "decision.json")) };
}

function assertPerson(decision) {
  assert.equal(decision.result, "needs_person");
  assert.equal(decision.reason, "higher_risk_tier");
  assert.equal(decision.tier, "high");
}

function assertWouldMerge(decision) {
  assert.equal(decision.result, "would_merge");
  assert.equal(decision.tier, "low");
}

// --- one try, one kind of change ---

test("a new test file on an add-only path: would merge", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/NewTest.java", body("new"));
  git(repo.dir, "add", "--all");
  const { listed, entry, facts, decision } = judge(repo);
  assert.deepEqual(listed.files, ["src/test/NewTest.java"]);
  assert.deepEqual(entry("src/test/NewTest.java"), newFile("src/test/NewTest.java"));
  assert.deepEqual(facts.changes_from_base, [newFile("src/test/NewTest.java")]);
  assert.deepEqual(facts.settings, addOnly);
  assertWouldMerge(decision);
});

test("a change to a test that is already there: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/GuardTest.java", body("guard, made weaker"));
  git(repo.dir, "add", "--all");
  const { entry, decision } = judge(repo);
  assert.deepEqual(entry("src/test/GuardTest.java"), { path: "src/test/GuardTest.java", status: "M", old_mode: "100644", new_mode: "100644", binary: false });
  assertPerson(decision);
});

test("a deleted test: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  git(repo.dir, "rm", "--quiet", "src/test/OldTest.java");
  const { entry, decision } = judge(repo);
  assert.deepEqual(entry("src/test/OldTest.java"), { path: "src/test/OldTest.java", status: "D", old_mode: "100644", new_mode: "000000", binary: false });
  assertPerson(decision);
});

test("a test moved out of the add-only path: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  git(repo.dir, "mv", "src/test/OldTest.java", "src/main/Old.java");
  const { listed, entry, decision } = judge(repo);
  assert.deepEqual(listed.files, ["src/main/Old.java", "src/test/OldTest.java"]);
  assert.equal(entry("src/test/OldTest.java").status, "R");
  assert.equal(entry("src/main/Old.java").status, "R");
  assertPerson(decision);
});

// Without a list of renames this would look like a deleted code file and a new test.
test("a file moved into the add-only path: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  git(repo.dir, "mv", "src/main/Helper.java", "src/test/HelperTest.java");
  const { listed, entry, decision } = judge(repo);
  assert.deepEqual(listed.files, ["src/main/Helper.java", "src/test/HelperTest.java"]);
  assert.deepEqual(entry("src/test/HelperTest.java"), { path: "src/test/HelperTest.java", status: "R", old_mode: "000000", new_mode: "100644", binary: false });
  assert.deepEqual(entry("src/main/Helper.java"), { path: "src/main/Helper.java", status: "R", old_mode: "100644", new_mode: "000000", binary: false });
  assertPerson(decision);
});

test("a link, a submodule or a test turned into a link: a person", { skip: !hasOpa }, (t) => {
  const link = startRepo(t);
  const target = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: link.dir, env: gitEnv, encoding: "utf8", input: "../main/App.java" }).trim();
  git(link.dir, "update-index", "--add", "--cacheinfo", `120000,${target},src/test/LinkTest.java`);
  const linked = judge(link);
  assert.deepEqual(linked.entry("src/test/LinkTest.java"), { ...newFile("src/test/LinkTest.java"), new_mode: "120000" });
  assertPerson(linked.decision);

  const sub = startRepo(t);
  git(sub.dir, "update-index", "--add", "--cacheinfo", `160000,${sub.base},src/test/vendored`);
  const nested = judge(sub);
  assert.equal(nested.entry("src/test/vendored").new_mode, "160000");
  assertPerson(nested.decision);

  // An old test turned into a link: git calls that a change of type.
  const swapped = startRepo(t);
  const other = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: swapped.dir, env: gitEnv, encoding: "utf8", input: "OldTest.java" }).trim();
  git(swapped.dir, "update-index", "--cacheinfo", `120000,${other},src/test/GuardTest.java`);
  const typed = judge(swapped);
  assert.deepEqual(typed.entry("src/test/GuardTest.java"), { path: "src/test/GuardTest.java", status: "T", old_mode: "100644", new_mode: "120000", binary: false });
  assertPerson(typed.decision);
});

test("a test made runnable, or a new file that can be run: a person", { skip: !hasOpa }, (t) => {
  const changed = startRepo(t);
  git(changed.dir, "update-index", "--chmod=+x", "src/test/GuardTest.java");
  const first = judge(changed);
  assert.deepEqual(first.entry("src/test/GuardTest.java"), { path: "src/test/GuardTest.java", status: "M", old_mode: "100644", new_mode: "100755", binary: false });
  assertPerson(first.decision);

  const added = startRepo(t);
  write(added.dir, "src/test/run-tests.sh", "#!/bin/sh\nexit 0\n");
  git(added.dir, "add", "--all");
  git(added.dir, "update-index", "--chmod=+x", "src/test/run-tests.sh");
  const second = judge(added);
  assert.deepEqual(second.entry("src/test/run-tests.sh"), { ...newFile("src/test/run-tests.sh"), new_mode: "100755" });
  assertPerson(second.decision);
});

test("a new binary file on an add-only path: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  mkdirSync(join(repo.dir, "src/test/data"), { recursive: true });
  writeFileSync(join(repo.dir, "src/test/data/sample.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
  git(repo.dir, "add", "--all");
  const { entry, decision } = judge(repo);
  assert.deepEqual(entry("src/test/data/sample.bin"), { ...newFile("src/test/data/sample.bin"), binary: true });
  assertPerson(decision);
});

// Git reads only the start of a file to decide, and a .gitattributes file in the change can tell it what to say.
test("a binary file that git would call text: still a person", { skip: !hasOpa }, (t) => {
  const late = startRepo(t);
  mkdirSync(join(late.dir, "src/test/data"), { recursive: true });
  writeFileSync(join(late.dir, "src/test/data/late.dat"), Buffer.concat([Buffer.alloc(9000, "a"), Buffer.from([0, 1, 2, 255, 0])]));
  git(late.dir, "add", "--all");
  const first = judge(late);
  assert.deepEqual(first.entry("src/test/data/late.dat"), { ...newFile("src/test/data/late.dat"), binary: true });
  assertPerson(first.decision);

  const told = startRepo(t);
  writeFileSync(join(told.dir, "src/test/sample.bin"), Buffer.from([0, 1, 2, 255, 0, 69, 76, 70]));
  write(told.dir, "src/test/.gitattributes", "*.bin diff\n");
  git(told.dir, "add", "--all");
  const second = judge(told);
  assert.deepEqual(second.entry("src/test/sample.bin"), { ...newFile("src/test/sample.bin"), binary: true });
  assertPerson(second.decision);
});

// A .gitmodules file can tell git to leave a submodule out of a diff. The whole-change list must still hold it.
test("a submodule that git is told to pass over: still listed, and a person", { skip: !hasOpa }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "factory-add-only-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "repo");
  mkdirSync(dir);
  git(dir, "init", "--quiet", "--initial-branch=main");
  write(dir, "src/test/GuardTest.java", body("guard"));
  write(dir, ".gitmodules", '[submodule "vendored"]\n\tpath = src/test/vendored\n\turl = https://example.test/vendored.git\n\tignore = all\n');
  git(dir, "add", "--all");
  git(dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},src/test/vendored`);
  git(dir, "commit", "--quiet", "--message", "base");
  const repo = { root, dir, base: git(dir, "rev-parse", "HEAD") };

  git(dir, "update-index", "--cacheinfo", `160000,${"2".repeat(40)},src/test/vendored`);
  write(dir, "src/test/NewTest.java", body("new"));
  git(dir, "add", "src/test/NewTest.java");
  const { entry, decision } = judge(repo);
  assert.deepEqual(entry("src/test/NewTest.java"), newFile("src/test/NewTest.java"));
  assert.deepEqual(entry("src/test/vendored"), { path: "src/test/vendored", status: "M", old_mode: "160000", new_mode: "160000", binary: false });
  assertPerson(decision);

  // The same when the change brings the submodule and the instruction to pass over it together.
  const fresh = startRepo(t);
  write(fresh.dir, ".gitmodules", '[submodule "vendored"]\n\tpath = src/test/vendored\n\turl = https://example.test/vendored.git\n\tignore = all\n');
  git(fresh.dir, "add", "--all");
  git(fresh.dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},src/test/vendored`);
  const second = judge({ ...fresh, settings: { tiers: { low: ["**"], add_only: ["src/test/**"] } } });
  assert.deepEqual(second.entry("src/test/vendored"), { path: "src/test/vendored", status: "A", old_mode: "000000", new_mode: "160000", binary: false });
  assertPerson(second.decision);
});

test("a file named like the starting commit does not stop the comparison", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, repo.base, "a file with a commit's name\n");
  write(repo.dir, "src/test/NewTest.java", body("new"));
  git(repo.dir, "add", "--all");
  const { facts, decision } = judge({ ...repo, settings: { tiers: { low: ["**"], add_only: ["src/test/**"] } } });
  assert.deepEqual(facts.changes_from_base.map((entry) => `${entry.status} ${entry.path}`), [`A ${repo.base}`, "A src/test/NewTest.java"]);
  assertWouldMerge(decision);
});

// --- mixed paths ---

test("a new test with a change to code: would merge", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/NewTest.java", body("new"));
  write(repo.dir, "src/main/App.java", body("app, fixed"));
  git(repo.dir, "add", "--all");
  const { entry, decision } = judge(repo);
  assert.equal(entry("src/main/App.java").status, "M");
  assertWouldMerge(decision);
});

test("a new test with a change to an old test, or to a file outside the low-risk paths: a person", { skip: !hasOpa }, (t) => {
  const weakened = startRepo(t);
  write(weakened.dir, "src/test/NewTest.java", body("new"));
  write(weakened.dir, "src/test/GuardTest.java", body("guard, made weaker"));
  git(weakened.dir, "add", "--all");
  assertPerson(judge(weakened).decision);

  const outside = startRepo(t);
  write(outside.dir, "src/test/NewTest.java", body("new"));
  write(outside.dir, "pom.xml", "<project><!-- changed --></project>\n");
  git(outside.dir, "add", "--all");
  assertPerson(judge(outside).decision);
});

// --- two tries ---

// The second try starts from the first try's commit, in a copy that holds that commit only,
// as the apply job's checkout does.
function secondTry(t, first) {
  git(first.dir, "commit", "--quiet", "--message", "try 1");
  git(first.dir, "branch", "factory-try");
  // GitHub hands over a commit asked for by its id. The local stand-in is told to do the same.
  git(first.dir, "config", "uploadpack.allowAnySHA1InWant", "true");
  const dir = join(first.root, `second-${Math.random().toString(16).slice(2)}`);
  git(first.root, "clone", "--quiet", "--depth", "1", "--branch", "factory-try", pathToFileURL(first.dir).href, dir);
  return { root: first.root, dir, base: first.base };
}

const holds = (dir, id) => spawnSync("git", ["cat-file", "-e", `${id}^{commit}`], { cwd: dir, env: gitEnv }).status === 0;

test("a second try that repairs a test the first try added: still a new file, would merge", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/NewTest.java", body("new"));
  git(first.dir, "add", "--all");
  assertWouldMerge(judge({ ...first, name: "try-1" }).decision);

  const second = secondTry(t, first);
  assert.equal(holds(second.dir, first.base), false);
  write(second.dir, "src/test/NewTest.java", body("new, repaired"));
  git(second.dir, "add", "--all");
  const { listed, facts, decision } = judge({ ...second, tryNumber: 2, name: "try-2" });
  assert.equal(holds(second.dir, first.base), true);
  // This try's own list is measured against the first try. The entries are measured against the start of the run.
  assert.deepEqual(listed.files, ["src/test/NewTest.java"]);
  assert.deepEqual(facts.changed_files, ["src/test/NewTest.java"]);
  assert.deepEqual(facts.changes_from_base, [newFile("src/test/NewTest.java")]);
  assert.equal(facts.tries, 2);
  assertWouldMerge(decision);
});

test("a second try that changes code only: the first try's new test still counts as new", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/NewTest.java", body("new"));
  git(first.dir, "add", "--all");
  const second = secondTry(t, first);
  write(second.dir, "src/main/App.java", body("app, fixed"));
  git(second.dir, "add", "--all");
  const { facts, decision } = judge({ ...second, tryNumber: 2 });
  assert.deepEqual(facts.changed_files, ["src/main/App.java"]);
  assert.deepEqual(facts.changes_from_base.map((entry) => `${entry.status} ${entry.path}`), ["M src/main/App.java", "A src/test/NewTest.java"]);
  assertWouldMerge(decision);
});

test("a second try that changes an old test: a person", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/NewTest.java", body("new"));
  git(first.dir, "add", "--all");
  const second = secondTry(t, first);
  write(second.dir, "src/test/GuardTest.java", body("guard, made weaker"));
  git(second.dir, "add", "--all");
  const { facts, decision } = judge({ ...second, tryNumber: 2 });
  assert.deepEqual(facts.changed_files, ["src/test/GuardTest.java"]);
  assert.deepEqual(facts.changes_from_base.map((entry) => `${entry.status} ${entry.path}`), ["M src/test/GuardTest.java", "A src/test/NewTest.java"]);
  assertPerson(decision);
});

test("a second try that proposes nothing is still 'no change', whatever the first try did", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/NewTest.java", body("new"));
  git(first.dir, "add", "--all");
  const second = secondTry(t, first);
  const { listed, facts, decision } = judge({ ...second, tryNumber: 2 });
  assert.deepEqual(listed.files, []);
  assert.deepEqual(facts.changes_from_base, [newFile("src/test/NewTest.java")]);
  assert.equal(decision.result, "needs_person");
  assert.equal(decision.reason, "no_change");
});

// --- no proof is never read as good news ---

test("no starting commit given: nothing on an add-only path is low risk", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/NewTest.java", body("new"));
  git(repo.dir, "add", "--all");
  const { listed, facts, decision } = judge({ ...repo, base: "" });
  assert.deepEqual(listed.files, ["src/test/NewTest.java"]);
  assert.equal(listed.from_base, undefined);
  assert.equal(facts.changes_from_base, undefined);
  assertPerson(decision);
});

test("a starting commit that cannot be found: the files are still listed, and nothing on an add-only path is low risk", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/NewTest.java", body("new"));
  git(repo.dir, "add", "--all");
  for (const base of ["b".repeat(40), "main", "--output=x"]) {
    const { listed, facts, decision } = judge({ ...repo, base });
    assert.deepEqual(listed.files, ["src/test/NewTest.java"]);
    assert.deepEqual(listed.lines, { added: 8, removed: 0 });
    assert.equal(facts.changes_from_base, undefined);
    assertPerson(decision);
  }
});

// The settings step refuses a list like this. If one reached the gate anyway, it must not read as "no list".
test("an add-only list the gate cannot read: nothing is low risk", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/main/App.java", body("app, fixed"));
  git(repo.dir, "add", "--all");
  assertWouldMerge(judge({ ...repo, name: "usable" }).decision);
  const { facts, decision } = judge({ ...repo, settings: { tiers: { low: ["src/**"], add_only: "src/test/**" } }, name: "unusable" });
  assert.equal(facts.settings.tiers.add_only, "src/test/**");
  assertPerson(decision);
});

// --- a repo that does not use the list ---

test("without the list, a change to an old test is low risk, as before", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/GuardTest.java", body("guard, changed"));
  git(repo.dir, "rm", "--quiet", "src/test/OldTest.java");
  git(repo.dir, "add", "--all");
  const withProof = judge({ ...repo, settings: noList, name: "with" });
  assert.deepEqual(withProof.facts.settings, noList);
  assertWouldMerge(withProof.decision);
  const withoutProof = judge({ ...repo, settings: noList, base: "", name: "without" });
  assert.equal(withoutProof.facts.changes_from_base, undefined);
  assertWouldMerge(withoutProof.decision);
});
