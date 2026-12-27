#!/usr/bin/env node
// Writes the metrics scorecard from local run records and optional observations. See docs/metrics.md.
// Usage: metrics.mjs --records <folder or file> --cutoff <UTC time> --out <folder>
//                    [--observations <file.jsonl>] [--from <UTC time>] [--to <UTC time>] [--policy <folder>]
// It reads local files and nothing else: no network, no GitHub, no model. The input files are only read.
// Nothing in a record is run or fetched. Recorded gate facts go to the local policy as data, on standard input.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readDecision } from "../lib/decision.mjs";
import { fail, options, warn, writeJson, writeText } from "../lib/io.mjs";
import { replayPlan, scorecard, scorecardMarkdown } from "../lib/metrics.mjs";

const given = options(process.argv.slice(2));
for (const name of ["records", "cutoff", "out"]) {
  if (!given[name]) fail(`--${name} is needed. Usage: metrics.mjs --records <folder or file> --cutoff <UTC time> --out <folder>`);
}
if (resolve(given.out) === resolve(given.records)) fail("--out has to be a different folder from --records.");
const policy = given.policy || join(dirname(fileURLToPath(import.meta.url)), "..", "..", "policy");

// A file that is not JSON becomes null. The scorecard counts it as skipped, or as not valid.
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readInputs() {
  const files = statSync(given.records).isDirectory()
    ? readdirSync(given.records).filter((name) => name.endsWith(".json")).sort().map((name) => join(given.records, name))
    : [given.records];
  const lines = given.observations ? readFileSync(given.observations, "utf8").split("\n").filter((line) => line.trim() !== "") : [];
  return { records: files.map((file) => parse(readFileSync(file, "utf8"))), observations: lines.map(parse) };
}

function askPolicy(query, input) {
  const printed = execFileSync(process.env.OPA || "opa", ["eval", "--format=json", "--data", policy, ...(input ? ["--stdin-input"] : []), query], {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return JSON.parse(printed);
}

// Replays recorded gate facts through the local policy files. Only an answer recorded under the local policy's own
// version is replayed. For any other version the scorecard says the policy files are missing: the current policy never stands in.
function replayLocally(records) {
  let version;
  try {
    version = askPolicy("data.factory.gate.policy_version").result[0].expressions[0].value;
  } catch {
    warn("The local policy could not be read with opa, so no recorded answer was replayed.");
    return null;
  }
  const answers = {};
  for (const { key, facts } of replayPlan(records, version)) {
    try {
      answers[key] = readDecision(askPolicy("data.factory.gate.decision", JSON.stringify(facts)));
    } catch {
      answers[key] = null;
    }
  }
  return { policy_version: version, answers };
}

let inputs;
try {
  inputs = readInputs();
} catch (error) {
  fail(`The inputs could not be read: ${error.message}`);
}
let card;
try {
  card = scorecard({ ...inputs, replay: replayLocally(inputs.records), cutoff: given.cutoff, window: { from: given.from || null, to: given.to || null } });
} catch (error) {
  fail(error.message);
}
writeJson(join(given.out, "scorecard.json"), card);
writeText(join(given.out, "scorecard.md"), scorecardMarkdown(card));
const { records, observations } = card.inputs;
console.log(`Wrote scorecard.json and scorecard.md to ${given.out}: ${records.unique} unique workflow attempts, ${observations.used} observations used.`);
