#!/usr/bin/env node
// Decides, in the apply job, whether a test the author asked for runs before anything is written.
// Usage: author-test.mjs decide --settings <settings.json> --agent <agent.json> --writable <true|false> --try <n>
//          --base <commit> --base-tree <tree or empty> --start <commit> --tree <tree or empty> --out <author-test.json>
// --settings is the settings file the task job wrote from the default branch. It is the only place the
// switch is read from: nothing here reads a settings file from the working copy, where the change is.
// --writable is "true" only when every condition of the apply job's own write step holds.
// --base is the commit the run started from, --start the commit this try's patch was made against, and
// --tree the tree the apply job staged from the patch.
// With requests switched off it writes nothing and says "due=false": the apply job goes on as it always did.
import { decide } from "../lib/author-test.mjs";
import { fail, options, readJson, setOutput, writeJson } from "../lib/io.mjs";

const [what, ...rest] = process.argv.slice(2);
if (what !== "decide") fail(`Unknown action: ${what}`);
const given = options(rest);
const note = decide({
  settings: readJson(given.settings),
  agent: readJson(given.agent),
  writable: given.writable === "true",
  tryNumber: Number(given.try),
  baseCommit: given.base,
  baseTree: given["base-tree"],
  startCommit: given.start,
  candidateTree: given.tree,
});
if (note) writeJson(given.out, note);
setOutput("due", note?.due === true ? "true" : "false");
setOutput("tree", note?.due === true ? note.candidate_tree : "");
if (!note) console.log("Tests the author asks for are not switched on for this repo. Nothing changes here.");
else if (note.due) console.log("The author asked for the check command. It runs on a separate machine before anything is written.");
else console.log(`No requested test runs on this try: ${note.not_due_because.replaceAll("_", " ")}.`);
