#!/usr/bin/env node
// Before the first try, and so before any model is called: decides whether an earlier run left a pull request
// open for this issue. It calls nothing. The workflow step lists the open pull requests, and this reads the file.
// Usage: duplicate.mjs --pulls <file> --lookup-exit <code> --task <task.json> --base <branch>
//          --rehearsal <name or empty> --out <dir>
// <file> is what `gh api --paginate --slurp` printed: every page of open pull requests into <branch>, each page a list.
// --lookup-exit is how that command ended. Anything but "0" means the list cannot be trusted.
// It writes into <dir>:
//   start.json                the decision: the answer, the reason and the earlier pull requests
//   start-observation.jsonl   one line for the metrics reader, when the check decided (docs/metrics.md)
//   start-comment.md          what the issue is told, when the run must not go on
// The output "start" is "go", "duplicate" or "inconclusive". Only "go" lets the first try run.
import { join } from "node:path";
import { utcTime } from "../lib/checks.mjs";
import { findEarlierWork, startObservation, STARTS } from "../lib/duplicate.mjs";
import { fail, options, readJson, readText, setOutput, warn, writeJson, writeText } from "../lib/io.mjs";
import { startComment } from "../lib/render.mjs";
import { plain } from "../lib/text.mjs";

const given = options(process.argv.slice(2));
const env = process.env;
const task = readJson(given.task);
if (!task) fail("The task file is missing.");

// A whole number written in digits, or NaN. An empty or odd value is not turned into a number.
const whole = (text) => (/^[1-9]\d*$/.test(text ?? "") ? Number(text) : NaN);
// The list as it was printed. A file that is missing, empty or cut short is not a list.
function listedPages(path) {
  try {
    return JSON.parse(readText(path, ""));
  } catch {
    return undefined;
  }
}

const repo = env.GITHUB_REPOSITORY ?? "";
const issue = task.number;
const run = { id: whole(env.GITHUB_RUN_ID), attempt: whole(env.GITHUB_RUN_ATTEMPT) };
const rehearsal = (given.rehearsal ?? "") !== "";
const decision = findEarlierWork({ repo, issue, base: given.base, runId: run.id, lookup: { ok: given["lookup-exit"] === "0", pages: listedPages(given.pulls) } });
const start = STARTS[decision.result];
const decidedAt = utcTime(new Date().toISOString());
const observation = startObservation({ decision, repo, issue, run, rehearsal, at: decidedAt });

const page = (number) => `${env.GITHUB_SERVER_URL}/${repo}/pull/${number}`;
writeJson(join(given.out, "start.json"), {
  start,
  result: decision.result,
  reason: decision.reason,
  repo,
  issue,
  base: given.base ?? null,
  run: { id: Number.isNaN(run.id) ? null : run.id, attempt: Number.isNaN(run.attempt) ? null : run.attempt },
  rehearsal,
  pull_requests: decision.pull_requests.map((one) => ({ ...one, url: page(one.number) })),
  own_pull_requests: decision.own_pull_requests,
  listed: decision.listed,
  decided_at: decidedAt,
});
if (observation) writeText(join(given.out, "start-observation.jsonl"), `${JSON.stringify(observation)}\n`);
if (start !== "go") {
  const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  writeText(join(given.out, "start-comment.md"), startComment({ decision, issue, runUrl, rehearsal, observation }));
}
setOutput("start", start);

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const numbers = decision.pull_requests.map((one) => `#${one.number}`).join(", ");
if (start === "go") {
  const { pages, pull_requests: read } = decision.listed;
  console.log(`No pull request from an earlier run is open for issue #${issue} (${count(read, "open pull request")} read, on ${count(pages, "page")}).`);
} else if (start === "duplicate") {
  const many = decision.pull_requests.length > 1;
  warn(`This start is skipped: pull request${many ? "s" : ""} ${numbers} from ${many ? "earlier runs are" : "an earlier run is"} still open for issue #${issue}. No model will be called.`);
} else {
  warn(`This start is stopped: the check for an earlier run's pull request could not tell (${plain(decision.reason)})${numbers ? `, see ${numbers}` : ""}. No model will be called, and a person decides.`);
}
