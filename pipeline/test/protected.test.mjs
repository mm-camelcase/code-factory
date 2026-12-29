// Tests for a target repo's own protected paths: a name the repo lists in "tiers.protected"
// always goes to a person, whatever its low-risk list and its add-only list say.
// Most of these build a small git repo in a temporary folder, stage a change, and run the same
// two entry points the pipeline runs: bin/change.mjs (the apply job) and bin/gate.mjs (the gate
// job, with OPA). The changes are made up. No rehearsal and no real run has gone through the list.
// Needs `git`, and the `opa` binary: set OPA to its path, or have it on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { changesFromBase, copySources } from "../lib/change.mjs";
import { readDecision } from "../lib/decision.mjs";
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

// Code and scripts may be edited. Tests may only be added. Five places are for a person only:
// the architecture tests, a list of exceptions to them, the settings that say which tests are
// found, the script that starts the tests, and the build file.
const guarded = {
  tiers: {
    low: ["src/**", "scripts/**", "README.md"],
    add_only: ["src/test/**"],
    protected: [
      "src/test/architecture/**",
      "src/test/resources/archunit_ignore_patterns.txt",
      "src/test/resources/junit-platform.properties",
      "scripts/run-tests.sh",
      "pom.xml",
    ],
  },
};
const noList = { tiers: { low: guarded.tiers.low, add_only: guarded.tiers.add_only } };
const newFile = (path) => ({ path, status: "A", old_mode: "000000", new_mode: "100644", binary: false });

// --- the settings file ---

const settingsFile = (tiers) => JSON.stringify({ tiers, checks: { run: "make" } });

test("a settings file without the protected list reads exactly as before", () => {
  const plain = parseSettings(settingsFile({ low: ["src/**", "README.md"] }));
  assert.deepEqual(plain.problems, []);
  assert.deepEqual(plain.settings, { tiers: { low: ["src/**", "README.md"] }, checks: { run: "make", java: "", node: "" } });
  const withAddOnly = parseSettings(settingsFile({ low: ["src/**"], add_only: ["src/test/**"] }));
  assert.deepEqual(withAddOnly.problems, []);
  assert.deepEqual(withAddOnly.settings.tiers, { low: ["src/**"], add_only: ["src/test/**"] });
  assert.equal("protected" in withAddOnly.settings.tiers, false);
});

test("a well-formed protected list is read, with or without an add-only list", () => {
  const both = parseSettings(settingsFile(guarded.tiers));
  assert.deepEqual(both.problems, []);
  assert.deepEqual(both.settings.tiers, guarded.tiers);
  const alone = parseSettings(settingsFile({ low: ["src/**"], protected: ["pom.xml", "**/pom.xml"] }));
  assert.deepEqual(alone.problems, []);
  assert.deepEqual(alone.settings.tiers, { low: ["src/**"], protected: ["pom.xml", "**/pom.xml"] });
});

// A pattern that is not on a low-risk path is still a fair entry: it stays guarded if the low-risk list grows.
test("a protected pattern does not have to sit on a low-risk path", () => {
  const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], protected: ["deploy/**"] }));
  assert.deepEqual(problems, []);
  assert.deepEqual(settings.tiers.protected, ["deploy/**"]);
});

test("a malformed protected list makes the settings unusable", () => {
  const broken = ["pom.xml", [], [""], ["  "], [7], [null], [["pom.xml"]], ["../outside/**"], ["/etc/**"], ["src\\test\\**"], ["pom.xml", 7], null, {}, true, 0];
  for (const list of broken) {
    const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], protected: list }));
    assert.equal(settings, null, JSON.stringify(list));
    assert.match(problems.join("; "), /tiers\.protected|must be a plain path/, JSON.stringify(list));
  }
});

// Such a pattern would guard nothing, and the owner would not be told.
test("a protected pattern that can match no file is refused", () => {
  for (const pattern of ["./pom.xml", "src/test/architecture/", "src/test/architecture/**/", " pom.xml", "pom.xml "]) {
    const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], protected: [pattern] }));
    assert.equal(settings, null, pattern);
    assert.deepEqual(problems, [`pattern "${pattern}" in "tiers.protected" can match no file`]);
  }
});

test("the protected list cannot stand in for the low-risk list", () => {
  const { settings, problems } = parseSettings(settingsFile({ protected: ["pom.xml"] }));
  assert.equal(settings, null);
  assert.match(problems.join("; "), /"tiers\.low" must be a list/);
});

test("a misspelt name for the protected list is refused, not dropped", () => {
  for (const key of ["protect", "Protected", "protected_paths", "protected-paths"]) {
    const { settings, problems } = parseSettings(settingsFile({ low: ["src/**"], [key]: ["pom.xml"] }));
    assert.equal(settings, null, key);
    assert.deepEqual(problems, [`unknown key "tiers.${key}"`]);
  }
});

// Copied on 27 December 2026 from the default branch of the two public repos that use the factory:
// mm-camelcase/weather-bridge-mcp and mm-camelcase/task-api-demo. Neither holds the new list.
const PUBLIC_SETTINGS = {
  "weather-bridge-mcp": `{
  "tiers": {
    "low": ["src/test/**", "README.md", "CHANGELOG.md", "CONTRIBUTING.md"]
  },
  "checks": {
    "java": "21",
    "run": "OPENWEATHERMAP_API_KEY=test-key make check"
  }
}
`,
  "task-api-demo": `{
  "tiers": {
    "low": [
      "src/test/java/com/camelcase/taskapi/controller/**",
      "src/test/java/com/camelcase/taskapi/service/**",
      "src/test/java/com/camelcase/taskapi/repository/**",
      "README.md"
    ]
  },
  "checks": {
    "java": "17",
    "run": "make check"
  }
}
`,
};

test("the settings files of the two public repos are still accepted, and read as before", () => {
  const weather = parseSettings(PUBLIC_SETTINGS["weather-bridge-mcp"]);
  assert.deepEqual(weather.problems, []);
  assert.deepEqual(weather.settings, {
    tiers: { low: ["src/test/**", "README.md", "CHANGELOG.md", "CONTRIBUTING.md"] },
    checks: { run: "OPENWEATHERMAP_API_KEY=test-key make check", java: "21", node: "" },
  });
  const tasks = parseSettings(PUBLIC_SETTINGS["task-api-demo"]);
  assert.deepEqual(tasks.problems, []);
  assert.deepEqual(tasks.settings, {
    tiers: {
      low: ["src/test/java/com/camelcase/taskapi/controller/**", "src/test/java/com/camelcase/taskapi/service/**", "src/test/java/com/camelcase/taskapi/repository/**", "README.md"],
    },
    checks: { run: "make check", java: "17", node: "" },
  });
});

// --- reading git's output ---

const id = (letter) => letter.repeat(40);
const none = id("0");
const emptyId = id("e");

test("a copy names the file it was copied from, and nothing else does", () => {
  // The listing the entries come from: git was not asked to look for copies, so the copy is an added file.
  const raw = [
    `:000000 100644 ${none} ${id("a")} A`, "scripts/quick-tests.sh",
    `:000000 100644 ${none} ${id("b")} A`, "src/test/NewTest.java",
    `:100644 100644 ${id("c")} ${id("d")} M`, "src/main/App.java",
    `:100644 100644 ${id("f")} ${id("f")} R100`, "src/main/Helper.java", "src/main/Tools.java",
    `:000000 100644 ${none} ${emptyId} A`, "src/test/empty.txt",
    "",
  ].join("\0");
  // The same change, listed with the search for copies on.
  const withCopies = [
    `:100644 100644 ${id("9")} ${id("a")} C087`, "scripts/run-tests.sh", "scripts/quick-tests.sh",
    `:000000 100644 ${none} ${id("b")} A`, "src/test/NewTest.java",
    `:100644 100644 ${id("c")} ${id("d")} M`, "src/main/App.java",
    `:100644 100644 ${id("f")} ${id("f")} R100`, "src/main/Helper.java", "src/main/Tools.java",
    `:100644 100644 ${emptyId} ${emptyId} C100`, "src/test/architecture/empty.txt", "src/test/empty.txt",
    "",
  ].join("\0");
  const copies = copySources(withCopies, emptyId);
  // An empty file is like every other empty file. That is not a copy of anything.
  assert.deepEqual([...copies], [["scripts/quick-tests.sh", "scripts/run-tests.sh"]]);
  const numstat = ["9\t0\tscripts/quick-tests.sh", "8\t0\tsrc/test/NewTest.java", "1\t1\tsrc/main/App.java", "0\t8\tsrc/main/Helper.java", "8\t0\tsrc/main/Tools.java", "0\t0\tsrc/test/empty.txt", ""].join("\0");
  const contents = new Map([[id("a"), false], [id("b"), false], [id("d"), false], [id("f"), false], [emptyId, false]]);
  assert.deepEqual(changesFromBase(raw, numstat, contents, copies), [
    { ...newFile("scripts/quick-tests.sh"), copy_of: "scripts/run-tests.sh" },
    newFile("src/test/NewTest.java"),
    { path: "src/main/App.java", status: "M", old_mode: "100644", new_mode: "100644", binary: false },
    { path: "src/main/Helper.java", status: "R", old_mode: "100644", new_mode: "000000", binary: false },
    { path: "src/main/Tools.java", status: "R", old_mode: "000000", new_mode: "100644", binary: false },
    newFile("src/test/empty.txt"),
  ]);
  // Without the second listing nothing is said about copies, and nothing is made up.
  assert.equal(changesFromBase(raw, numstat, contents).some((entry) => "copy_of" in entry), false);
  assert.deepEqual([...copySources("", emptyId)], []);
  assert.deepEqual([...copySources(null)], []);
});

// --- the facts ---

test("the protected list reaches the gate as it was read, and is not made up", () => {
  const settings = { ...guarded, checks: { run: "make" } };
  const copy = { ...newFile("scripts/quick-tests.sh"), copy_of: "scripts/run-tests.sh" };
  const known = gateFacts({ tryNumber: 1, changedFiles: ["scripts/quick-tests.sh"], changesFromBase: [copy], settings });
  assert.deepEqual(known, { tries: 1, agent: {}, changed_files: ["scripts/quick-tests.sh"], changes_from_base: [copy], settings: guarded });
  assert.deepEqual(gateFacts({ tryNumber: 1, changedFiles: ["src/a"], settings: noList }).settings, noList);
  // A list of an odd form is passed on too. The policy reads it as a reason to call nothing low risk.
  const odd = gateFacts({ tryNumber: 1, settings: { tiers: { low: ["src/**"], protected: "pom.xml" } } });
  assert.equal(odd.settings.tiers.protected, "pom.xml");
  assert.equal(gateFacts({ tryNumber: 1, settings: { tiers: { low: ["src/**"], protected: null } } }).settings.tiers.protected, null);
});

// --- the answer and the record ---

const opaPrinted = (value) => ({ result: [{ expressions: [{ value }] }] });
const answer = { result: "needs_person", reason: "higher_risk_tier", tier: "high", policy_version: "0.6.0" };

test("the answer keeps the kinds of protection, and only short plain words", () => {
  assert.deepEqual(readDecision(opaPrinted({ ...answer, protections: ["policy", "repo_list"] })).protections, ["policy", "repo_list"]);
  assert.deepEqual(readDecision(opaPrinted(answer)).protections, []);
  assert.deepEqual(readDecision(opaPrinted({ ...answer, protections: "repo_list" })).protections, []);
  const odd = ["repo_list", "scripts/run-tests.sh", "two words", "", 7, null, "UPPER", "x".repeat(41), "#!/bin/sh\nexit 0"];
  assert.deepEqual(readDecision(opaPrinted({ ...answer, protections: odd })).protections, ["repo_list"]);
});

test("the record keeps the kinds of protection with every answer, and is version 13", () => {
  const decision = { ...answer, protections: ["repo_list"] };
  const facts = { tries: 1, changed_files: ["pom.xml"], changes_from_base: [{ ...newFile("pom.xml"), status: "M", old_mode: "100644" }], settings: guarded };
  const record = buildRecord({
    run: { id: 1, attempt: 1, url: "https://example.test/run/1" },
    repo: "o/r",
    startedBy: "owner",
    factoryCommit: "f00",
    task: { number: 7, title: "Change the build", url: "https://example.test/7" },
    tries: [{ try: 1, gate: { facts, decision } }],
  });
  assert.equal(record.record_version, 13);
  assert.deepEqual(record.tries[0].gate.decision.protections, ["repo_list"]);
  assert.deepEqual(record.outcome.protections, ["repo_list"]);
  assert.deepEqual(record.tries[0].gate.facts.settings, guarded);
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

// A repo with one commit. Its settings file holds the protected list, as the default branch would.
// Everything sits in one temporary folder, removed when the test ends.
function startRepo(t, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "factory-protected-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "repo");
  mkdirSync(dir);
  git(dir, "init", "--quiet", "--initial-branch=main");
  write(dir, ".code-factory.json", `${JSON.stringify({ ...guarded, checks: { run: "make" } }, null, 2)}\n`);
  write(dir, "src/main/App.java", body("app"));
  write(dir, "src/main/Helper.java", body("helper"));
  write(dir, "src/test/GuardTest.java", body("guard"));
  write(dir, "src/test/architecture/LayerRulesTest.java", body("layer rule"));
  write(dir, "scripts/run-tests.sh", body("run every test"));
  write(dir, "scripts/build.sh", body("build"));
  write(dir, "pom.xml", "<project/>\n");
  for (const [path, text] of Object.entries(extra)) write(dir, path, text);
  git(dir, "add", "--all");
  git(dir, "commit", "--quiet", "--message", "base");
  return { root, dir, base: git(dir, "rev-parse", "HEAD") };
}

// The settings as the task step reads them: from the commit the run started from, never from the change.
function settingsAtTheStart({ dir, base }) {
  const { settings, problems } = parseSettings(git(dir, "show", `${base}:.code-factory.json`));
  assert.deepEqual(problems, []);
  return settings;
}

// Lists the staged change as the apply job does, then asks the policy as the gate job does.
// Unless a test says otherwise, everything else about the run is clear: no key, checks passed,
// the reviewer approved this commit, and the agent run finished with an accepted hand-over.
// So a "needs a person" below comes from the paths alone.
function judge({ root, dir, base, start = base, settings, tryNumber = 1, name = "steps", scan = { key_found: false }, checks = { passed: true, log_tail: "" } }) {
  const steps = join(root, name);
  const listing = [changeBin, "--out", join(steps, "apply")];
  if (start) listing.push("--base", start);
  execFileSync(process.execPath, listing, { cwd: dir, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] });
  writeJson(join(steps, "task", "settings.json"), settings ?? settingsAtTheStart({ dir, base }));
  writeJson(join(steps, "apply", "scan.json"), scan);
  writeJson(join(steps, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  writeJson(join(steps, "checks", "checks.json"), checks);
  writeJson(join(steps, "review", "review.json"), { verdict: "approve", commit, summary: "Fine.", problems: [] });
  execFileSync(process.execPath, [gateBin, "--try", String(tryNumber), "--in", steps, "--policy", policy, "--head", commit, "--agent-job", "success", "--out", join(steps, "gate")], {
    env: { ...gitEnv, OPA: opa },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const listed = readJson(join(steps, "apply", "changed-files.json"));
  const entry = (path) => (listed.from_base ?? []).find((found) => found.path === path);
  return { steps, listed, entry, facts: readJson(join(steps, "gate", "facts.json")), decision: readJson(join(steps, "gate", "decision.json")) };
}

function assertPerson(decision, kinds = ["repo_list"]) {
  assert.equal(decision.result, "needs_person");
  assert.equal(decision.reason, "higher_risk_tier");
  assert.equal(decision.tier, "high");
  assert.deepEqual(decision.protections, kinds);
}

function assertWouldMerge(decision) {
  assert.equal(decision.result, "would_merge");
  assert.equal(decision.tier, "low");
  assert.deepEqual(decision.protections, []);
}

// --- what stays low risk ---

test("a new ordinary test, under a protected list: would merge", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/NewTest.java", body("new"));
  git(repo.dir, "add", "--all");
  const { entry, facts, decision } = judge(repo);
  assert.deepEqual(entry("src/test/NewTest.java"), newFile("src/test/NewTest.java"));
  assert.deepEqual(facts.settings, guarded);
  assertWouldMerge(decision);
});

test("a change to code and to an unprotected script, under a protected list: would merge", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/main/App.java", body("app, fixed"));
  write(repo.dir, "scripts/build.sh", body("build, fixed"));
  git(repo.dir, "add", "--all");
  assertWouldMerge(judge(repo).decision);
});

// --- one try, one kind of change to a protected file ---

// Both files are new, ordinary text files on an add-only path. Without the list each would be low risk.
test("a new list of exceptions, or new settings for which tests are found: a person", { skip: !hasOpa }, (t) => {
  for (const path of ["src/test/resources/archunit_ignore_patterns.txt", "src/test/resources/junit-platform.properties"]) {
    const repo = startRepo(t);
    write(repo.dir, path, "com.example.legacy.*\n");
    git(repo.dir, "add", "--all");
    const { entry, decision } = judge(repo);
    assert.deepEqual(entry(path), newFile(path));
    assertPerson(decision);
    assertWouldMerge(judge({ ...repo, settings: noList, name: "without-the-list" }).decision);
  }
});

test("a new file in the architecture tests: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/architecture/NewRuleTest.java", body("new rule"));
  git(repo.dir, "add", "--all");
  assertPerson(judge(repo).decision);
});

test("an edit to an architecture test: a person, though the checks pass and the reviewer approves", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/architecture/LayerRulesTest.java", body("layer rule, made weaker"));
  git(repo.dir, "add", "--all");
  const { entry, facts, decision } = judge(repo);
  assert.equal(entry("src/test/architecture/LayerRulesTest.java").status, "M");
  assert.deepEqual([facts.checks.passed, facts.review.verdict, facts.scan.key_found], [true, "approve", false]);
  assertPerson(decision);
});

// The script sits on a low-risk path. Without the list, an edit to it or its removal would be low risk.
test("the script that starts the tests, edited or deleted: a person", { skip: !hasOpa }, (t) => {
  const edited = startRepo(t);
  write(edited.dir, "scripts/run-tests.sh", body("run some tests"));
  git(edited.dir, "add", "--all");
  assertPerson(judge(edited).decision);
  assertWouldMerge(judge({ ...edited, settings: noList, name: "without-the-list" }).decision);

  const deleted = startRepo(t);
  git(deleted.dir, "rm", "--quiet", "scripts/run-tests.sh");
  const { entry, decision } = judge(deleted);
  assert.equal(entry("scripts/run-tests.sh").status, "D");
  assertPerson(decision);
});

test("a file moved out of a protected path: a person, and the gate is told the old name", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  git(repo.dir, "mv", "src/test/architecture/LayerRulesTest.java", "src/main/LayerRules.java");
  const { listed, entry, facts, decision } = judge(repo);
  assert.deepEqual(listed.files, ["src/main/LayerRules.java", "src/test/architecture/LayerRulesTest.java"]);
  assert.equal(entry("src/test/architecture/LayerRulesTest.java").status, "R");
  assert.equal(entry("src/main/LayerRules.java").status, "R");
  assert.ok(facts.changed_files.includes("src/test/architecture/LayerRulesTest.java"));
  assert.ok(facts.changes_from_base.some((found) => found.path === "src/test/architecture/LayerRulesTest.java"));
  assertPerson(decision);
});

test("a file moved onto a protected path: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  git(repo.dir, "mv", "src/main/Helper.java", "src/test/architecture/HelperTest.java");
  const { entry, decision } = judge(repo);
  assert.equal(entry("src/test/architecture/HelperTest.java").status, "R");
  assertPerson(decision);
});

test("a copy of a protected file under a new name: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "scripts/quick-tests.sh", `${body("run every test")}but not the slow ones\n`);
  git(repo.dir, "add", "--all");
  const { listed, entry, decision } = judge(repo);
  // This try's own list holds the new name only. The original was not changed.
  assert.deepEqual(listed.files, ["scripts/quick-tests.sh"]);
  assert.deepEqual(entry("scripts/quick-tests.sh"), { ...newFile("scripts/quick-tests.sh"), copy_of: "scripts/run-tests.sh" });
  assertPerson(decision);
});

test("a copy onto a protected path: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/architecture/BuildRulesTest.java", body("build"));
  git(repo.dir, "add", "--all");
  const { entry, decision } = judge(repo);
  assert.equal(entry("src/test/architecture/BuildRulesTest.java").copy_of, "scripts/build.sh");
  assertPerson(decision);
});

test("a copy of an unprotected file: still an added file, would merge", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/SecondGuardTest.java", `${body("guard")}one more check\n`);
  git(repo.dir, "add", "--all");
  const { entry, decision } = judge(repo);
  assert.deepEqual(entry("src/test/SecondGuardTest.java"), { ...newFile("src/test/SecondGuardTest.java"), copy_of: "src/test/GuardTest.java" });
  assertWouldMerge(decision);
});

// Every empty file is like every other. Here the only other empty file is a protected one.
test("a new empty file is not a copy of a protected empty file: would merge", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t, { "src/test/architecture/package-marker": "" });
  write(repo.dir, "src/test/unit/package-marker", "");
  git(repo.dir, "add", "--all");
  const { entry, decision } = judge(repo);
  assert.deepEqual(entry("src/test/unit/package-marker"), newFile("src/test/unit/package-marker"));
  assertWouldMerge(decision);
});

test("a protected file made runnable, or turned into a link: a person", { skip: !hasOpa }, (t) => {
  const runnable = startRepo(t);
  git(runnable.dir, "update-index", "--chmod=+x", "scripts/run-tests.sh");
  const first = judge(runnable);
  assert.deepEqual(first.entry("scripts/run-tests.sh"), { path: "scripts/run-tests.sh", status: "M", old_mode: "100644", new_mode: "100755", binary: false });
  assertPerson(first.decision);

  const linked = startRepo(t);
  const target = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: linked.dir, env: gitEnv, encoding: "utf8", input: "build.sh" }).trim();
  git(linked.dir, "update-index", "--cacheinfo", `120000,${target},scripts/run-tests.sh`);
  const second = judge(linked);
  assert.equal(second.entry("scripts/run-tests.sh").status, "T");
  assert.equal(second.entry("scripts/run-tests.sh").new_mode, "120000");
  assertPerson(second.decision);
});

// --- mixed changes ---

test("a new ordinary test with an edit to a protected file: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/test/NewTest.java", body("new"));
  write(repo.dir, "src/main/App.java", body("app, fixed"));
  write(repo.dir, "scripts/run-tests.sh", body("run some tests"));
  git(repo.dir, "add", "--all");
  assertPerson(judge(repo).decision);
});

// The build file is on no low-risk path, so it was high risk before. The answer now says why as well.
test("a protected file that is on no low-risk path: a person, as before, and the kind is named", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "pom.xml", "<project><!-- changed --></project>\n");
  git(repo.dir, "add", "--all");
  assertPerson(judge(repo).decision);
  assertPerson(judge({ ...repo, settings: noList, name: "without-the-list" }).decision, []);
});

// --- a protected change is never retried, and a key still ends the run ---

test("a protected change whose checks fail is not sent back to the agent", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "scripts/run-tests.sh", body("run some tests"));
  git(repo.dir, "add", "--all");
  const { steps, decision } = judge({ ...repo, checks: { passed: false, log_tail: "1 test failed" } });
  assertPerson(decision);
  assert.equal(existsSync(join(steps, "gate", "feedback.json")), false);
});

test("a key in a protected change is still refused", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "scripts/run-tests.sh", body("run some tests"));
  git(repo.dir, "add", "--all");
  const { decision } = judge({ ...repo, scan: { key_found: true } });
  assert.deepEqual([decision.result, decision.reason], ["refused", "key_in_change"]);
  assert.deepEqual(decision.protections, ["repo_list"]);
});

// --- two tries ---

// The second try starts from the first try's commit, in a copy that holds that commit only,
// as the apply job's checkout does. The settings still come from the commit the run started from.
function secondTry(t, first) {
  git(first.dir, "commit", "--quiet", "--message", "try 1");
  git(first.dir, "branch", "factory-try");
  // GitHub hands over a commit asked for by its id. The local stand-in is told to do the same.
  git(first.dir, "config", "uploadpack.allowAnySHA1InWant", "true");
  const dir = join(first.root, `second-${Math.random().toString(16).slice(2)}`);
  git(first.root, "clone", "--quiet", "--depth", "1", "--branch", "factory-try", pathToFileURL(first.dir).href, dir);
  return { root: first.root, dir, base: first.base, settings: settingsAtTheStart(first) };
}

test("a protected file edited only on the second try: a person", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/NewTest.java", body("new"));
  write(first.dir, "src/main/App.java", body("app, fixed"));
  git(first.dir, "add", "--all");
  assertWouldMerge(judge({ ...first, name: "try-1" }).decision);

  const second = secondTry(t, first);
  write(second.dir, "src/test/NewTest.java", body("new, repaired"));
  write(second.dir, "scripts/run-tests.sh", body("run some tests"));
  git(second.dir, "add", "--all");
  const { facts, decision } = judge({ ...second, tryNumber: 2, name: "try-2" });
  assert.deepEqual(facts.changed_files, ["scripts/run-tests.sh", "src/test/NewTest.java"]);
  assert.equal(facts.tries, 2);
  assertPerson(decision);
});

// The pipeline sends a protected change to a person on the first try, so it starts no second one.
// The rule holds all the same: the second try is judged on the whole change since the run began.
test("a protected file edited on the first try only: the second try is still a person", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/architecture/LayerRulesTest.java", body("layer rule, made weaker"));
  git(first.dir, "add", "--all");
  assertPerson(judge({ ...first, name: "try-1" }).decision);

  const second = secondTry(t, first);
  write(second.dir, "src/main/App.java", body("app, fixed"));
  git(second.dir, "add", "--all");
  const { facts, decision } = judge({ ...second, tryNumber: 2, name: "try-2" });
  assert.deepEqual(facts.changed_files, ["src/main/App.java"]);
  assert.deepEqual(facts.changes_from_base.map((entry) => `${entry.status} ${entry.path}`), ["M src/main/App.java", "M src/test/architecture/LayerRulesTest.java"]);
  assertPerson(decision);
});

test("a second try that touches no protected file, after a first try that touched none: would merge", { skip: !hasOpa }, (t) => {
  const first = startRepo(t);
  write(first.dir, "src/test/NewTest.java", body("new"));
  git(first.dir, "add", "--all");
  const second = secondTry(t, first);
  write(second.dir, "src/test/NewTest.java", body("new, repaired"));
  git(second.dir, "add", "--all");
  const { facts, decision } = judge({ ...second, tryNumber: 2 });
  assert.deepEqual(facts.changes_from_base, [newFile("src/test/NewTest.java")]);
  assertWouldMerge(decision);
});

// --- the change cannot take its own protection away ---

test("a change that drops the list from the settings file, and edits a protected file: a person", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, ".code-factory.json", `${JSON.stringify({ ...noList, checks: { run: "make" } }, null, 2)}\n`);
  write(repo.dir, "src/test/architecture/LayerRulesTest.java", body("layer rule, made weaker"));
  git(repo.dir, "add", "--all");
  const { facts, decision } = judge(repo);
  // The gate still reads the list as it was at the start of the run.
  assert.deepEqual(facts.settings, guarded);
  assertPerson(decision, ["factory_settings", "repo_list"]);
});

test("a change to the settings file alone: a person, with or without the list", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, ".code-factory.json", `${JSON.stringify({ tiers: { low: ["**"] }, checks: { run: "true" } }, null, 2)}\n`);
  git(repo.dir, "add", "--all");
  assertPerson(judge(repo).decision, ["factory_settings"]);
  assertPerson(judge({ ...repo, settings: { tiers: { low: ["**"] } }, name: "without-the-list" }).decision, ["factory_settings"]);
});

test("the paths the factory protects in every repo still go to a person, and the kind is named", { skip: !hasOpa }, (t) => {
  const kinds = { ".github/workflows/ci.yml": "pipeline", "policy/rules.rego": "policy", "AGENTS.md": "agent_instructions", "src/CLAUDE.md": "agent_instructions", ".claude/settings.json": "agent_instructions" };
  for (const [path, kind] of Object.entries(kinds)) {
    const repo = startRepo(t);
    write(repo.dir, path, "changed\n");
    git(repo.dir, "add", "--all");
    for (const settings of [{ tiers: { low: ["**"] } }, { tiers: { low: ["**"], protected: ["pom.xml"] } }]) {
      assertPerson(judge({ ...repo, settings, name: `steps-${"protected" in settings.tiers}` }).decision, [kind]);
    }
  }
});

// --- no proof is never read as good news ---

test("no starting commit given: under a protected list nothing is low risk", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/main/App.java", body("app, fixed"));
  git(repo.dir, "add", "--all");
  const { listed, facts, decision } = judge({ ...repo, start: "" });
  assert.deepEqual(listed.files, ["src/main/App.java"]);
  assert.equal(facts.changes_from_base, undefined);
  assertPerson(decision, []);
  // The same change in a repo without the list is low risk, as before.
  assertWouldMerge(judge({ ...repo, start: "", settings: noList, name: "without-the-list" }).decision);
});

// The settings step refuses a list like this. If one reached the gate anyway, it must not read as "no list".
test("a protected list the gate cannot read: nothing is low risk", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "src/main/App.java", body("app, fixed"));
  git(repo.dir, "add", "--all");
  assertWouldMerge(judge({ ...repo, name: "usable" }).decision);
  for (const list of ["pom.xml", null, ["pom.xml", "src/[test"]]) {
    const { facts, decision } = judge({ ...repo, settings: { tiers: { low: ["src/**"], protected: list } }, name: "unusable" });
    assert.deepEqual(facts.settings.tiers.protected, list);
    assertPerson(decision, []);
  }
});

// --- what is written down ---

function everyFileUnder(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? everyFileUnder(path) : [path];
  });
}

test("what the steps write down names the kind of protection, and holds no file content", { skip: !hasOpa }, (t) => {
  const repo = startRepo(t);
  write(repo.dir, "scripts/run-tests.sh", "MARKER-RAW-CONTENT-OF-A-PROTECTED-FILE\n");
  git(repo.dir, "add", "--all");
  const { steps, facts, decision } = judge(repo);
  assertPerson(decision);
  const record = buildRecord({
    run: { id: 1, attempt: 1, url: "https://example.test/run/1" },
    repo: "o/r",
    startedBy: "owner",
    factoryCommit: "f00",
    task: { number: 7, title: "Change the test script", url: "https://example.test/7" },
    tries: [{ try: 1, apply: { files: facts.changed_files }, gate: { facts, decision } }],
  });
  assert.deepEqual(record.outcome.protections, ["repo_list"]);
  // The added lines go to their own file for the scan. In the pipeline that file sits outside the uploaded folder.
  const kept = everyFileUnder(steps).filter((path) => !path.endsWith("added-lines.txt"));
  assert.ok(kept.length >= 6);
  for (const path of kept) assert.equal(readFileSync(path, "utf8").includes("MARKER-RAW-CONTENT"), false, path);
  assert.equal(JSON.stringify(record).includes("MARKER-RAW-CONTENT"), false);
});
