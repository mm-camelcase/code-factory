// Tests for the size budget: one purpose for each change, the lines of a change split by category of file,
// the band its handwritten production lines fall in, and a repo's choice to have that budget held.
// By default the budget is guidance, and it changes no answer the gate gives.
// Run with: node --test pipeline/test/size-budget.test.mjs
//
// The first half tests the plain functions in lib/size-budget.mjs, the settings check, the words and
// the record. The workflow cannot be run here. The second half takes the agent job's, the apply job's and
// the gate job's own step lines out of try.yml and runs them on this machine, in a made-up repo, with
// stand-ins for the scanner and for the GitHub command line, the way size.test.mjs does.
// That is a test on this machine. It is not a run on GitHub, and no model is called anywhere in it.
// The second half needs the `opa` binary (set OPA to its path, or have it on PATH), bash, git, jq and GNU env.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { gateFacts } from "../lib/facts.mjs";
import { stamp } from "../lib/handover.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { scorecard } from "../lib/metrics.mjs";
import { agentPrompt } from "../lib/prompt.mjs";
import { buildRecord, RECORD_VERSION } from "../lib/record.mjs";
import { gateComment } from "../lib/render.mjs";
import { parseSettings } from "../lib/settings.mjs";
import { REVIEW_LIMIT, TRANSFER_CEILING } from "../lib/size.mjs";
import { BANDS, bandOf, budgetFacts, budgetLine, budgetNote, budgetNotes, budgetRows, BUDGET_MODES, CATEGORIES, categoryOf, DEFAULT_THRESHOLDS, effectiveBudget, LISTED_CATEGORIES, listedFiles, matchesPattern, NOT_COUNTED, notCounted, shapeBudgetNote } from "../lib/size-budget.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = (name) => join(here, "..", "bin", name);
const opa = process.env.OPA || "opa";
const hasOpa = spawnSync(opa, ["version"]).status === 0;

// A made-up file name. It may not turn up in the note, in the size budget's facts or in its words.
const MADE_UP_NAME = "made-up-name";
const OVER = "over_size_budget";
const NOT_KNOWN = "size_budget_not_known";

const BASE = "a".repeat(40);
const TREE = "c".repeat(40);
const PATHS = { tests: ["tests/**"], documentation: ["docs/**", "README.md"], generated: ["src/generated/**"], lockfiles: ["package-lock.json"] };
const LOW = ["src/**", "tests/**", "docs/**", "README.md", "package-lock.json"];
const settingsText = (budget, more = {}) => JSON.stringify({ tiers: { low: LOW }, checks: { run: "make" }, ...(budget === undefined ? {} : { size_budget: budget }), ...more });

// The settings as the task job writes them for the later jobs: read and checked by lib/settings.mjs.
function trusted(budget) {
  const { settings, problems } = parseSettings(settingsText(budget));
  assert.deepEqual(problems, []);
  return settings;
}

// --- the starting values ---

test("the bands and the starting thresholds are the issue's table", () => {
  assert.deepEqual([...BANDS], ["small", "standard", "explain", "split", "oversize"]);
  assert.deepEqual({ ...DEFAULT_THRESHOLDS }, { small: 100, standard: 200, explain: 400, split: 800 });
  assert.deepEqual([...BUDGET_MODES], ["guidance", "enforce"]);
  assert.deepEqual([...CATEGORIES], ["production", "tests", "documentation", "generated", "lockfiles"]);
  assert.deepEqual([...LISTED_CATEGORIES], ["tests", "documentation", "generated", "lockfiles"]);
});

test("exact boundaries and the next line: a count at a threshold is in the lower band", () => {
  const band = (lines) => bandOf(lines, DEFAULT_THRESHOLDS);
  assert.deepEqual([0, 1, 100].map(band), ["small", "small", "small"]);
  assert.deepEqual([101, 200].map(band), ["standard", "standard"]);
  assert.deepEqual([201, 400].map(band), ["explain", "explain"]);
  assert.deepEqual([401, 800].map(band), ["split", "split"]);
  assert.deepEqual([801, 802, 1000000].map(band), ["oversize", "oversize", "oversize"]);
  // A repo's own thresholds move every boundary.
  const own = { small: 10, standard: 20, explain: 30, split: 40 };
  assert.deepEqual([10, 11, 20, 21, 30, 31, 40, 41].map((lines) => bandOf(lines, own)), ["small", "standard", "standard", "explain", "explain", "split", "split", "oversize"]);
  // A first threshold of zero: only an empty count is small.
  assert.deepEqual([0, 1].map((lines) => bandOf(lines, { small: 0, standard: 1, explain: 2, split: 3 })), ["small", "standard"]);
});

test("a count or a threshold that is not known gives no band, and never the smallest one", () => {
  for (const odd of [null, undefined, -1, 1.5, "10", Number.NaN, Number.POSITIVE_INFINITY, {}, []]) {
    assert.equal(bandOf(odd, DEFAULT_THRESHOLDS), null, String(odd));
  }
  for (const odd of [null, undefined, {}, [], "small", { small: 100 }, { small: 100, standard: 200, explain: 400 }, { small: 100, standard: 100, explain: 400, split: 800 }, { small: 200, standard: 100, explain: 400, split: 800 }, { small: 100, standard: 200, explain: 400, split: 800, more: 900 }]) {
    assert.equal(bandOf(50, odd), null, JSON.stringify(odd));
  }
});

// --- the settings ---

test("a settings file with no size budget is read exactly as before", () => {
  const { settings, problems } = parseSettings(JSON.stringify({ tiers: { low: ["src/**"] }, checks: { run: "make" } }));
  assert.deepEqual(problems, []);
  assert.deepEqual(settings, { tiers: { low: ["src/**"] }, checks: { run: "make", java: "", node: "" } });
  assert.equal(Object.hasOwn(settings, "size_budget"), false);
  // With no block the budget in force is guidance, the starting thresholds, and every line is production.
  assert.deepEqual(effectiveBudget(settings), { usable: true, set: false, mode: "guidance", thresholds: { ...DEFAULT_THRESHOLDS }, paths: {} });
});

test("a repo opts in: the block is kept as it was set, and the budget in force fills in the rest", () => {
  assert.deepEqual(trusted({}).size_budget, {});
  assert.deepEqual(effectiveBudget(trusted({})), { usable: true, set: true, mode: "guidance", thresholds: { ...DEFAULT_THRESHOLDS }, paths: {} });
  assert.deepEqual(trusted({ mode: "enforce" }).size_budget, { mode: "enforce" });
  assert.deepEqual(effectiveBudget(trusted({ mode: "enforce" })), { usable: true, set: true, mode: "enforce", thresholds: { ...DEFAULT_THRESHOLDS }, paths: {} });
  const own = { mode: "enforce", thresholds: { split: 600, small: 50, explain: 300, standard: 150 }, paths: PATHS };
  // Kept in a fixed order, whatever order the file had.
  assert.deepEqual(Object.keys(trusted(own).size_budget.thresholds), ["small", "standard", "explain", "split"]);
  assert.deepEqual(effectiveBudget(trusted(own)), { usable: true, set: true, mode: "enforce", thresholds: { small: 50, standard: 150, explain: 300, split: 600 }, paths: PATHS });
});

test("thresholds must be four whole numbers that strictly increase, and anything else is refused", () => {
  const refused = (thresholds) => parseSettings(settingsText({ mode: "enforce", thresholds }));
  const good = { small: 100, standard: 200, explain: 400, split: 800 };
  assert.deepEqual(refused(good).problems, []);
  assert.deepEqual(refused({ small: 0, standard: 1, explain: 2, split: 3 }).problems, []);
  const bad = [
    { ...good, standard: 100 }, // equal to the one before
    { ...good, standard: 99 }, // lower than the one before
    { ...good, split: 400 },
    { small: 800, standard: 400, explain: 200, split: 100 },
    { ...good, small: -1 },
    { ...good, small: 1.5 },
    { ...good, explain: "400" },
    { ...good, split: null },
    { ...good, split: 2 ** 60 },
    { small: 100, standard: 200, explain: 400 }, // one missing
    { ...good, huge: 1600 }, // one too many
    {},
    [100, 200, 400, 800],
    "100,200,400,800",
    null,
    800,
  ];
  for (const thresholds of bad) {
    const { settings, problems } = refused(thresholds);
    assert.equal(settings, null, JSON.stringify(thresholds));
    assert.deepEqual(problems, ['"size_budget.thresholds" must hold four whole numbers that strictly increase: "small", "standard", "explain" and "split"'], JSON.stringify(thresholds));
  }
});

test("a mode, a key or a path list the factory does not know is refused, not passed over", () => {
  const problemsOf = (budget) => parseSettings(settingsText(budget)).problems;
  for (const mode of ["enforced", "Enforce", "off", "", true, 1, null]) {
    assert.deepEqual(problemsOf({ mode }), ['"size_budget.mode" must be "guidance" or "enforce"'], String(mode));
  }
  for (const block of [null, [], "enforce", 1, true]) {
    assert.deepEqual(problemsOf(block), ['"size_budget", when it is set, must be an object'], JSON.stringify(block));
  }
  assert.deepEqual(problemsOf({ enforce: true }), ['unknown key "size_budget.enforce"']);
  assert.deepEqual(problemsOf({ mode: "enforce", exception: "abc" }), ['unknown key "size_budget.exception"']);
  assert.deepEqual(problemsOf({ paths: [] }), ['"size_budget.paths", when it is set, must be an object']);
  assert.deepEqual(problemsOf({ paths: { vendored: ["vendor/**"] } }), ['unknown key "size_budget.paths.vendored"']);
  // Production is what is left. A list for it could only take lines out of the count.
  assert.deepEqual(problemsOf({ paths: { production: ["src/**"] } }), ['"size_budget.paths.production" cannot be set: production is every path on no other list']);
  assert.deepEqual(problemsOf({ paths: { tests: [] } }), ['"size_budget.paths.tests", when it is set, must be a list with at least one path pattern']);
  assert.deepEqual(problemsOf({ paths: { tests: "tests/**" } }), ['"size_budget.paths.tests", when it is set, must be a list with at least one path pattern']);
  for (const [pattern, wrong] of [
    ["", "is empty"],
    ["  ", "is empty"],
    [7, "is empty"],
    ["/tests/**", "must be a plain path inside the repo"],
    ["../tests/**", "must be a plain path inside the repo"],
    ["tests\\**", "must be a plain path inside the repo"],
    ["./tests/**", "can match no file"],
    ["tests/", "can match no file"],
    [" tests/**", "can match no file"],
    ["tests/[a-z]*", 'may use only "*" and "**" as wildcards'],
    ["tests/{a,b}/**", 'may use only "*" and "**" as wildcards'],
    ["tests/***", 'may use only "*" and "**" as wildcards'],
    ["tests/?.txt", 'may use only "*" and "**" as wildcards'],
  ]) {
    const problems = problemsOf({ paths: { tests: [pattern] } });
    assert.equal(problems.length, 1, JSON.stringify(pattern));
    assert.ok(problems[0].startsWith(`a pattern in "size_budget.paths.tests" ${wrong}`), `${JSON.stringify(pattern)}: ${problems[0]}`);
  }
});

test("the task job stops on a size budget it cannot use, before the author starts", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-budget-settings-"));
  const run = (budget) => {
    writeFileSync(join(dir, ".code-factory.json"), settingsText(budget));
    rmSync(join(dir, "out"), { recursive: true, force: true });
    return spawnSync(process.execPath, [bin("settings.mjs"), join(dir, ".code-factory.json"), join(dir, "out", "settings.json")], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: join(dir, "output.txt") } });
  };
  const bad = run({ mode: "enforce", thresholds: { small: 100, standard: 100, explain: 400, split: 800 } });
  assert.notEqual(bad.status, 0);
  assert.match(`${bad.stdout}${bad.stderr}`, /is not usable: "size_budget\.thresholds" must hold four whole numbers that strictly increase/);
  assert.equal(existsSync(join(dir, "out", "settings.json")), false, "no settings are written for the later jobs");
  const good = run({ mode: "enforce", paths: PATHS });
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(readJson(join(dir, "out", "settings.json")).size_budget, { mode: "enforce", paths: PATHS });
});

test("settings that cannot be used give no budget, and nothing is filled in for them", () => {
  for (const odd of [null, undefined, [], "settings", 7]) {
    assert.deepEqual(effectiveBudget(odd), { usable: false, set: false }, JSON.stringify(odd));
  }
  // A block the task job would have refused. The later jobs do not read it as guidance.
  for (const block of [null, [], { mode: "off" }, { thresholds: { small: 1 } }, { paths: { tests: [] } }, { surprise: true }]) {
    assert.deepEqual(effectiveBudget({ tiers: { low: LOW }, size_budget: block }), { usable: false, set: true }, JSON.stringify(block));
  }
});

// --- which category a path is ---

const PATTERNS = ["tests/**", "**/*.md", "*.md", "docs/**", "README.md", "src/generated/**", "package-lock.json", "**/package-lock.json", "src/*.txt", "src/**/*.txt", "**", "*", "src/é*", "**/é.txt", "a+b(c)|d^e$.txt", "src/**/test/**", "**.lock"];
const FILES = ["tests/a.txt", "tests/deep/er/a.txt", "tests", "tests/", "README.md", "docs/README.md", "docs/a/b.md", "src/generated/client.txt", "src/generated", "src/a.txt", "src/ab.txt", "src/deep/a.txt", "src/deep/test/x.txt", "src/test/x.txt", "package-lock.json", "web/package-lock.json", "a+b(c)|d^e$.txt", "a+b(c)|d^e$xtxt", "yarn.lock", "web/yarn.lock", "Tests/a.txt", "x/tests/a.txt", "src/é.txt", "src/éa/é.txt", "src/語.txt", "src/a\nb.txt", ".md", "src/a?.txt"];

test("a pattern means the same in the count as in the policy's own pattern language", { skip: !hasOpa }, () => {
  const query = '[[p, f, m] | some p in input.patterns; some f in input.paths; m := glob.match(p, ["/"], f)]';
  const printed = execFileSync(opa, ["eval", "--format=json", "--stdin-input", query], { input: JSON.stringify({ patterns: PATTERNS, paths: FILES }), encoding: "utf8" });
  const answers = JSON.parse(printed).result[0].expressions[0].value;
  assert.equal(answers.length, PATTERNS.length * FILES.length);
  for (const [pattern, path, matched] of answers) {
    assert.equal(matchesPattern(pattern, path), matched, `"${pattern}" on "${path}": the policy says ${matched}`);
  }
  // Every pattern here passes the settings check, so the comparison is of patterns a repo can set.
  assert.deepEqual(parseSettings(settingsText({ paths: { tests: PATTERNS } })).problems, []);
  // Both answers turn up, so the comparison is not of one side only.
  assert.deepEqual([...new Set(answers.map((answer) => answer[2]))].sort(), [false, true]);
});

test("a pattern is matched against the whole path, and a star does not cross a folder", () => {
  assert.equal(matchesPattern("tests/**", "tests/a/b.txt"), true);
  assert.equal(matchesPattern("tests/**", "x/tests/a.txt"), false);
  assert.equal(matchesPattern("tests/**", "tests"), false);
  assert.equal(matchesPattern("*.md", "README.md"), true);
  assert.equal(matchesPattern("*.md", "docs/README.md"), false);
  assert.equal(matchesPattern("**/*.md", "docs/README.md"), true);
  assert.equal(matchesPattern("**/*.md", "README.md"), false);
  assert.equal(matchesPattern("README.md", "READMExmd"), false);
  assert.equal(matchesPattern("README.md", "readme.md"), false);
  // Letters that mean something to a program stand for themselves.
  assert.equal(matchesPattern("a+b(c)|d^e$.txt", "a+b(c)|d^e$.txt"), true);
  assert.equal(matchesPattern("a.c", "abc"), false);
});

test("a path on no list is production, and so is a path on the lists of two categories", () => {
  assert.equal(categoryOf("tests/a.txt", PATHS), "tests");
  assert.equal(categoryOf("docs/guide.md", PATHS), "documentation");
  assert.equal(categoryOf("README.md", PATHS), "documentation");
  assert.equal(categoryOf("src/generated/client.txt", PATHS), "generated");
  assert.equal(categoryOf("package-lock.json", PATHS), "lockfiles");
  // On no list.
  assert.equal(categoryOf("src/app.txt", PATHS), "production");
  assert.equal(categoryOf("web/package-lock.json", PATHS), "production");
  assert.equal(categoryOf("Tests/a.txt", PATHS), "production");
  // With no lists at all, everything is production.
  for (const none of [{}, undefined, null, { tests: "tests/**" }]) assert.equal(categoryOf("tests/a.txt", none), "production");
  // On two lists: not certain, so production.
  const overlapping = { tests: ["tests/**"], generated: ["**/generated/**"], documentation: ["**.md"] };
  assert.equal(categoryOf("tests/generated/a.txt", overlapping), "production");
  assert.equal(categoryOf("tests/notes.md", overlapping), "production");
  assert.equal(categoryOf("tests/a.txt", overlapping), "tests");
  // Twice on the list of one category is still one category.
  assert.equal(categoryOf("tests/a.txt", { tests: ["tests/**", "**/*.txt"] }), "tests");
});

// --- the count ---

const ID = (letter) => letter.repeat(40);
const rawEntry = (path, { oldMode = "100644", newMode = "100644", status = "M" } = {}) => `:${oldMode} ${newMode} ${ID("1")} ${ID("2")} ${status}\0${path}\0`;
const numEntry = (path, added, removed) => `${added}\t${removed}\t${path}\0`;
// A measure of the whole change, as the apply job's size note holds one.
const sizeNote = (files, added, removed) => ({ base_commit: BASE, candidate: { parent: BASE, tree: TREE }, transfer: { bytes: 10, limit: TRANSFER_CEILING }, review: { characters: 10, bytes: 10, limit: REVIEW_LIMIT, files_not_shown: 0 }, cumulative: { files, lines: { added, removed } } });
const split = (counts = {}) => Object.fromEntries(CATEGORIES.map((name) => [name, { files: 0, added: 0, removed: 0, ...(counts[name] ? { files: counts[name][0], added: counts[name][1], removed: counts[name][2] } : {}) }]));

test("git's two lists are read path by path, and a file without a line count is marked", () => {
  const files = listedFiles(numEntry("src/a.txt", 3, 1) + numEntry("src/b.bin", "-", "-") + numEntry("vendor/lib", 1, 1) + numEntry("tab\tname.txt", 2, 0), rawEntry("src/a.txt") + rawEntry("src/b.bin", { status: "A", oldMode: "000000" }) + rawEntry("vendor/lib", { oldMode: "160000", newMode: "160000" }) + rawEntry("tab\tname.txt"));
  assert.deepEqual(files, [
    { path: "src/a.txt", added: 3, removed: 1, counted: true },
    { path: "src/b.bin", added: 0, removed: 0, counted: false },
    // A submodule is one line whatever changed inside it, so its count says nothing.
    { path: "vendor/lib", added: 0, removed: 0, counted: false },
    { path: "tab\tname.txt", added: 2, removed: 0, counted: true },
  ]);
  // A file that becomes a submodule, or stops being one, is not counted either.
  assert.equal(listedFiles(numEntry("a", 1, 5), rawEntry("a", { newMode: "160000", status: "T" }))[0].counted, false);
  assert.equal(listedFiles(numEntry("a", 5, 1), rawEntry("a", { oldMode: "160000", status: "T" }))[0].counted, false);
  assert.deepEqual(listedFiles("", ""), []);
  // Lists that are not there, cannot be read, or do not name the same paths.
  for (const [numstat, raw] of [
    [undefined, undefined],
    [null, ""],
    ["", null],
    [numEntry("a", 1, 1), ""],
    ["", rawEntry("a")],
    [numEntry("a", 1, 1), rawEntry("b")],
    [numEntry("a", 1, 1) + numEntry("a", 1, 1), rawEntry("a")],
    [numEntry("a", 1, 1), rawEntry("a") + rawEntry("a")],
    ["1\t1\ta", rawEntry("a")],
    [numEntry("a", 1, 1), ":100644 100644 x y M\0a"],
    [numEntry("a", 1, 1), "100644 100644 x y M\0a\0"],
    ["1\t1\0", rawEntry("a")],
  ]) {
    assert.equal(listedFiles(numstat, raw), null, JSON.stringify([numstat, raw]));
  }
});

test("the note splits the measured total by category, and holds no path", () => {
  const paths = [`src/${MADE_UP_NAME}.txt`, `tests/${MADE_UP_NAME}.txt`, "tests/more.txt", "docs/guide.md", "src/generated/client.txt", "package-lock.json", "web/thing.txt"];
  const counts = [[40, 10], [300, 0], [0, 200], [25, 5], [900, 100], [5000, 4000], [7, 3]];
  const numstat = paths.map((path, at) => numEntry(path, ...counts[at])).join("");
  const raw = paths.map((path) => rawEntry(path)).join("");
  const note = budgetNote({ size: sizeNote(7, 6272, 4318), tree: TREE, numstat, raw, paths: PATHS });
  assert.deepEqual(note, {
    counted: true,
    base_commit: BASE,
    candidate: { tree: TREE },
    files: 7,
    lines: { added: 6272, removed: 4318 },
    by_category: split({ production: [2, 47, 13], tests: [2, 300, 200], documentation: [1, 25, 5], generated: [1, 900, 100], lockfiles: [1, 5000, 4000] }),
    paths_set: ["tests", "documentation", "generated", "lockfiles"],
  });
  assert.equal(JSON.stringify(note).includes(MADE_UP_NAME), false);
  // With no path lists, the same change is all production.
  const unlisted = budgetNote({ size: sizeNote(7, 6272, 4318), tree: TREE, numstat, raw, paths: {} });
  assert.deepEqual(unlisted.by_category, split({ production: [7, 6272, 4318] }));
  assert.deepEqual(unlisted.paths_set, []);
  // The note in its fixed form is the same note.
  assert.deepEqual(shapeBudgetNote(note), note);
});

test("a count that is not complete is not known: it is never read as a small one", () => {
  const whole = { size: sizeNote(1, 3, 1), tree: TREE, numstat: numEntry("src/a.txt", 3, 1), raw: rawEntry("src/a.txt"), paths: PATHS };
  const total = { base_commit: BASE, candidate: { tree: TREE }, files: 1, lines: { added: 3, removed: 1 } };
  assert.equal(budgetNote(whole).counted, true);
  // The size note holds no measure of the whole change.
  for (const size of [null, undefined, {}, { ...sizeNote(1, 3, 1), cumulative: undefined }, { ...sizeNote(1, 3, 1), base_commit: "main" }, { ...sizeNote(1, 3, 1), candidate: {} }, { ...sizeNote(1, 3, 1), cumulative: { files: 1 } }]) {
    assert.deepEqual(budgetNote({ ...whole, size }), { counted: false, why: "size_not_measured" }, JSON.stringify(size));
  }
  // The lists are of another tree than the one that was measured.
  assert.deepEqual(budgetNote({ ...whole, tree: ID("d") }), { counted: false, why: "listing_differs", ...total });
  assert.deepEqual(budgetNote({ ...whole, tree: undefined }), { counted: false, why: "listing_differs", ...total });
  // The lists could not be made.
  assert.deepEqual(budgetNote({ ...whole, numstat: undefined, raw: undefined }), { counted: false, why: "not_listed", ...total });
  // A binary file: git gives no line count for it. The total says 0 lines, which is not a size.
  const binary = budgetNote({ size: sizeNote(2, 3, 1), tree: TREE, numstat: numEntry("src/a.txt", 3, 1) + numEntry("src/b.bin", "-", "-"), raw: rawEntry("src/a.txt") + rawEntry("src/b.bin"), paths: PATHS });
  assert.deepEqual(binary, { counted: false, why: "file_without_line_count", ...total, files: 2, files_not_counted: 1 });
  // A submodule.
  const submodule = budgetNote({ size: sizeNote(1, 1, 1), tree: TREE, numstat: numEntry("vendor/lib", 1, 1), raw: rawEntry("vendor/lib", { oldMode: "160000", newMode: "160000" }), paths: PATHS });
  assert.deepEqual([submodule.counted, submodule.why, submodule.files_not_counted], [false, "file_without_line_count", 1]);
  // The split does not add up to the measured total: a file more, a file fewer, a line more, a line fewer.
  for (const size of [sizeNote(2, 3, 1), sizeNote(0, 3, 1), sizeNote(1, 4, 1), sizeNote(1, 3, 0)]) {
    const note = budgetNote({ ...whole, size });
    assert.deepEqual([note.counted, note.why], [false, "listing_differs"], JSON.stringify(size.cumulative));
  }
  // None of them gives a band, under any thresholds.
  for (const note of [binary, submodule, budgetNote({ ...whole, tree: ID("d") }), notCounted("not_listed")]) {
    const facts = budgetFacts({ note, settings: trusted({ mode: "enforce" }) });
    assert.equal(Object.hasOwn(facts, "band"), false);
    assert.equal(Object.hasOwn(facts, "production_lines"), false);
  }
});

test("the note is kept in a fixed form, and a claim it does not hold is not kept", () => {
  const good = budgetNote({ size: sizeNote(2, 30, 10), tree: TREE, numstat: numEntry("src/a.txt", 20, 10) + numEntry("tests/a.txt", 10, 0), raw: rawEntry("src/a.txt") + rawEntry("tests/a.txt"), paths: PATHS });
  assert.equal(good.counted, true);
  // Anything else a note carries is dropped: a path, a band, a mode, thresholds.
  const padded = shapeBudgetNote({ ...good, path: `src/${MADE_UP_NAME}.txt`, band: "small", mode: "guidance", thresholds: { small: 9999 }, by_category: { ...good.by_category, extra: { files: 0, added: 0, removed: 0 } }, paths_set: ["tests", "production", `src/${MADE_UP_NAME}`, 7] });
  assert.deepEqual(padded, { ...good, paths_set: ["tests"] });
  // "counted" with a split that does not add up, or with a part missing, is not counted.
  const lowered = { ...good, by_category: { ...good.by_category, production: { files: 1, added: 2, removed: 1 } } };
  assert.deepEqual([shapeBudgetNote(lowered).counted, shapeBudgetNote(lowered).why], [false, "listing_differs"]);
  for (const part of ["base_commit", "candidate", "files", "lines", "by_category"]) {
    const { [part]: dropped, ...rest } = good;
    assert.deepEqual([shapeBudgetNote(rest).counted, shapeBudgetNote(rest).why], [false, "listing_differs"], part);
  }
  for (const odd of [-1, 1.5, "20", null]) {
    const note = shapeBudgetNote({ ...good, by_category: { ...good.by_category, production: { files: 1, added: odd, removed: 10 } } });
    assert.equal(note.counted, false, String(odd));
  }
  // A note that cannot be read at all, and a reason that is not one of the fixed words.
  for (const odd of [null, undefined, {}, [], "counted", { counted: "true" }, { counted: 1 }]) {
    assert.deepEqual(shapeBudgetNote(odd), { counted: false, why: "not_listed" }, JSON.stringify(odd));
  }
  assert.deepEqual(shapeBudgetNote({ counted: false, why: `see src/${MADE_UP_NAME}.txt` }), { counted: false, why: "not_listed" });
  for (const why of NOT_COUNTED) assert.deepEqual(notCounted(why), { counted: false, why });
});

// --- what the gate reads ---

const counted = (production, more = {}) => {
  const tests = more.tests ?? 0;
  return shapeBudgetNote({ counted: true, base_commit: BASE, candidate: { tree: TREE }, files: tests > 0 ? 2 : 1, lines: { added: production + tests, removed: 0 }, by_category: split({ production: [1, production, 0], ...(tests > 0 ? { tests: [1, tests, 0] } : {}) }), paths_set: more.paths_set ?? [] });
};

test("facts with no note and no setting hold no size budget at all", () => {
  const plain = { tiers: { low: ["src/**"] }, checks: { run: "make", java: "", node: "" } };
  assert.equal(budgetFacts({ note: undefined, settings: plain }), null);
  assert.equal(budgetFacts({ note: null, settings: plain }), null);
  // A repo that set the block and left it at guidance: still nothing without a note.
  assert.equal(budgetFacts({ note: null, settings: trusted({}) }), null);
  assert.equal(budgetFacts({ note: null, settings: trusted({ mode: "guidance", paths: PATHS }) }), null);
  // Settings that cannot be read say nothing about a budget, and the older rules send such a change to a person.
  assert.equal(budgetFacts({ note: null, settings: null }), null);
  // The gate's facts are then the ones it gathered before there was a budget.
  const facts = gateFacts({ tryNumber: 1, headCommit: "c1".repeat(20), changedFiles: ["src/a.txt"], changesFromBase: [], scan: { key_found: false }, checks: { passed: true }, review: { verdict: "approve", commit: "c1".repeat(20) }, settings: plain, agentJob: "success", completion: { finished: true } });
  assert.deepEqual(Object.keys(facts), ["tries", "agent", "head_commit", "changed_files", "changes_from_base", "scan", "checks", "review", "settings"]);
});

test("the facts carry the budget in force from the settings, and the band is worked out from the counts", () => {
  const facts = budgetFacts({ note: counted(250), settings: trusted(undefined) });
  assert.deepEqual(facts, { mode: "guidance", thresholds: { ...DEFAULT_THRESHOLDS }, production_lines: 250, band: "explain", ...counted(250) });
  assert.equal(budgetFacts({ note: counted(250), settings: trusted({ mode: "enforce" }) }).mode, "enforce");
  // Only handwritten production lines place a change in a band.
  const testHeavy = budgetFacts({ note: counted(40, { tests: 5000, paths_set: ["tests"] }), settings: trusted({ mode: "enforce", paths: { tests: ["tests/**"] } }) });
  assert.deepEqual([testHeavy.production_lines, testHeavy.band, testHeavy.lines.added], [40, "small", 5040]);
  // A repo's own thresholds.
  const own = trusted({ mode: "enforce", thresholds: { small: 300, standard: 600, explain: 900, split: 1200 } });
  assert.equal(budgetFacts({ note: counted(250), settings: own }).band, "small");
  // A note cannot bring its own band, mode or thresholds.
  const claimed = { ...counted(900), band: "small", mode: "guidance", thresholds: { small: 5000, standard: 6000, explain: 7000, split: 8000 }, production_lines: 1 };
  const read = budgetFacts({ note: claimed, settings: trusted({ mode: "enforce" }) });
  assert.deepEqual([read.mode, read.band, read.production_lines, read.thresholds], ["enforce", "oversize", 900, { ...DEFAULT_THRESHOLDS }]);
});

test("a repo that holds the budget always gets a block, and without a count it holds no band", () => {
  const held = trusted({ mode: "enforce" });
  assert.deepEqual(budgetFacts({ note: null, settings: held }), { mode: "enforce", thresholds: { ...DEFAULT_THRESHOLDS }, counted: false, why: "size_not_measured" });
  // A note that is there and cannot be read.
  assert.deepEqual(budgetFacts({ note: {}, settings: held }), { mode: "enforce", thresholds: { ...DEFAULT_THRESHOLDS }, counted: false, why: "not_listed" });
  assert.deepEqual(budgetFacts({ note: {}, settings: trusted(undefined) }), { mode: "guidance", thresholds: { ...DEFAULT_THRESHOLDS }, counted: false, why: "not_listed" });
  // A block the settings check would have refused: no mode is given, so the policy does not read it as guidance.
  const broken = budgetFacts({ note: null, settings: { tiers: { low: LOW }, size_budget: { mode: "off" } } });
  assert.deepEqual(broken, { counted: false, why: "size_not_measured" });
  assert.deepEqual(budgetFacts({ note: counted(10), settings: { tiers: { low: LOW }, size_budget: { mode: "off" } } }), counted(10));
  // The gate's facts carry the block after the size note's.
  const facts = gateFacts({ tryNumber: 1, settings: held, size: {}, sizeBudget: counted(250) });
  assert.deepEqual(Object.keys(facts), ["tries", "agent", "size", "size_budget", "settings"]);
  assert.equal(facts.size_budget.band, "explain");
});

// --- the policy, asked through the gate job's own command ---

const passed = { passed: true, exit_code: 0, log_tail: "" };
const approvalOf = (commit) => ({ verdict: "approve", commit, summary: "Fine.", problems: [] });
const answerOf = (decision) => [decision.result, decision.reason];

// bin/gate.mjs on a folder of made-up files, with everything else clear.
function gateOn({ budget, note, files = ["src/greeting.txt"], head = "c1".repeat(20), settings = trusted(budget), checks = passed, tryNumber = 1 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "factory-budget-gate-"));
  const input = join(dir, "steps");
  writeJson(join(input, "task", "settings.json"), settings);
  writeJson(join(input, "apply", "changed-files.json"), { files });
  writeJson(join(input, "apply", "completion.json"), { job: "success", hand_over_accepted: true, finished: true, complete: true });
  writeJson(join(input, "apply", "scan.json"), { key_found: false });
  writeJson(join(input, "apply", "size.json"), { transfer: { bytes: 300, limit: TRANSFER_CEILING }, review: { characters: 280, bytes: 280, limit: REVIEW_LIMIT, files_not_shown: 0 } });
  writeJson(join(input, "checks", "checks.json"), checks);
  writeJson(join(input, "review", "review.json"), approvalOf(head));
  if (typeof note === "string") writeFileSync(join(input, "apply", "size-budget.json"), note);
  else if (note !== undefined) writeJson(join(input, "apply", "size-budget.json"), note);
  const out = join(dir, "gate");
  const ran = spawnSync(process.execPath, [bin("gate.mjs"), "--try", String(tryNumber), "--in", input, "--policy", join(root, "policy"), "--head", head, "--agent-job", "success", "--out", out], { encoding: "utf8", env: { ...process.env, OPA: opa, GITHUB_OUTPUT: join(dir, "output.txt") } });
  assert.equal(ran.status, 0, ran.stderr);
  return { facts: readJson(join(out, "facts.json")), decision: readJson(join(out, "decision.json")), comment: readFileSync(join(out, "comment.md"), "utf8"), feedback: existsSync(join(out, "feedback.json")) };
}

test("facts without the new block get the answers the gate gave before", { skip: !hasOpa }, () => {
  const none = gateOn();
  assert.equal(Object.hasOwn(none.facts, "size_budget"), false);
  assert.deepEqual(answerOf(none.decision), ["would_merge", "low_risk_all_clear"]);
  assert.deepEqual(Object.keys(none.decision), ["result", "reason", "tier", "policy_version", "protections"]);
  assert.equal(none.comment.includes("Size budget"), false);
  // The same with failed checks on each try, and with a path outside the low tier.
  assert.deepEqual(answerOf(gateOn({ checks: { passed: false, exit_code: 1, log_tail: "" } }).decision), ["try_again", "checks_failed"]);
  assert.deepEqual(answerOf(gateOn({ checks: { passed: false, exit_code: 1, log_tail: "" }, tryNumber: 2 }).decision), ["needs_person", "two_tries_used"]);
  assert.deepEqual(answerOf(gateOn({ files: ["pom.xml"] }).decision), ["needs_person", "higher_risk_tier"]);
});

test("under guidance no band changes an answer, and a count that is not known changes none either", { skip: !hasOpa }, () => {
  for (const [lines, band] of [[100, "small"], [101, "standard"], [200, "standard"], [201, "explain"], [400, "explain"], [401, "split"], [800, "split"], [801, "oversize"], [50000, "oversize"]]) {
    for (const budget of [undefined, {}, { mode: "guidance" }]) {
      const gated = gateOn({ budget, note: counted(lines) });
      assert.deepEqual([gated.facts.size_budget.mode, gated.facts.size_budget.band], ["guidance", band], String(lines));
      assert.deepEqual(answerOf(gated.decision), ["would_merge", "low_risk_all_clear"], String(lines));
    }
  }
  for (const note of [{}, "this is not a note", "", notCounted("file_without_line_count"), { counted: true }]) {
    const gated = gateOn({ note });
    assert.equal(Object.hasOwn(gated.facts.size_budget, "band"), false);
    assert.deepEqual(answerOf(gated.decision), ["would_merge", "low_risk_all_clear"], JSON.stringify(note));
  }
  // The older rules answer as they did.
  assert.deepEqual(answerOf(gateOn({ note: counted(900), checks: { passed: false, exit_code: 1, log_tail: "" } }).decision), ["try_again", "checks_failed"]);
  assert.deepEqual(answerOf(gateOn({ note: counted(900), files: ["pom.xml"] }).decision), ["needs_person", "higher_risk_tier"]);
});

test("a held budget: the two lowest bands answer as before, and every band above them goes to a person", { skip: !hasOpa }, () => {
  const held = { mode: "enforce" };
  for (const [lines, band, answer] of [
    [0, "small", ["would_merge", "low_risk_all_clear"]],
    [100, "small", ["would_merge", "low_risk_all_clear"]],
    [101, "standard", ["would_merge", "low_risk_all_clear"]],
    [200, "standard", ["would_merge", "low_risk_all_clear"]],
    [201, "explain", ["needs_person", OVER]],
    [400, "explain", ["needs_person", OVER]],
    [401, "split", ["needs_person", OVER]],
    [800, "split", ["needs_person", OVER]],
    [801, "oversize", ["needs_person", OVER]],
  ]) {
    const gated = gateOn({ budget: held, note: counted(lines) });
    assert.deepEqual([gated.facts.size_budget.mode, gated.facts.size_budget.band, gated.facts.size_budget.production_lines], ["enforce", band, lines]);
    assert.deepEqual(answerOf(gated.decision), answer, String(lines));
    // The risk tier is the same whatever the size, and the answer is one of the four.
    assert.deepEqual([gated.decision.tier, gated.decision.protections], ["low", []], String(lines));
    assert.deepEqual(Object.keys(gated.decision), ["result", "reason", "tier", "policy_version", "protections"]);
  }
  // A repo's own thresholds move the boundary the policy answers at.
  const own = { mode: "enforce", thresholds: { small: 300, standard: 600, explain: 900, split: 1200 } };
  assert.deepEqual(answerOf(gateOn({ budget: own, note: counted(600) }).decision), ["would_merge", "low_risk_all_clear"]);
  assert.deepEqual(answerOf(gateOn({ budget: own, note: counted(601) }).decision), ["needs_person", OVER]);
});

test("a held budget with no count that can be used goes to a person: not known is never small", { skip: !hasOpa }, () => {
  const held = { mode: "enforce" };
  for (const note of [undefined, {}, "this is not a note", "", notCounted("file_without_line_count"), notCounted("listing_differs"), { counted: true }, { ...counted(10), files: 7 }, { ...counted(10), band: "small" }.by_category]) {
    const gated = gateOn({ budget: held, note });
    assert.equal(gated.facts.size_budget.mode, "enforce");
    assert.equal(Object.hasOwn(gated.facts.size_budget, "band"), false, JSON.stringify(note));
    assert.deepEqual(answerOf(gated.decision), ["needs_person", NOT_KNOWN], JSON.stringify(note));
  }
});

test("a change over a held budget is never sent back to the agent, and the older rules still answer first", { skip: !hasOpa }, () => {
  const held = { mode: "enforce" };
  const failed = { passed: false, exit_code: 1, log_tail: "" };
  // Checks failed on the first try: without the budget that is "try again".
  assert.deepEqual(answerOf(gateOn({ budget: held, note: counted(100), checks: failed }).decision), ["try_again", "checks_failed"]);
  const over = gateOn({ budget: held, note: counted(201), checks: failed });
  assert.deepEqual(answerOf(over.decision), ["needs_person", OVER]);
  assert.equal(over.feedback, false, "nothing is written for a second try");
  // A path outside the low tier: the risk tier's referral is given, not replaced by the budget's.
  const risky = gateOn({ budget: held, note: counted(900), files: ["pom.xml"] });
  assert.deepEqual(answerOf(risky.decision), ["needs_person", "higher_risk_tier"]);
  const protectedPath = gateOn({ budget: held, note: counted(1), files: [".github/workflows/ci.yml"] });
  assert.deepEqual([...answerOf(protectedPath.decision), protectedPath.decision.tier, protectedPath.decision.protections], ["needs_person", "higher_risk_tier", "high", ["pipeline"]]);
});

// --- the words ---

const rowsOf = (comment) => Object.fromEntries(comment.split("\n").filter((line) => line.startsWith("| ")).map((line) => line.split(" | ").map((cell) => cell.replace(/^\| | \|$/g, ""))));

test("the gate's comment gives the total, the five categories and the band, in counts and fixed words", { skip: !hasOpa }, () => {
  const note = budgetNote({ size: sizeNote(5, 1490, 12), tree: TREE, numstat: [numEntry(`src/${MADE_UP_NAME}.txt`, 50, 12), numEntry("tests/a.txt", 500, 0), numEntry("docs/guide.md", 40, 0), numEntry("src/generated/client.txt", 300, 0), numEntry("package-lock.json", 600, 0)].join(""), raw: [`src/${MADE_UP_NAME}.txt`, "tests/a.txt", "docs/guide.md", "src/generated/client.txt", "package-lock.json"].map((path) => rawEntry(path)).join(""), paths: PATHS });
  const gated = gateOn({ budget: { mode: "enforce", paths: PATHS }, note });
  const rows = rowsOf(gated.comment);
  assert.equal(rows["Lines changed since the run began"], "1,502 in 5 file(s): 1,490 added, 12 removed");
  assert.equal(rows["Lines by category"], "handwritten production code 62, tests 500, documentation 40, generated code 300, lockfiles 600");
  assert.equal(rows["Size budget"], 'band "small": 0 to 100 lines of handwritten production code. Held by this repo: a band above "standard" goes to a person');
  assert.deepEqual(answerOf(gated.decision), ["would_merge", "low_risk_all_clear"]);
  // Nothing more is said about a change within the budget, and no path is named.
  assert.equal(gated.comment.includes("Size budget, band"), false);
  assert.equal(gated.comment.includes("lists no paths"), false);
  for (const text of [JSON.stringify(gated.facts.size_budget), budgetRows(gated.facts.size_budget).join("\n"), budgetLine(gated.facts.size_budget)]) {
    assert.equal(text.includes(MADE_UP_NAME), false);
    assert.equal(/src\/|tests\/|docs\//.test(text), false);
  }
});

test("each band above the second asks something of a person, in the same words under guidance and when held", { skip: !hasOpa }, () => {
  for (const [lines, band, range, advice] of [
    [250, "explain", "201 to 400", /Size budget, band "explain"\. A change of this size should say why it belongs together as one change\. Where the pull request shows the author's summary, look for the reason there\. Nothing has checked what it says\./],
    [450, "split", "401 to 800", /Size budget, band "split"\. A change of this size is better split into smaller tasks\. A person should read all of it\./],
    [900, "oversize", "801 or more", /Size budget, band "oversize"\. This is more than one reviewable change\. Split the task into smaller ones before anything is merged\./],
  ]) {
    const guided = gateOn({ note: counted(lines) });
    assert.equal(rowsOf(guided.comment)["Size budget"], `band "${band}": ${range} lines of handwritten production code. Guidance only`);
    assert.match(guided.comment, advice);
    assert.match(guided.comment, /In this repo the size budget is guidance\. It did not change the gate's answer\./);
    assert.match(guided.comment, /^### Policy gate: would merge$/m);
    const held = gateOn({ budget: { mode: "enforce" }, note: counted(lines) });
    assert.match(held.comment, advice);
    assert.match(held.comment, /This repo holds changes to its size budget, so this one goes to a person\. It is never sent back to the agent\. A person reads the pull request and decides what happens to it\./);
    assert.match(held.comment, /^Reason: over size budget\. Try 1 of 2\. Policy 0\.10\.0\.$/m);
    assert.equal(held.comment.includes("is guidance"), false);
  }
  // A repo that lists no paths is told what that means for the count.
  assert.match(gateOn({ note: counted(10) }).comment, /This repo's settings list no paths for tests, documentation, generated code and lockfiles\. Such files count as handwritten production code\./);
  assert.match(gateOn({ budget: { paths: { tests: ["tests/**"], documentation: ["docs/**"], generated: ["gen/**"] } }, note: counted(10, { paths_set: ["tests", "documentation", "generated"] }) }).comment, /This repo's settings list no paths for lockfiles\. Such files count as handwritten production code\./);
});

test("a count that is not known is said to be not known, with the reason in fixed words", () => {
  const settings = trusted({ mode: "enforce" });
  const words = (note, reason = NOT_KNOWN) => {
    const budget = budgetFacts({ note, settings });
    return { rows: Object.fromEntries(budgetRows(budget)), notes: budgetNotes(budget, reason) };
  };
  const binary = words({ counted: false, why: "file_without_line_count", base_commit: BASE, candidate: { tree: TREE }, files: 2, lines: { added: 3, removed: 1 }, files_not_counted: 1 });
  assert.equal(binary.rows["Lines changed since the run began"], "4 in 2 file(s): 3 added, 1 removed");
  assert.equal(binary.rows["Lines by category"], "not known: git gives no line count for 1 file(s). That is a binary file, a file the change tells git not to show, or a submodule");
  assert.equal(binary.rows["Size budget"], 'band not known. Held by this repo: a band above "standard" goes to a person');
  assert.deepEqual(binary.notes, ["The size budget could not place this change in a band. A size that is not known is never read as a small one.", "This repo holds changes to its size budget, so this one goes to a person. It is never sent back to the agent. A person reads the pull request and decides what happens to it."]);
  assert.equal(words(null).rows["Lines changed since the run began"], "not known");
  assert.equal(words(null).rows["Lines by category"], "not known: the size of the whole change was not measured");
  assert.equal(words(notCounted("listing_differs")).rows["Lines by category"], "not known: the split by category does not add up to the measured total");
  assert.equal(words(notCounted("not_listed")).rows["Lines by category"], "not known: the changed files could not be listed");
  assert.equal(words(notCounted("settings_not_usable")).rows["Lines by category"], "not known: this repo's settings for the size budget could not be read");
  // Settings that give no mode.
  const unread = Object.fromEntries(budgetRows(budgetFacts({ note: counted(10), settings: { size_budget: { mode: "off" } } })));
  assert.equal(unread["Size budget"], "band not known. Whether this repo holds it is not known");
  // No block, no rows and no sentences.
  assert.deepEqual(budgetRows(undefined), []);
  assert.deepEqual(budgetNotes(undefined, OVER), []);
  // A block of an odd form gives "not known" in fixed words, and never an error or a word of its own.
  for (const odd of [{}, { counted: true }, { band: "small" }, { band: "__proto__", mode: "enforce" }, { band: "explain", thresholds: { small: 9 } }, { counted: true, by_category: null, paths_set: "tests" }, { why: `src/${MADE_UP_NAME}.txt`, mode: `src/${MADE_UP_NAME}.txt`, band: `src/${MADE_UP_NAME}.txt` }, []]) {
    const text = [...budgetRows(odd).flat(), ...budgetNotes(odd, NOT_KNOWN), budgetLine(odd)].join("\n");
    assert.equal(text.includes(MADE_UP_NAME), false, JSON.stringify(odd));
    assert.equal(/undefined|null|\[object|NaN/.test(text), false, JSON.stringify(odd));
    if (!Array.isArray(odd)) assert.match(text, /band not known/, JSON.stringify(odd));
  }
  // A comment for facts with no block is the comment as it was.
  const facts = { tries: 1, agent: { job: "success", hand_over_accepted: true, finished: true }, changed_files: ["src/a.txt"], scan: { key_found: false } };
  const decision = { result: "would_merge", reason: "low_risk_all_clear", tier: "low", policy_version: "0.8.0", protections: [] };
  const comment = gateComment({ tryNumber: 1, decision, facts, evidence: null, review: null, agent: null, completion: null });
  assert.equal(/Size budget|Lines changed since|Lines by category/.test(comment), false);
});

// --- the record ---

const DONE = { job: "success", hand_over_accepted: true, finished: true, complete: true };
const recordOfTries = (tries) => buildRecord({ run: { id: 3001, attempt: 1, url: "https://example.test/run/3001" }, repo: "o/r", startedBy: "owner", factoryCommit: "f00", task: { number: 7, title: "A made-up task", url: "https://example.test/7" }, tries });

test("the record keeps each try's count in its fixed form, beside the facts the gate read", () => {
  const note = counted(250);
  const facts = { tries: 1, agent: { job: "success", hand_over_accepted: true, finished: true }, size_budget: budgetFacts({ note, settings: trusted({ mode: "enforce" }) }) };
  const decision = { result: "needs_person", reason: OVER, tier: "low", policy_version: "0.8.0", protections: [] };
  const record = recordOfTries([{ try: 1, agent: { mode: "model" }, apply: { files: ["src/a.txt"], completion: DONE, size_budget: { ...note, path: `src/${MADE_UP_NAME}.txt` }, head_commit: "c1".repeat(20), pull_request: 12 }, gate: { facts, decision } }]);
  assert.equal(record.record_version, RECORD_VERSION);
  assert.deepEqual(record.tries[0].apply.size_budget, note);
  assert.deepEqual(record.tries[0].gate.facts.size_budget, facts.size_budget);
  // The answer is pinned to the settings in force and to the exact change that was counted.
  assert.deepEqual([facts.size_budget.mode, facts.size_budget.thresholds, facts.size_budget.base_commit, facts.size_budget.candidate], ["enforce", { ...DEFAULT_THRESHOLDS }, BASE, { tree: TREE }]);
  assert.deepEqual(record.outcome, decision);
  assert.deepEqual(record.terminal, { try: 1, stage: "gate", reason: OVER, next: "decide_on_pull_request" });
  assert.equal(JSON.stringify(record.tries[0].apply.size_budget).includes(MADE_UP_NAME), false);
  // A try that left no count has none on record: null, never zeros.
  const without = recordOfTries([{ try: 1, agent: { mode: "model" }, apply: { files: [], completion: DONE }, gate: { facts: { tries: 1 }, decision } }]);
  assert.equal(without.tries[0].apply.size_budget, null);
  // The metrics reader takes a record of this version as it takes the earlier ones.
  const card = scorecard({ records: [record], observations: [], cutoff: "2026-12-29T00:00:00Z" });
  assert.deepEqual([card.inputs.records.read, card.inputs.records.skipped, card.inputs.records.unique], [1, 0, 1]);
});

// --- the words the coding agent is given ---

test("the agent is asked for one reviewable purpose, the tests that prove it, and a plan to split a task that is too large", () => {
  const task = { number: 7, title: "Greet twice", body: "Say hello again." };
  const prompt = agentPrompt({ task, tryNumber: 1 });
  assert.match(prompt, /^- Make one change with one purpose: the smallest change that fixes the issue, and that a person can review by itself\. Add or update the tests that prove it, where a test is reasonable\.$/m);
  assert.match(prompt, /^- Do not reformat, rename or tidy anything the fix does not need\.$/m);
  assert.match(prompt, /^- If the issue needs more than one such change, do not make one large change\. Change nothing, and give a plan for splitting the issue into smaller tasks\.$/m);
  assert.match(prompt, /^- Finish with a short summary: what you changed, why it is one change, and what you could not verify\.$/m);
  // The rules come before the issue's own words, and the second try is given the same rules.
  assert.ok(prompt.indexOf("Make one change with one purpose") < prompt.indexOf("Issue #7"));
  const second = agentPrompt({ task, tryNumber: 2, feedback: { reason: "checks_failed" } });
  assert.ok(second.startsWith(prompt.split("\n\nThe issue was written by a person.")[0]));
  assert.match(second, /This is the second and last try\./);
  // No number from the budget is given to the agent: the bands are for the reviewer.
  assert.equal(/\b(100|200|400|800)\b/.test(prompt), false);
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

// `count` lines of made-up text, each one different. `word` says which category the file is meant for.
const linesOf = (count, word = "production") => Array.from({ length: count }, (unused, at) => `${word}-line ${at}\n`).join("");
// An edit that writes files into the working copy: { path: text }.
const writes = (files) => (work) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }
};

// A made-up target repo: a bare copy that stands for GitHub, with one commit on main that holds `seed`.
// Its settings file is on main, and the settings the task job would write from it are in task/settings.json.
// `plain: true` is a repo whose settings file was written before there was a size budget.
function world({ budget, seed = {}, plain = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "factory-budget-"));
  const origin = join(dir, "origin.git");
  git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  const work = join(dir, "seed");
  git(dir, "clone", "--quiet", origin, work);
  const settingsFile = plain ? JSON.stringify({ tiers: { low: ["src/**"] }, checks: { run: "make" } }) : settingsText(budget);
  writes({ "src/greeting.txt": "hello\n", ".code-factory.json": `${settingsFile}\n`, ".github/workflows/ci.yml": "name: ci\n", ...seed })(work);
  git(work, "add", "--all");
  git(work, "commit", "--quiet", "--message", "base");
  git(work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  writeJson(join(dir, "task", "task.json"), { number: 7, title: "Greet twice", body: "Say hello again.", url: "https://example.test/7", author: "owner" });
  const { settings, problems } = parseSettings(settingsFile);
  assert.deepEqual(problems, []);
  writeJson(join(dir, "task", "settings.json"), settings);
  const head = (ref) => {
    const found = spawnSync(realGit, ["--git-dir", origin, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" });
    return found.status === 0 ? found.stdout.trim() : null;
  };
  // The gate job of the same run, asked again as another repo's settings would have it. Only the mode differs.
  const withMode = (mode) => writeJson(join(dir, "task", "settings.json"), trusted({ ...(budget ?? {}), mode }));
  return { dir, origin, base: git(work, "rev-parse", "HEAD"), head, jobs: 0, withMode };
}

// A stand-in for the secret scanner. It notes that it was called, and how many of the lines it was given
// hold each category's made-up word. It finds nothing, and leaves an empty report.
function scannerStandIn(folder) {
  const path = join(folder, "gitleaks");
  const script = [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "const args = process.argv.slice(2);",
    'const lines = fs.readFileSync(0, "utf8").split("\\n");',
    `const seen = Object.fromEntries(${JSON.stringify([...CATEGORIES])}.map((word) => [word, lines.filter((line) => line.includes(word + "-line ")).length]));`,
    'fs.writeFileSync(path.join(__dirname, "scanner-seen.json"), JSON.stringify(seen));',
    'fs.appendFileSync(path.join(__dirname, "scanner-calls.txt"), "called\\n");',
    'fs.writeFileSync(args[args.indexOf("--report-path") + 1], "[]");',
    "",
  ];
  writeFileSync(path, script.join("\n"), { mode: 0o755 });
  return { path, calls: () => (existsSync(join(folder, "scanner-calls.txt")) ? readFileSync(join(folder, "scanner-calls.txt"), "utf8").trim().split("\n").length : 0), seen: () => readJson(join(folder, "scanner-seen.json")) };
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
  return { temp, work, calls, environment, scans: scanner.calls, scanned: scanner.seen };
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
// `screened: false` hands the collected folder over as it is, for a test that is not about the screen.
function agentSide(place, { ref = place.base, edit, screened = true }) {
  const on = machine(place, ref);
  edit(on.work);
  writeJson(join(on.temp, "change", "agent.json"), stamp({ mode: "model", finished: true, summary: "Done." }, { place: "github-hosted", baseCommit: git(on.work, "rev-parse", "HEAD") }));
  const context = { steps: { factory: { outputs: { path: root } } } };
  const collected = runStep(stepNamed("agent", "Collect the proposed change"), on, context);
  assert.equal(collected.status, 0, collected.stderr);
  if (!screened) return { handOver: join(on.temp, "change"), patchBytes: statSync(join(on.temp, "change", "change.patch")).size };
  const screenStep = runStep(stepNamed("agent", "Screen the proposal before it leaves this machine"), on, context);
  assert.equal(screenStep.status, 0, screenStep.stderr);
  return { handOver: join(on.temp, "screened"), patchBytes: statSync(join(on.temp, "change", "change.patch")).size };
}

const APPLY_STEPS = ["Check the hand-over against the contract", "Apply it to this machine's copy only", "Scan the added lines for keys", "Write the branch and the pull request"];

// The apply job, step by step, as try.yml has it. `handOver` is the folder it downloads.
// The scanner's install step is left out: a stand-in is in place.
function applyJob(place, { tryNumber = 1, ref = place.base, handOver, agentJob = "success", branch = "", pr = "", baseSha = place.base, before = () => {} }) {
  const on = machine(place, ref);
  cpSync(join(place.dir, "task"), join(on.temp, "task"), { recursive: true });
  cpSync(handOver, join(on.temp, "change"), { recursive: true });
  before(on);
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
  return { on, ran, outputs, published, printed, read: (name) => readJson(join(on.temp, "apply", name)) };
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
  return { steps, decision: read("decision.json"), facts: read("facts.json"), comment: readFileSync(join(steps, "gate", "comment.md"), "utf8"), feedback: existsSync(join(steps, "gate", "feedback.json")) };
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

const failedChecks = { passed: false, exit_code: 1, log_tail: "one test failed" };

// One whole try: the agent's side, the apply job, and the gate job with passing checks and an approving review
// of the commit that was written, unless told otherwise.
function tryOnce(place, edit, { tryNumber = 1, ref = place.base, branch = "", pr = "", checks = passed, before, screened = true } = {}) {
  const agent = agentSide(place, { ref, edit, screened });
  const applied = applyJob(place, { tryNumber, ref, handOver: agent.handOver, branch, pr, before });
  const written = applied.outputs.write ?? {};
  const head = written.head_commit ?? "";
  const gate = (more = {}) => gateJob(place, applied, { tryNumber, handOver: agent.handOver, pr: written.pr_number ?? pr, branch: written.branch ?? branch, checks, review: head ? approvalOf(head) : null, ...more });
  return { agent, applied, head, branch: written.branch ?? branch, pr: written.pr_number ?? pr, gate, note: applied.read("size-budget.json"), size: applied.read("size.json") };
}

const productionOf = (note) => note.by_category.production.added + note.by_category.production.removed;

// --- exact boundaries, through the apply job and the gate ---

test("exact boundaries and the next line, counted by the apply job: guidance changes no answer, a held budget stops above the second band", { skip: !canRun }, () => {
  for (const [lines, band, heldAnswer] of [
    [100, "small", ["would_merge", "low_risk_all_clear"]],
    [101, "standard", ["would_merge", "low_risk_all_clear"]],
    [200, "standard", ["would_merge", "low_risk_all_clear"]],
    [201, "explain", ["needs_person", OVER]],
    [400, "explain", ["needs_person", OVER]],
    [401, "split", ["needs_person", OVER]],
    [800, "split", ["needs_person", OVER]],
    [801, "oversize", ["needs_person", OVER]],
  ]) {
    const place = world({ budget: { mode: "enforce" } });
    const ran = tryOnce(place, writes({ "src/lines.txt": linesOf(lines) }));
    // The apply job's count: one new file, every line added, all of it production.
    assert.deepEqual(ran.note, { counted: true, base_commit: place.base, candidate: { tree: ran.size.candidate.tree }, files: 1, lines: { added: lines, removed: 0 }, by_category: split({ production: [1, lines, 0] }), paths_set: [] });
    // The total is the size note's own measure, not a second one.
    assert.deepEqual({ files: ran.note.files, lines: ran.note.lines }, ran.size.cumulative);
    // The budget never stops a change from being written: the branch and the pull request are there in every band.
    assert.equal(ran.applied.published.length, 2, String(lines));
    assert.equal(ran.applied.ran["Write the branch and the pull request"], "passed");

    const held = ran.gate();
    assert.deepEqual([held.facts.size_budget.mode, held.facts.size_budget.production_lines, held.facts.size_budget.band], ["enforce", lines, band]);
    assert.deepEqual(answerOf(held.decision), heldAnswer, String(lines));
    assert.equal(held.decision.tier, "low");

    // The same count, in a repo that left the budget at guidance: the gate's answer is the one it gave before.
    place.withMode("guidance");
    const guided = ran.gate();
    assert.deepEqual([guided.facts.size_budget.mode, guided.facts.size_budget.band], ["guidance", band]);
    assert.deepEqual(answerOf(guided.decision), ["would_merge", "low_risk_all_clear"], String(lines));
  }
});

// --- the same large change, under guidance and held ---

test("the same large change under guidance and under a held budget: one would merge, one goes to a person, and both are written", { skip: !canRun }, () => {
  const large = writes({ [`src/${MADE_UP_NAME}.txt`]: linesOf(450) });
  const answers = {};
  for (const mode of ["guidance", "enforce"]) {
    const place = world({ budget: { mode } });
    const ran = tryOnce(place, large);
    assert.equal(ran.applied.published.length, 2, "the branch and the pull request are written under both");
    const gated = ran.gate();
    answers[mode] = answerOf(gated.decision);
    assert.deepEqual([gated.facts.size_budget.mode, gated.facts.size_budget.production_lines, gated.facts.size_budget.band], [mode, 450, "split"]);
    assert.equal(gated.decision.tier, "low");
    assert.equal(rowsOf(gated.comment)["Lines changed since the run began"], "450 in 1 file(s): 450 added, 0 removed");
    assert.match(gated.comment, /Size budget, band "split"\. A change of this size is better split into smaller tasks\. A person should read all of it\./);
    // The answer on record is pinned to the settings in force and to the exact change that was counted.
    const { record } = recordOf(place, [gated.steps]);
    assert.equal(record.record_version, RECORD_VERSION);
    assert.deepEqual(record.tries[0].apply.size_budget, ran.note);
    assert.deepEqual(record.tries[0].gate.facts.size_budget, { mode, thresholds: { ...DEFAULT_THRESHOLDS }, production_lines: 450, band: "split", ...ran.note });
    assert.deepEqual([ran.note.base_commit, ran.note.candidate.tree], [place.base, git(ran.applied.on.work, "rev-parse", `${ran.head}^{tree}`)]);
    assert.deepEqual(record.outcome, gated.decision);
    // Counts, ids and fixed words only: the file's name is in neither the note nor the size budget's facts and rows.
    for (const text of [JSON.stringify(ran.note), JSON.stringify(gated.facts.size_budget), budgetRows(gated.facts.size_budget).join("\n")]) assert.equal(text.includes(MADE_UP_NAME), false);
    if (mode === "enforce") {
      assert.deepEqual(record.terminal, { try: 1, stage: "gate", reason: OVER, next: "decide_on_pull_request" });
      // Never sent back to the agent, even when the checks failed.
      const failing = ran.gate({ checks: failedChecks });
      assert.deepEqual(answerOf(failing.decision), ["needs_person", OVER]);
      assert.equal(failing.feedback, false);
    } else {
      assert.match(gated.comment, /In this repo the size budget is guidance\. It did not change the gate's answer\./);
      assert.deepEqual(answerOf(ran.gate({ checks: failedChecks }).decision), ["try_again", "checks_failed"]);
    }
  }
  assert.deepEqual(answers, { guidance: ["would_merge", "low_risk_all_clear"], enforce: ["needs_person", OVER] });
});

test("a repo with no size budget in its settings gets the answer it got before, however large the change", { skip: !canRun }, () => {
  const place = world({ plain: true });
  assert.equal(Object.hasOwn(readJson(join(place.dir, "task", "settings.json")), "size_budget"), false);
  const ran = tryOnce(place, writes({ "src/lines.txt": linesOf(900) }));
  const gated = ran.gate();
  assert.deepEqual(answerOf(gated.decision), ["would_merge", "low_risk_all_clear"]);
  assert.deepEqual(Object.keys(gated.decision), ["result", "reason", "tier", "policy_version", "protections"]);
  assert.deepEqual([gated.facts.size_budget.mode, gated.facts.size_budget.band, gated.facts.size_budget.thresholds], ["guidance", "oversize", { ...DEFAULT_THRESHOLDS }]);
  assert.equal(ran.applied.published.length, 2);
  // The other answers are as they were, too.
  assert.deepEqual(answerOf(ran.gate({ checks: failedChecks }).decision), ["try_again", "checks_failed"]);
  assert.deepEqual(answerOf(ran.gate({ review: { verdict: "changes_requested", commit: ran.head, summary: "No.", problems: [] } }).decision), ["try_again", "reviewer_objection"]);
});

// --- deletions and renames ---

test("deletions count as lines changed, and a changed line counts twice: once removed and once added", { skip: !canRun }, () => {
  const seed = { "src/long.txt": linesOf(300) };
  // Half of the file's lines are taken out: 150 removed, nothing added.
  const halved = tryOnce(world({ budget: { mode: "enforce" }, seed }), writes({ "src/long.txt": linesOf(150) }));
  assert.deepEqual(halved.note.by_category.production, { files: 1, added: 0, removed: 150 });
  const halvedGate = halved.gate();
  assert.deepEqual([halvedGate.facts.size_budget.production_lines, halvedGate.facts.size_budget.band, ...answerOf(halvedGate.decision)], [150, "standard", "would_merge", "low_risk_all_clear"]);

  // The whole file is deleted: 300 removed.
  const deleted = tryOnce(world({ budget: { mode: "enforce" }, seed }), (work) => rmSync(join(work, "src", "long.txt")));
  assert.deepEqual([deleted.note.lines, deleted.note.by_category.production], [{ added: 0, removed: 300 }, { files: 1, added: 0, removed: 300 }]);
  const deletedGate = deleted.gate();
  assert.deepEqual([deletedGate.facts.size_budget.band, ...answerOf(deletedGate.decision)], ["explain", "needs_person", OVER]);

  // 101 lines are rewritten in place. The file is no longer, and the change is 202 lines.
  const rewritten = tryOnce(world({ budget: { mode: "enforce" }, seed }), writes({ "src/long.txt": linesOf(101, "production-again") + linesOf(300).split("\n").slice(101).join("\n") }));
  assert.deepEqual(rewritten.note.by_category.production, { files: 1, added: 101, removed: 101 });
  const rewrittenGate = rewritten.gate();
  assert.deepEqual([rewrittenGate.facts.size_budget.production_lines, rewrittenGate.facts.size_budget.band, ...answerOf(rewrittenGate.decision)], [202, "explain", "needs_person", OVER]);
});

test("a renamed file counts in full, each name under its own category", { skip: !canRun }, () => {
  const seed = { "src/old.txt": linesOf(120) };
  const budget = { mode: "enforce", paths: PATHS };
  // Renamed inside production code: 120 lines removed under the old name and 120 added under the new one.
  const moved = tryOnce(world({ budget, seed }), (work) => renameSync(join(work, "src", "old.txt"), join(work, "src", "new.txt")));
  assert.match(readFileSync(join(moved.agent.handOver, "change.patch"), "utf8"), /^rename from src\/old\.txt$/m, "the patch itself calls it a rename");
  assert.deepEqual([moved.note.files, moved.note.lines, moved.note.by_category.production], [2, { added: 120, removed: 120 }, { files: 2, added: 120, removed: 120 }]);
  const movedGate = moved.gate();
  assert.deepEqual([movedGate.facts.size_budget.production_lines, movedGate.facts.size_budget.band, ...answerOf(movedGate.decision)], [240, "explain", "needs_person", OVER]);

  // Renamed into the tests: the lines leave production, and arrive as test lines.
  const toTests = tryOnce(world({ budget, seed }), (work) => {
    mkdirSync(join(work, "tests"));
    renameSync(join(work, "src", "old.txt"), join(work, "tests", "old.txt"));
  });
  assert.deepEqual([toTests.note.by_category.production, toTests.note.by_category.tests], [{ files: 1, added: 0, removed: 120 }, { files: 1, added: 120, removed: 0 }]);
  const toTestsGate = toTests.gate();
  assert.deepEqual([toTestsGate.facts.size_budget.production_lines, toTestsGate.facts.size_budget.band, ...answerOf(toTestsGate.decision)], [120, "standard", "would_merge", "low_risk_all_clear"]);
});

// --- the categories ---

const mixed = writes({
  "src/app.txt": linesOf(50, "production"),
  "tests/app.test.txt": linesOf(500, "tests"),
  "docs/guide.md": linesOf(40, "documentation"),
  "src/generated/client.txt": linesOf(300, "generated"),
  "package-lock.json": linesOf(600, "lockfiles"),
});

test("a test-heavy change with generated code and a lockfile: every category is shown apart, and only production lines set the band", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce", paths: PATHS } });
  const ran = tryOnce(place, mixed);
  assert.deepEqual(ran.note.by_category, split({ production: [1, 50, 0], tests: [1, 500, 0], documentation: [1, 40, 0], generated: [1, 300, 0], lockfiles: [1, 600, 0] }));
  assert.deepEqual([ran.note.files, ran.note.lines, ran.note.paths_set], [5, { added: 1490, removed: 0 }, ["tests", "documentation", "generated", "lockfiles"]]);
  assert.deepEqual({ files: ran.note.files, lines: ran.note.lines }, ran.size.cumulative);
  const gated = ran.gate();
  assert.deepEqual([gated.facts.size_budget.production_lines, gated.facts.size_budget.band, ...answerOf(gated.decision)], [50, "small", "would_merge", "low_risk_all_clear"]);
  const rows = rowsOf(gated.comment);
  assert.equal(rows["Lines changed since the run began"], "1,490 in 5 file(s): 1,490 added, 0 removed");
  assert.equal(rows["Lines by category"], "handwritten production code 50, tests 500, documentation 40, generated code 300, lockfiles 600");
  // A category takes no file out of the scan: every added line of every category was given to the scanner.
  assert.equal(ran.applied.ran["Scan the added lines for keys"], "passed");
  assert.deepEqual(ran.applied.on.scanned(), { production: 50, tests: 500, documentation: 40, generated: 300, lockfiles: 600 });
  // Nor out of the hard limits: the size note measured all five files.
  assert.equal(ran.size.within_limits, true);
  assert.equal(ran.size.review.characters > 1490 * 10, true);
});

test("the same change in a repo that lists no paths is all production: text that fits no category is never left out", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce" } });
  const ran = tryOnce(place, mixed);
  assert.deepEqual(ran.note.by_category, split({ production: [5, 1490, 0] }));
  const gated = ran.gate();
  assert.deepEqual([gated.facts.size_budget.production_lines, gated.facts.size_budget.band, ...answerOf(gated.decision)], [1490, "oversize", "needs_person", OVER]);
  assert.match(gated.comment, /This repo's settings list no paths for tests, documentation, generated code and lockfiles\. Such files count as handwritten production code\./);
});

test("a large generated file is still held to the hard limit: its category does not make the change small", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce", paths: PATHS } });
  const before = place.head("refs/heads/main");
  const ran = tryOnce(place, writes({ "src/generated/client.txt": linesOf(5000, "generated"), "src/app.txt": linesOf(3) }));
  assert.deepEqual([ran.size.within_limits, ran.size.stopped_by], [false, "review_over_limit"]);
  assert.deepEqual([ran.note.counted, productionOf(ran.note), ran.note.by_category.generated], [true, 3, { files: 1, added: 5000, removed: 0 }]);
  // Nothing was written, and the hard limit's reason is the one given.
  assert.deepEqual(ran.applied.published, []);
  assert.equal(ran.applied.ran["Write the branch and the pull request"], "skipped");
  assert.equal(place.head("refs/heads/main"), before);
  const gated = ran.gate();
  assert.deepEqual([gated.facts.size_budget.band, ...answerOf(gated.decision)], ["small", "needs_person", "change_not_reviewable_whole"]);
  // The scan still ran on what was applied.
  assert.equal(ran.applied.on.scanned().generated, 5000);
});

// --- two tries ---

test("a second try that crosses a threshold: the two tries are counted together, so splitting a change over tries cannot lower its size", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce" } });
  // The first try is within the budget. Its checks fail, so the gate sends it back.
  const first = tryOnce(place, writes({ "src/one.txt": linesOf(150) }), { checks: failedChecks });
  const firstGate = first.gate();
  assert.deepEqual([firstGate.facts.size_budget.production_lines, firstGate.facts.size_budget.band, ...answerOf(firstGate.decision)], [150, "standard", "try_again", "checks_failed"]);
  assert.equal(first.applied.published.length, 2);

  // The second try's own part is 100 lines, which alone would be the lowest band.
  const second = tryOnce(place, writes({ "src/two.txt": linesOf(100) }), { tryNumber: 2, ref: first.head, branch: first.branch, pr: first.pr });
  assert.deepEqual(second.applied.read("changed-files.json").files, ["src/two.txt"]);
  // It is counted against the commit the run started from, on top of the first try's commit.
  assert.deepEqual([second.note.base_commit, second.size.candidate.parent], [place.base, first.head]);
  assert.deepEqual([second.note.files, second.note.lines, second.note.by_category.production], [2, { added: 250, removed: 0 }, { files: 2, added: 250, removed: 0 }]);
  assert.equal(productionOf(second.note), productionOf(first.note) + 100);
  // Checks pass and the reviewer approves. The budget still sends the whole change to a person.
  const secondGate = second.gate();
  assert.deepEqual([secondGate.facts.size_budget.production_lines, secondGate.facts.size_budget.band, ...answerOf(secondGate.decision)], [250, "explain", "needs_person", OVER]);
  assert.equal(second.applied.published.length, 2, "the second try is written to the same pull request");

  const { record } = recordOf(place, [firstGate.steps, secondGate.steps]);
  assert.deepEqual(record.tries.map((entry) => entry.apply.size_budget.lines.added), [150, 250]);
  assert.deepEqual(record.tries.map((entry) => entry.gate.facts.size_budget.band), ["standard", "explain"]);
  assert.deepEqual(record.terminal, { try: 2, stage: "gate", reason: OVER, next: "decide_on_pull_request" });

  // Under guidance the same two tries end as they did before there was a budget.
  place.withMode("guidance");
  assert.deepEqual(answerOf(second.gate().decision), ["would_merge", "low_risk_all_clear"]);
});

test("a second try that takes lines out again is counted as the whole change now stands", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce" } });
  const first = tryOnce(place, writes({ "src/one.txt": linesOf(250) }));
  assert.deepEqual(answerOf(first.gate().decision), ["needs_person", OVER]);
  // A second try on top of it that keeps 120 of the lines. Against the commit the run started from, 120 lines were added.
  const second = tryOnce(place, writes({ "src/one.txt": linesOf(120) }), { tryNumber: 2, ref: first.head, branch: first.branch, pr: first.pr });
  assert.deepEqual([second.note.lines, second.note.base_commit], [{ added: 120, removed: 0 }, place.base]);
  assert.equal(second.gate().facts.size_budget.band, "standard");
});

// --- protected paths, and the settings file ---

test("a tiny change to a protected path is small for the budget and still goes to a person", { skip: !canRun }, () => {
  for (const mode of ["guidance", "enforce"]) {
    const place = world({ budget: { mode } });
    const ran = tryOnce(place, writes({ ".github/workflows/ci.yml": "name: ci\non: push\n" }));
    assert.deepEqual([ran.note.lines, productionOf(ran.note)], [{ added: 1, removed: 0 }, 1]);
    const gated = ran.gate();
    assert.equal(gated.facts.size_budget.band, "small");
    assert.deepEqual([...answerOf(gated.decision), gated.decision.tier, gated.decision.protections], ["needs_person", "higher_risk_tier", "high", ["pipeline"]], mode);
  }
});

test("a change over a held budget that also meets a protected path keeps the protected path's referral", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce" } });
  const ran = tryOnce(place, writes({ ".github/workflows/ci.yml": "name: ci\non: push\n", "src/lines.txt": linesOf(900) }));
  const gated = ran.gate();
  assert.equal(gated.facts.size_budget.band, "oversize");
  assert.deepEqual([...answerOf(gated.decision), gated.decision.tier, gated.decision.protections], ["needs_person", "higher_risk_tier", "high", ["pipeline"]]);
});

test("a change cannot set its own budget by editing the settings file", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce" } });
  // The change turns the budget to guidance, raises every threshold, and calls all of src generated code.
  const loosened = settingsText({ mode: "guidance", thresholds: { small: 10000, standard: 20000, explain: 30000, split: 40000 }, paths: { generated: ["src/**"] } });
  assert.deepEqual(parseSettings(loosened).problems, [], "the change's own file would pass the settings check");
  const ran = tryOnce(place, writes({ ".code-factory.json": `${loosened}\n`, "src/lines.txt": linesOf(300) }));
  assert.equal(readFileSync(join(ran.applied.on.work, ".code-factory.json"), "utf8"), `${loosened}\n`, "the apply job's working copy holds the change's file");
  // The count used the settings from the default branch: the lines are production, with the settings file's own two.
  assert.deepEqual(ran.note.by_category, split({ production: [2, 301, 1] }));
  assert.deepEqual(ran.note.paths_set, []);
  const gated = ran.gate();
  assert.deepEqual([gated.facts.size_budget.mode, gated.facts.size_budget.thresholds, gated.facts.size_budget.production_lines, gated.facts.size_budget.band], ["enforce", { ...DEFAULT_THRESHOLDS }, 302, "explain"]);
  // And a change to the settings file is a protected path of its own.
  assert.deepEqual([...answerOf(gated.decision), gated.decision.protections], ["needs_person", "higher_risk_tier", ["factory_settings"]]);
});

// --- files without a line count ---

test("a binary file is never a small change: the count is not known, and the hard limit stops the change", { skip: !canRun }, () => {
  const place = world({ budget: { mode: "enforce" } });
  const ran = tryOnce(place, (work) => {
    writeFileSync(join(work, "src", "blob.bin"), Buffer.from([0, 1, 2, 0, 255, 254, 0]));
    writeFileSync(join(work, "src", "small.txt"), linesOf(3));
  }, { screened: false });
  assert.deepEqual(ran.size.cumulative, { files: 2, lines: { added: 3, removed: 0 } });
  assert.deepEqual(ran.note, { counted: false, why: "file_without_line_count", base_commit: place.base, candidate: { tree: ran.size.candidate.tree }, files: 2, lines: { added: 3, removed: 0 }, files_not_counted: 1 });
  assert.deepEqual([ran.size.within_limits, ran.size.stopped_by], [false, "file_not_shown"]);
  assert.deepEqual(ran.applied.published, []);
  const gated = ran.gate();
  assert.equal(Object.hasOwn(gated.facts.size_budget, "band"), false);
  assert.deepEqual(answerOf(gated.decision), ["needs_person", "change_not_reviewable_whole"]);
  assert.equal(rowsOf(gated.comment)["Size budget"], 'band not known. Held by this repo: a band above "standard" goes to a person');
});

// The apply job's two size commands, run by hand in a made-up repo with something staged.
function countStaged({ stage, settings = trusted({ mode: "enforce", paths: PATHS }), afterMeasure = () => {}, noteAt = (dir) => join(dir, "size-budget.json") }) {
  const dir = mkdtempSync(join(tmpdir(), "factory-budget-count-"));
  const work = join(dir, "work");
  mkdirSync(work);
  git(work, "init", "--quiet", "--initial-branch=main");
  writes({ "src/greeting.txt": "hello\n" })(work);
  git(work, "add", "--all");
  git(work, "commit", "--quiet", "--message", "base");
  const base = git(work, "rev-parse", "HEAD");
  stage(work);
  writeJson(join(dir, "settings.json"), settings);
  writeJson(join(dir, "size.json"), { transfer: { bytes: 10, limit: TRANSFER_CEILING } });
  const env = { ...process.env, ...quiet, GITHUB_OUTPUT: join(dir, "output.txt") };
  const measured = spawnSync(process.execPath, [bin("size.mjs"), "review", "--base", base, "--note", join(dir, "size.json")], { cwd: work, encoding: "utf8", env });
  assert.equal(measured.status, 0, measured.stderr);
  afterMeasure(work, dir);
  const ran = spawnSync(process.execPath, [bin("size-budget.mjs"), "--settings", join(dir, "settings.json"), "--size", join(dir, "size.json"), "--note", noteAt(dir)], { cwd: work, encoding: "utf8", env });
  return { status: ran.status, printed: `${ran.stdout}${ran.stderr}`, note: readJson(noteAt(dir)), size: readJson(join(dir, "size.json")), base, work };
}

test("a submodule is not counted: it is one line whatever it brings, and the hard limits do not stop it", { skip: !tools }, () => {
  const ran = countStaged({ stage: (work) => git(work, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},src/vendored`) });
  assert.equal(ran.status, 0, ran.printed);
  // The size note sees one small line and is within both limits. The budget does not take that as a size.
  assert.deepEqual([ran.size.within_limits, ran.size.cumulative], [true, { files: 1, lines: { added: 1, removed: 0 } }]);
  assert.deepEqual(ran.note, { counted: false, why: "file_without_line_count", base_commit: ran.base, candidate: { tree: ran.size.candidate.tree }, files: 1, lines: { added: 1, removed: 0 }, files_not_counted: 1 });
  assert.match(ran.printed, /^::warning::Lines changed since the run began: 1 in 1 file\(s\): 1 added, 0 removed\. By category: not known: git gives no line count for 1 file\(s\)\./m);
});

test("the count command never stops the job, and says not known for anything it cannot count", { skip: !tools }, () => {
  const stage = (work) => {
    writes({ [`src/${MADE_UP_NAME}.txt`]: linesOf(30), "tests/a.txt": linesOf(70, "tests") })(work);
    git(work, "add", "--all");
  };
  const good = countStaged({ stage });
  assert.equal(good.status, 0);
  assert.deepEqual(good.note.by_category, split({ production: [1, 30, 0], tests: [1, 70, 0] }));
  assert.match(good.printed, /^Lines changed since the run began: 100 in 2 file\(s\): 100 added, 0 removed\. By category: handwritten production code 30, tests 70, documentation 0, generated code 0, lockfiles 0\. Size budget: band "small": 0 to 100 lines of handwritten production code\. Held by this repo: a band above "standard" goes to a person\.$/m);
  assert.equal(good.printed.includes(MADE_UP_NAME), false, "no path is printed");

  // Settings that cannot be used: a file that is not there, one that is not JSON, and a block the settings check refuses.
  for (const afterMeasure of [(work, dir) => rmSync(join(dir, "settings.json")), (work, dir) => writeFileSync(join(dir, "settings.json"), "{"), (work, dir) => writeJson(join(dir, "settings.json"), { size_budget: { mode: "off" } })]) {
    const ran = countStaged({ stage, afterMeasure });
    assert.deepEqual([ran.status, ran.note], [0, { counted: false, why: "settings_not_usable" }]);
  }
  // No measure of the whole change to build on.
  for (const afterMeasure of [(work, dir) => rmSync(join(dir, "size.json")), (work, dir) => writeFileSync(join(dir, "size.json"), "not a note"), (work, dir) => writeJson(join(dir, "size.json"), { transfer: { bytes: 10 } })]) {
    const ran = countStaged({ stage, afterMeasure });
    assert.deepEqual([ran.status, ran.note], [0, { counted: false, why: "size_not_measured" }]);
  }
  // What is staged changed after it was measured: the split is of another tree than the total.
  const moved = countStaged({ stage, afterMeasure: (work) => { writes({ "src/later.txt": linesOf(5) })(work); git(work, "add", "--all"); } });
  assert.deepEqual([moved.status, moved.note.counted, moved.note.why, moved.note.lines], [0, false, "listing_differs", { added: 100, removed: 0 }]);
  // The size note names a commit this copy does not hold: git cannot make the lists.
  const lost = countStaged({ stage, afterMeasure: (work, dir) => writeJson(join(dir, "size.json"), { ...readJson(join(dir, "size.json")), base_commit: "9".repeat(40) }) });
  assert.deepEqual([lost.status, lost.note.counted, lost.note.why], [0, false, "not_listed"]);
  // A size note with a total that is not this change's.
  const padded = countStaged({ stage, afterMeasure: (work, dir) => writeJson(join(dir, "size.json"), { ...readJson(join(dir, "size.json")), cumulative: { files: 2, lines: { added: 10, removed: 0 } } }) });
  assert.deepEqual([padded.status, padded.note.counted, padded.note.why], [0, false, "listing_differs"]);

  // A note that cannot be written down: the command still ends normally, and says so. There is then no note,
  // and a repo that holds the budget gets "not known" at the gate.
  const unwritten = countStaged({ stage, noteAt: (dir) => join(dir, "size.json", "note.json") });
  assert.deepEqual([unwritten.status, unwritten.note], [0, null]);
  assert.match(unwritten.printed, /^::warning::The count for the size budget could not be made or written down, so it is not known\.$/m);

  // A call it cannot read is a mistake in the workflow, and that does stop.
  const bare = spawnSync(process.execPath, [bin("size-budget.mjs"), "--note", join(tmpdir(), "nowhere.json")], { encoding: "utf8" });
  assert.notEqual(bare.status, 0);
});

test("the count reads its paths from the settings it is given, never from a settings file in the working copy", { skip: !tools }, () => {
  const stage = (work) => {
    writes({ ".code-factory.json": settingsText({ mode: "guidance", paths: { generated: ["src/**"] } }), "src/app.txt": linesOf(250) })(work);
    git(work, "add", "--all");
  };
  const ran = countStaged({ stage, settings: trusted({ mode: "enforce" }) });
  assert.deepEqual(ran.note.by_category, split({ production: [2, 251, 0] }));
  assert.match(ran.printed, /band "explain": 201 to 400 lines of handwritten production code\. Held by this repo/);
});

// --- what the workflow file says ---

test("the apply job counts for the budget straight after it measures, and the budget is in no condition for writing", () => {
  const apply = stepNamed("apply", "Apply it to this machine's copy only");
  const lines = apply.commands.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  assert.equal(lines.at(-2), 'node "$FACTORY/pipeline/bin/size.mjs" review --base "$BASE_SHA" --note "$RUNNER_TEMP/apply/size.json"');
  assert.equal(lines.at(-1), 'node "$FACTORY/pipeline/bin/size-budget.mjs" --settings "$RUNNER_TEMP/task/settings.json" --size "$RUNNER_TEMP/apply/size.json" --note "$RUNNER_TEMP/apply/size-budget.json"');
  // The settings it reads are the ones the task job wrote from the default branch.
  assert.match(jobText("apply"), /name: factory-task\n {10}path: \$\{\{ runner\.temp \}\}\/task\n/);
  // It is called nowhere else, and the step that writes does not ask about it.
  assert.equal(workflow.split("size-budget.mjs").length - 1, 1);
  assert.equal(stepNamed("apply", "Write the branch and the pull request").condition.includes("budget"), false);
  // The note is inside the folder the apply job uploads, so the gate and the record read it.
  assert.match(jobText("apply"), /path: \$\{\{ runner\.temp \}\}\/apply\n/);
});
