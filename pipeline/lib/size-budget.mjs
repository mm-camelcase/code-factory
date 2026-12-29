// A size budget for a change: how many lines changed since the run began, split by the categories of
// file the target repo's settings name, and the band the handwritten production lines fall in.
// It sits next to the two hard limits in lib/size.mjs and moves neither. It builds on that file's
// measure of the whole change: the total here is that measure, and the split has to add up to it.
//
// By default it is guidance. The numbers are shown to the reviewer and change no answer.
// A repo may ask for the budget to be held ("enforce"). The policy then sends a change above the
// "standard" band to a person. Nothing here stops a change from being written.
//
// What is counted: lines added plus lines removed, from the commit the run started from to the whole
// candidate. On a second try that is both tries together, so a change cannot look smaller by being
// made in two parts. A renamed file counts in full: removed under the old name, added under the new.
//
// The categories: handwritten production code, tests, documentation, generated code and lockfiles.
// Which path is which comes from the settings, which are read from the base commit and never from
// the change. A path on no list counts as production. So does a path on the lists of two categories.
// A category is only for this count. Every file is still scanned for keys, and still held to the
// hard limits and the risk tiers, whatever its category.
//
// A count that is not complete is not known. It is never read as a small one.
// The note holds counts, ids and fixed words. It never holds a path or a line of the change.

export const BUDGET_MODES = Object.freeze(["guidance", "enforce"]);

// From the fewest handwritten production lines to the most.
export const BANDS = Object.freeze(["small", "standard", "explain", "split", "oversize"]);

// The most handwritten production lines in each band but the last. Local starting values: no outside
// source gives these numbers. A repo may set its own.
export const DEFAULT_THRESHOLDS = Object.freeze({ small: 100, standard: 200, explain: 400, split: 800 });

export const CATEGORIES = Object.freeze(["production", "tests", "documentation", "generated", "lockfiles"]);

// The categories a repo lists paths for. Production is every path that is left.
export const LISTED_CATEGORIES = Object.freeze(CATEGORIES.slice(1));

// Why the lines could not be split by category. Fixed words.
//   settings_not_usable      the settings could not be read, so the paths of each category are not known
//   size_not_measured        the apply job's size note holds no measure of the whole change
//   not_listed               git's list of the changed files could not be made, or could not be read
//   file_without_line_count  git gives no line count for a file: a binary file, a file the change tells
//                            git not to show, or a submodule, which is one line whatever changed inside it
//   listing_differs          the split does not add up to the size note's total, or is of another tree
export const NOT_COUNTED = Object.freeze(["settings_not_usable", "size_not_measured", "not_listed", "file_without_line_count", "listing_differs"]);

const THRESHOLD_NAMES = Object.freeze(Object.keys(DEFAULT_THRESHOLDS));
const BUDGET_KEYS = new Set(["mode", "thresholds", "paths"]);
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SUBMODULE = "160000";

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// --- the settings ---

// Checks the optional "size_budget" block of a settings file. Adds a sentence to `problems` for each
// thing that is wrong. A settings file with a problem is refused before the author starts.
export function checkSizeBudget(block, problems) {
  if (!isObject(block)) {
    problems.push('"size_budget", when it is set, must be an object');
    return;
  }
  for (const key of Object.keys(block)) {
    if (!BUDGET_KEYS.has(key)) problems.push(`unknown key "size_budget.${key}"`);
  }
  if (block.mode !== undefined && !BUDGET_MODES.includes(block.mode)) problems.push('"size_budget.mode" must be "guidance" or "enforce"');
  if (block.thresholds !== undefined && !thresholdsAreSound(block.thresholds)) {
    problems.push('"size_budget.thresholds" must hold four whole numbers that strictly increase: "small", "standard", "explain" and "split"');
  }
  if (block.paths !== undefined) checkPaths(block.paths, problems);
}

// All four, and nothing else. Whole numbers of zero or more, each larger than the one before.
function thresholdsAreSound(thresholds) {
  if (!isObject(thresholds) || Object.keys(thresholds).length !== THRESHOLD_NAMES.length) return false;
  const numbers = THRESHOLD_NAMES.map((name) => thresholds[name]);
  return numbers.every((number, index) => isCount(number) && (index === 0 || number > numbers[index - 1]));
}

function checkPaths(paths, problems) {
  if (!isObject(paths)) {
    problems.push('"size_budget.paths", when it is set, must be an object');
    return;
  }
  for (const [name, patterns] of Object.entries(paths)) {
    if (name === "production") {
      problems.push('"size_budget.paths.production" cannot be set: production is every path on no other list');
    } else if (!LISTED_CATEGORIES.includes(name)) {
      problems.push(`unknown key "size_budget.paths.${name}"`);
    } else if (!Array.isArray(patterns) || patterns.length === 0) {
      problems.push(`"size_budget.paths.${name}", when it is set, must be a list with at least one path pattern`);
    } else {
      for (const pattern of patterns) {
        const wrong = patternProblem(pattern);
        if (wrong) problems.push(`a pattern in "size_budget.paths.${name}" ${wrong}${typeof pattern === "string" ? `: "${pattern}"` : ""}`);
      }
    }
  }
}

// What is wrong with one pattern, or null. The first two checks are the ones the other path lists
// in the settings get. The last is this file's own: see matchesPattern.
function patternProblem(pattern) {
  if (typeof pattern !== "string" || pattern.trim() === "") return "is empty";
  if (pattern.includes("\\") || pattern.startsWith("/") || pattern.includes("..")) return "must be a plain path inside the repo";
  if (pattern !== pattern.trim() || pattern.startsWith("./") || pattern.endsWith("/")) return "can match no file";
  if (/[[\]{}?]/.test(pattern) || pattern.includes("***")) return 'may use only "*" and "**" as wildcards';
  return null;
}

// The block as it is kept in the settings the task job writes: only what the file set, copied.
// Call it only for a block that passed checkSizeBudget.
export function keptSizeBudget(block) {
  const kept = {};
  if (block.mode !== undefined) kept.mode = block.mode;
  if (block.thresholds !== undefined) kept.thresholds = Object.fromEntries(THRESHOLD_NAMES.map((name) => [name, block.thresholds[name]]));
  if (block.paths !== undefined) kept.paths = Object.fromEntries(LISTED_CATEGORIES.filter((name) => block.paths[name] !== undefined).map((name) => [name, [...block.paths[name]]]));
  return kept;
}

// The budget in force for a repo, with the starting values filled in. `settings` are the settings as
// the task job wrote them. `set` says whether they hold a block at all.
// Without a block: guidance, the starting thresholds, and no path lists, so every line is production.
// Settings that cannot be read, or a block that does not pass its check, are not usable: nothing is
// filled in for them, and what follows from them is not known.
export function effectiveBudget(settings) {
  if (!isObject(settings)) return { usable: false, set: false };
  const block = settings.size_budget;
  if (block === undefined) return { usable: true, set: false, mode: "guidance", thresholds: { ...DEFAULT_THRESHOLDS }, paths: {} };
  const problems = [];
  checkSizeBudget(block, problems);
  if (problems.length > 0) return { usable: false, set: true };
  const kept = keptSizeBudget(block);
  return { usable: true, set: true, mode: kept.mode ?? "guidance", thresholds: kept.thresholds ?? { ...DEFAULT_THRESHOLDS }, paths: kept.paths ?? {} };
}

// --- which category a path is ---

// Whether a path fits a pattern. A pattern is matched against the whole path from the top of the
// repo, in the same letters and capitals. "*" is any run of letters inside one folder name, and "**"
// is any run of letters across folders. Everything else stands for itself.
// That is the part of the policy's own pattern language (glob.match, split at "/") that the
// settings check lets through here, so a pattern means the same in this count as in the risk tiers.
// The other wildcards of that language are refused by the settings check. One of them, "?", does not
// answer there for a letter outside plain English as it would here, so it is not offered.
export function matchesPattern(pattern, path) {
  let source = "";
  for (let at = 0; at < pattern.length; at += 1) {
    const letter = pattern[at];
    if (letter === "*" && pattern[at + 1] === "*") {
      source += "[\\s\\S]*";
      at += 1;
    } else if (letter === "*") {
      source += "[^/]*";
    } else {
      source += letter.replace(/[\\^$.*+?()[\]{}|/]/, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, "u").test(path);
}

// A path on the lists of exactly one category is in that category. A path on no list is production,
// and so is a path on the lists of two: what is not certain counts as handwritten production code.
export function categoryOf(path, paths) {
  const found = LISTED_CATEGORIES.filter((name) => Array.isArray(paths?.[name]) && paths[name].some((pattern) => matchesPattern(pattern, path)));
  return found.length === 1 ? found[0] : "production";
}

// --- the count ---

// One entry for each changed path, from two lists git gives of the same change:
//   `git diff --cached --numstat -z --no-renames <base>`   "<added>\t<removed>\t<path>", then a NUL
//   `git diff --cached --raw -z --no-renames <base>`       ":<old mode> <new mode> <old id> <new id> <status>",
//                                                          a NUL, the path, a NUL
// `counted` is false for a file git gives no line count for, and for a submodule.
// Null when a list is not there or cannot be read, or the two do not name the same paths.
export function listedFiles(numstat, raw) {
  if (typeof numstat !== "string" || typeof raw !== "string") return null;
  const modes = new Map();
  const fields = raw.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) return null;
  for (let at = 0; at < fields.length; at += 2) {
    const [oldMode, newMode] = fields[at].slice(1).split(" ");
    const path = fields[at + 1];
    if (!fields[at].startsWith(":") || newMode === undefined || path === "" || modes.has(path)) return null;
    modes.set(path, [oldMode, newMode]);
  }
  const entries = numstat.split("\0");
  if (entries.pop() !== "") return null;
  const files = [];
  for (const entry of entries) {
    const [plus, minus, ...rest] = entry.split("\t");
    const path = rest.join("\t");
    if (path === "" || !modes.has(path)) return null;
    const hasLines = /^[0-9]+$/.test(plus) && /^[0-9]+$/.test(minus);
    const counted = hasLines && !modes.get(path).includes(SUBMODULE);
    files.push({ path, added: counted ? Number(plus) : 0, removed: counted ? Number(minus) : 0, counted });
    modes.delete(path);
  }
  return modes.size === 0 ? files : null;
}

// Whether the apply job's size note holds a measure of the whole change to build on.
function measuredWhole(size) {
  return OBJECT_ID.test(size?.base_commit ?? "") && OBJECT_ID.test(size?.candidate?.tree ?? "") && isCount(size?.cumulative?.files) && isCount(size?.cumulative?.lines?.added) && isCount(size?.cumulative?.lines?.removed);
}

// The apply job's note. `size` is its note on the size of the change, from lib/size.mjs: the total here
// is that note's own, with the commit it was measured against and the tree that was measured.
// `tree` is the tree the two lists were made from, and `numstat` and `raw` are those lists.
// `paths` are the path lists of each category, from the settings.
export function budgetNote({ size, tree, numstat, raw, paths }) {
  if (!measuredWhole(size)) return { counted: false, why: "size_not_measured" };
  const total = { base_commit: size.base_commit, candidate: { tree: size.candidate.tree }, files: size.cumulative.files, lines: { added: size.cumulative.lines.added, removed: size.cumulative.lines.removed } };
  if (tree !== size.candidate.tree) return { counted: false, why: "listing_differs", ...total };
  const files = listedFiles(numstat, raw);
  if (!files) return { counted: false, why: "not_listed", ...total };
  const withoutCount = files.filter((file) => !file.counted).length;
  if (withoutCount > 0) return { counted: false, why: "file_without_line_count", ...total, files_not_counted: withoutCount };
  const split = Object.fromEntries(CATEGORIES.map((name) => [name, { files: 0, added: 0, removed: 0 }]));
  for (const file of files) {
    const into = split[categoryOf(file.path, paths)];
    into.files += 1;
    into.added += file.added;
    into.removed += file.removed;
  }
  const pathsSet = LISTED_CATEGORIES.filter((name) => Array.isArray(paths?.[name]) && paths[name].length > 0);
  return shapeBudgetNote({ counted: true, ...total, by_category: split, paths_set: pathsSet });
}

// A note for a count that was not made, with one of the fixed words.
export function notCounted(why) {
  return shapeBudgetNote({ counted: false, why });
}

// The note in its fixed form. Used for the note itself, for the facts the gate reads and for the record.
// `counted` is worked out again: it is true only when every part is there and the split adds up to the
// total, so a note cannot claim a count it does not hold. Only counts, ids and fixed words are kept.
//   base_commit   the commit the run started from. Every number is measured against it
//   candidate     the tree that was counted
//   files, lines  the whole change: files that differ, and lines added and removed, as git counts them
//   by_category   the same, split: for each category its files, and its lines added and removed
//   paths_set     the categories this repo's settings list paths for
//   why           only when it was not counted: one of NOT_COUNTED
export function shapeBudgetNote(note) {
  const given = isObject(note) ? note : {};
  const kept = {};
  if (OBJECT_ID.test(given.base_commit ?? "")) kept.base_commit = given.base_commit;
  if (OBJECT_ID.test(given.candidate?.tree ?? "")) kept.candidate = { tree: given.candidate.tree };
  if (isCount(given.files)) kept.files = given.files;
  if (isCount(given.lines?.added) && isCount(given.lines?.removed)) kept.lines = { added: given.lines.added, removed: given.lines.removed };
  if (given.counted === true) {
    const split = splitOf(given.by_category);
    const whole = Object.keys(kept).length === 4 && split !== null && addsUp(kept, split);
    if (whole) return { counted: true, ...kept, by_category: split, paths_set: LISTED_CATEGORIES.filter((name) => Array.isArray(given.paths_set) && given.paths_set.includes(name)) };
    return { counted: false, why: "listing_differs", ...kept };
  }
  const shaped = { counted: false, why: NOT_COUNTED.includes(given.why) ? given.why : "not_listed", ...kept };
  if (isCount(given.files_not_counted)) shaped.files_not_counted = given.files_not_counted;
  return shaped;
}

// The split in its fixed form: all five categories, each with three counts. Null when one is missing.
function splitOf(given) {
  if (!isObject(given)) return null;
  const split = {};
  for (const name of CATEGORIES) {
    const one = given[name];
    if (!isCount(one?.files) || !isCount(one?.added) || !isCount(one?.removed)) return null;
    split[name] = { files: one.files, added: one.added, removed: one.removed };
  }
  return split;
}

function addsUp(total, split) {
  const sum = (field) => CATEGORIES.reduce((so_far, name) => so_far + split[name][field], 0);
  return sum("files") === total.files && sum("added") === total.lines.added && sum("removed") === total.lines.removed;
}

// --- the band ---

// The band a count of handwritten production lines falls in. A count exactly at a threshold is in the
// lower band. Null when the count or the thresholds are not known.
export function bandOf(lines, thresholds) {
  if (!isCount(lines) || !thresholdsAreSound(thresholds)) return null;
  return THRESHOLD_NAMES.find((name) => lines <= thresholds[name]) ?? "oversize";
}

// --- what the gate reads ---

// The `size_budget` block of the gate's facts. The record keeps it with the gate's answer, so an answer
// can be traced to the settings in force and to the exact change that was counted.
// `note` is the apply job's note as it was read: undefined or null when that job left none.
// `settings` are the target repo's settings, as the gate job read them for itself.
//   mode, thresholds   the budget in force. Left out when the settings cannot be used
//   production_lines   handwritten production lines added plus removed. Left out when not counted
//   band               read from those lines and the thresholds, here, every time. Left out when not known
//   ...                the note, in its fixed form
// With no note, and settings that do not ask for the budget to be held, there is no block at all.
// The policy answers such facts as it did before there was a budget.
export function budgetFacts({ note, settings }) {
  const budget = effectiveBudget(settings);
  const noted = note !== undefined && note !== null;
  if (!noted && !(budget.set && !(budget.usable && budget.mode === "guidance"))) return null;
  const counted = noted ? shapeBudgetNote(note) : notCounted("size_not_measured");
  const facts = {};
  if (budget.usable) {
    facts.mode = budget.mode;
    facts.thresholds = { ...budget.thresholds };
    if (counted.counted) {
      facts.production_lines = counted.by_category.production.added + counted.by_category.production.removed;
      const band = bandOf(facts.production_lines, budget.thresholds);
      if (band) facts.band = band;
    }
  }
  return { ...facts, ...counted };
}

// --- the words ---

const count = (number) => (Number.isSafeInteger(number) ? String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "an unknown number of");

const CATEGORY_WORDS = { production: "handwritten production code", tests: "tests", documentation: "documentation", generated: "generated code", lockfiles: "lockfiles" };

const WHY_WORDS = {
  settings_not_usable: () => "this repo's settings for the size budget could not be read",
  size_not_measured: () => "the size of the whole change was not measured",
  not_listed: () => "the changed files could not be listed",
  file_without_line_count: (budget) => `git gives no line count for ${count(budget.files_not_counted)} file(s). That is a binary file, a file the change tells git not to show, or a submodule`,
  listing_differs: () => "the split by category does not add up to the measured total",
};

// What each band asks of a person. The same words under guidance and when the budget is held.
const BAND_ADVICE = {
  explain: "A change of this size should say why it belongs together as one change. Where the pull request shows the author's summary, look for the reason there. Nothing has checked what it says.",
  split: "A change of this size is better split into smaller tasks. A person should read all of it.",
  oversize: "This is more than one reviewable change. Split the task into smaller ones before anything is merged.",
};

// "0 to 100", "101 to 200", "801 or more"
function rangeOf(band, thresholds) {
  const at = BANDS.indexOf(band);
  const from = at === 0 ? 0 : thresholds[BANDS[at - 1]] + 1;
  if (band === "oversize") return `${count(from)} or more`;
  return from === thresholds[band] ? count(from) : `${count(from)} to ${count(thresholds[band])}`;
}

const listOf = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

// The band a block of the gate's facts gives, or null. It is read only with thresholds that can place it.
function bandIn(budget) {
  return BANDS.includes(budget.band) && thresholdsAreSound(budget.thresholds) ? budget.band : null;
}

// The rows the gate's comment gives the size budget. `budget` is the block from the gate's facts.
// The counts are read through the note's fixed form, so a block of an odd form gives "not known" and no error.
// Counts and fixed words only: never a path, and never a line of the change.
export function budgetRows(budget) {
  if (!isObject(budget)) return [];
  const note = shapeBudgetNote(budget);
  const total = note.lines && isCount(note.files) ? `${count(note.lines.added + note.lines.removed)} in ${count(note.files)} file(s): ${count(note.lines.added)} added, ${count(note.lines.removed)} removed` : "not known";
  const split = note.counted ? CATEGORIES.map((name) => `${CATEGORY_WORDS[name]} ${count(note.by_category[name].added + note.by_category[name].removed)}`).join(", ") : `not known: ${WHY_WORDS[note.why](note)}`;
  const band = bandIn(budget) ? `band "${budget.band}": ${rangeOf(budget.band, budget.thresholds)} lines of handwritten production code` : "band not known";
  const held = budget.mode === "guidance" ? "Guidance only" : budget.mode === "enforce" ? 'Held by this repo: a band above "standard" goes to a person' : "Whether this repo holds it is not known";
  return [
    ["Lines changed since the run began", total],
    ["Lines by category", split],
    ["Size budget", `${band}. ${held}`],
  ];
}

// The sentences under the facts, for a band that asks something of a person, a band that is not known,
// and categories this repo lists no paths for. `reason` is the reason the gate gave for its answer.
export function budgetNotes(budget, reason) {
  if (!isObject(budget)) return [];
  const note = shapeBudgetNote(budget);
  const band = bandIn(budget);
  const notes = [];
  if (band && Object.hasOwn(BAND_ADVICE, band)) notes.push(`Size budget, band "${band}". ${BAND_ADVICE[band]}`);
  if (!band) notes.push("The size budget could not place this change in a band. A size that is not known is never read as a small one.");
  if (reason === "over_size_budget" || reason === "size_budget_not_known") {
    notes.push("This repo holds changes to its size budget, so this one goes to a person. It is never sent back to the agent. A person reads the pull request and decides what happens to it.");
  } else if (budget.mode === "guidance" && !["small", "standard"].includes(band)) {
    notes.push("In this repo the size budget is guidance. It did not change the gate's answer.");
  }
  if (note.counted) {
    const unlisted = LISTED_CATEGORIES.filter((name) => !note.paths_set.includes(name));
    if (unlisted.length > 0) notes.push(`This repo's settings list no paths for ${listOf(unlisted.map((name) => CATEGORY_WORDS[name]))}. Such files count as handwritten production code.`);
  }
  return notes;
}

// One line for the apply job's log.
export function budgetLine(budget) {
  if (!isObject(budget)) return "The size budget was not worked out.";
  const rows = Object.fromEntries(budgetRows(budget));
  return `Lines changed since the run began: ${rows["Lines changed since the run began"]}. By category: ${rows["Lines by category"]}. Size budget: ${rows["Size budget"]}.`;
}
