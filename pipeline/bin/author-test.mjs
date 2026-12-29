#!/usr/bin/env node
// Decides, in the apply job, whether a test the author asked for runs before anything is written.
// Usage: author-test.mjs decide --settings <settings.json> --agent <agent.json> --task <task.json> --writable <true|false>
//          --try <n> --base <commit> --base-tree <tree or empty> --start <commit> --tree <tree or empty> --out <author-test.json>
// --settings is the settings file the task job wrote from the default branch. It is the only place the
// switch is read from: nothing here reads a settings file from the working copy, where the change is.
// --writable is "true" only when every condition of the apply job's own write step holds.
// --base is the commit the run started from, --start the commit this try's patch was made against, and
// --tree the tree the apply job staged from the patch.
// With requests switched off it writes nothing and says "due=false": the apply job goes on as it always did.
// When a test is due it also gives the sha256 digests of the task file and of the agent's result file, as this job
// read them. The publish job fetches both again after code from the change has run on the test machine, and holds
// them to these digests before it reads either. --task is read for its digest only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { decide } from "../lib/author-test.mjs";
import { fail, options, readJson, setOutput, writeJson } from "../lib/io.mjs";

// A file's bytes as this job has them. Nothing when it is not there.
function bytesOf(path) {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}
// What those same bytes say, read the way every other entry point reads a file: nothing when they are not JSON.
function jsonOf(bytes) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
}
const digestOf = (bytes) => (bytes === null ? "" : createHash("sha256").update(bytes).digest("hex"));

const [what, ...rest] = process.argv.slice(2);
if (what !== "decide") fail(`Unknown action: ${what}`);
const given = options(rest);
const [task, agent] = [bytesOf(given.task), bytesOf(given.agent)];
const note = decide({
  settings: readJson(given.settings),
  agent: jsonOf(agent),
  writable: given.writable === "true",
  tryNumber: Number(given.try),
  baseCommit: given.base,
  baseTree: given["base-tree"],
  startCommit: given.start,
  candidateTree: given.tree,
});
if (note) writeJson(given.out, note);
const due = note?.due === true;
setOutput("due", due ? "true" : "false");
setOutput("tree", due ? note.candidate_tree : "");
setOutput("task_sha256", due ? digestOf(task) : "");
setOutput("agent_sha256", due ? digestOf(agent) : "");
if (!note) console.log("Tests the author asks for are not switched on for this repo. Nothing changes here.");
else if (note.due) console.log("The author asked for the check command. It runs on a separate machine before anything is written.");
else console.log(`No requested test runs on this try: ${note.not_due_because.replaceAll("_", " ")}.`);
