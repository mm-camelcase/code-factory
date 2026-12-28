#!/usr/bin/env node
// Splits the lines changed since the run began by category of file, in the apply job, for the size budget.
// What a category is, and what the budget does with the count, is in lib/size-budget.mjs.
//
//   size-budget.mjs --settings <task/settings.json> --size <apply/size.json> --note <apply/size-budget.json>
//     Run inside the working copy, straight after "size.mjs review". It builds on that program's measure:
//     the total, the commit it was measured against and the tree that was measured are read from its note.
//     This program only splits that total, and the split has to add up to it.
//
// The settings are the ones the task job read from the default branch. Nothing is read from a settings
// file in the working copy, so a change cannot set the paths of its own categories.
// This program holds nothing to a limit and never stops the job. When the count cannot be made, the note
// says so with a fixed word, and the count is not known. It is never read as a small one.
// The note holds counts, ids and fixed words. It never holds a path or a line of the change, and nothing
// here prints one.
import { execFileSync } from "node:child_process";
import { fail, options, readJson, warn, writeJson } from "../lib/io.mjs";
import { budgetFacts, budgetLine, budgetNote, effectiveBudget, notCounted } from "../lib/size-budget.mjs";

const given = options(process.argv.slice(2));
if (!given.settings || !given.size || !given.note) fail("size-budget.mjs needs --settings, --size and --note.");

const settings = readJson(given.settings);
try {
  const note = counted();
  writeJson(given.note, note);
  const line = budgetLine(budgetFacts({ note, settings }));
  if (note.counted) console.log(line);
  else warn(line);
} catch {
  // The job goes on to its scan. With no note, a repo that holds the budget gets "not known" at the gate.
  warn("The count for the size budget could not be made or written down, so it is not known.");
}

function counted() {
  const budget = effectiveBudget(settings);
  if (!budget.usable) return notCounted("settings_not_usable");
  const size = readJson(given.size);
  const base = size?.base_commit;
  // No measure of the whole change: there is nothing to split, and git is not asked.
  if (!/^[0-9a-f]{40}$/.test(base ?? "")) return budgetNote({ size, paths: budget.paths });
  try {
    const git = (...args) => execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");
    // The same change "size.mjs review" measured, listed path by path. "-z": git writes each path as it is.
    // "--no-renames": a renamed file counts in full, as it does in the total. "--ignore-submodules=none":
    // a setting the change brings with it cannot hide a submodule from this list.
    // "--" after the commit: a file named like the commit must not confuse git.
    const list = (form) => git("diff", "--cached", form, "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none", base, "--");
    return budgetNote({ size, tree: git("write-tree").trim(), numstat: list("--numstat"), raw: list("--raw"), paths: budget.paths });
  } catch {
    return budgetNote({ size, tree: size?.candidate?.tree, paths: budget.paths });
  }
}
