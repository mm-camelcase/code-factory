#!/usr/bin/env node
// Turns the issue, as the GitHub API returned it, into the task. Usage: task.mjs <issue.json> <out.json>
import { shapeTask } from "../lib/task.mjs";
import { fail, readJson, writeJson } from "../lib/io.mjs";

const [source, out] = process.argv.slice(2);
const { task, problem } = shapeTask(readJson(source));
if (problem) fail(`This run cannot start: ${problem}.`);
writeJson(out, task);
console.log(`Task: issue #${task.number}.`);
