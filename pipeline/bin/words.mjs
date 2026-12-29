#!/usr/bin/env node
// Prints one piece of text the apply step writes on GitHub.
// Usage: words.mjs <branch|commit-message|pr-title|pr-body> --task <task.json> [--agent <agent.json>] [--try <n>] [--summary <summary.json>]
// --summary is what the apply job's screen wrote about the agent's summary (screen-text.mjs). Without it the summary is not shown.
import { branchName, commitMessage, prBody, prTitle } from "../lib/render.mjs";
import { fail, options, readJson } from "../lib/io.mjs";

const [what, ...rest] = process.argv.slice(2);
const given = options(rest);
const task = readJson(given.task);
if (!task) fail("The task file is missing.");
const agent = readJson(given.agent);
const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;

const text = {
  branch: () => branchName({ issue: task.number, runId: process.env.GITHUB_RUN_ID }),
  "commit-message": () => commitMessage({ task, tryNumber: Number(given.try), agent }),
  "pr-title": () => prTitle(task),
  "pr-body": () => prBody({ task, agent, runUrl, summary: readJson(given.summary) }),
}[what];
if (!text) fail(`Unknown text: ${what}`);
process.stdout.write(text());
