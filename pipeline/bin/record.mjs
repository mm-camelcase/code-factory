#!/usr/bin/env node
// Builds the record of the whole run from what every step left behind.
// Usage: record.mjs --in <dir> --out <dir> --factory-commit <sha or empty>
// <in> holds task/ and, for each try that reached the gate, try-1/ or try-2/ with what its steps left behind.
import { join } from "node:path";
import { buildRecord } from "../lib/record.mjs";
import { closingComment } from "../lib/render.mjs";
import { options, readJson, writeJson, writeText } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const from = (...parts) => readJson(join(given.in, ...parts));
const env = process.env;

const tries = [1, 2].map((number) => {
  const step = (...parts) => from(`try-${number}`, ...parts);
  const files = step("apply", "changed-files.json");
  const written = step("apply", "apply.json");
  const scan = step("apply", "scan.json");
  const decision = step("gate", "decision.json");
  const handOver = step("apply", "hand-over.json");
  const completion = step("apply", "completion.json");
  const size = step("apply", "size.json");
  const sizeBudget = step("apply", "size-budget.json");
  return {
    try: number,
    agent: step("change", "agent.json"),
    apply: files || scan || written || handOver || completion || size || sizeBudget ? { files: files?.files, lines: files?.lines, scan, hand_over: handOver, completion, size, size_budget: sizeBudget, ...written } : null,
    checks: step("checks", "checks.json"),
    architecture: step("checks", "architecture.json"),
    author_test: step("gate", "author-test.json"),
    check_evidence: step("gate", "check-evidence.json"),
    review: step("review", "review.json"),
    gate: decision ? { facts: step("gate", "facts.json"), decision } : null,
  };
});

const record = buildRecord({
  run: {
    id: Number(env.GITHUB_RUN_ID),
    attempt: Number(env.GITHUB_RUN_ATTEMPT),
    url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
  },
  repo: env.GITHUB_REPOSITORY,
  startedBy: env.GITHUB_ACTOR,
  factoryCommit: given["factory-commit"],
  task: from("task", "task.json"),
  tries,
});
writeJson(join(given.out, "record.json"), record);
writeText(join(given.out, "comment.md"), closingComment({ record }));
console.log(record.outcome ? `Recorded: ${record.outcome.result} (${record.outcome.reason}).` : `Recorded: the run reached no answer (${record.terminal.reason}).`);
