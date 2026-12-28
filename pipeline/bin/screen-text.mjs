#!/usr/bin/env node
// Screens one piece of free text with the secret scanner, on the machine that holds it, before it is
// stored or shown. The rule it serves is in docs/free-text.md.
// Usage:
//   screen-text.mjs review  --scanner <gitleaks> --result <review.json>
//   screen-text.mjs summary --scanner <gitleaks> --agent <agent.json> --out <summary.json>
// review   adds `words` to the review file, and takes the reviewer's words out of it unless the scanner found nothing in them.
// summary  writes what a pull request may show of the agent's summary.
// The check command's output is the third kind of text. The checks job screens it with its own step lines:
// it runs code from the change, and it holds none of the factory's files.
// It ends normally whatever the scanner answers, and sets the output "state": kept, left_out or none.
// No result from the scanner leaves the text out. Nothing here prints the text or the scanner's report.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screenOutcome } from "../lib/early-screen.mjs";
import { LEFT_OUT, reviewWithWords, reviewWords, screenedBlock, summaryOf } from "../lib/free-text.mjs";
import { fail, options, readJson, readText, setOutput, warn, writeJson } from "../lib/io.mjs";

const [what, ...rest] = process.argv.slice(2);
const given = options(rest);
const NEEDS = { review: ["scanner", "result"], summary: ["scanner", "agent", "out"] };
if (!Object.hasOwn(NEEDS, what)) fail('screen-text.mjs needs to be told what to screen: "review" or "summary".');
for (const needed of NEEDS[what]) if (!given[needed]) fail(`screen-text.mjs ${what} needs --${needed}.`);

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// The scanner runs as it does for the early screen (bin/early-screen.mjs): in an empty folder with an
// empty environment, with the same options, so no settings file and no allow comment can switch it off.
// What it prints is thrown away. Its report is read and deleted.
const work = mkdtempSync(join(tmpdir(), "screen-text-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
function scan(text, index) {
  const folder = join(work, `empty-${index}`);
  const report = join(work, `report-${index}.json`);
  mkdirSync(folder);
  const ran = spawnSync(
    given.scanner,
    ["stdin", "--no-banner", "--redact", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path", report],
    { input: Buffer.from(text, "utf8"), cwd: folder, env: {}, stdio: ["pipe", "ignore", "ignore"], timeout: 120_000 },
  );
  const left = readText(report, null);
  rmSync(report, { force: true });
  return { of: "the text", exitCode: ran.error ? null : ran.status, report: left };
}

// The scanner is given the text as it is, and as it will be stored: in a JSON file a line break is
// written as "\n", and a key that starts right after one would be missed.
// Anything unexpected is no result. The error is not printed: a message can repeat the text that caused it.
function screen(kept, stored) {
  try {
    return screenOutcome([kept, JSON.stringify(stored)].map(scan));
  } catch {
    return { result: "unknown", reason: "scanner_failed" };
  }
}

const NONE = { state: "none" };
const SAID = {
  review: {
    kept: "The reviewer's words: the secret scanner found nothing in them, and they are kept in the review file. They are not printed here.",
    leftOut: (why) => `The reviewer's words are left out: ${why}. They are taken out of the review file, so they are not stored, shown or passed on.`,
    none: "The reviewer's words: there were none.",
  },
  summary: {
    kept: "The agent's summary: the secret scanner found nothing in it, and it is kept for the pull request. It is not printed here.",
    leftOut: (why) => `The agent's summary is left out: ${why}. The pull request will not show it.`,
    none: "The agent's summary: there was none.",
  },
};

function review() {
  const result = readJson(given.result);
  if (!isObject(result)) fail("The review file is missing or cannot be read.");
  let block;
  try {
    const words = reviewWords(result);
    block = words === "" ? NONE : screenedBlock(screen(words, result));
  } catch {
    block = screenedBlock(null);
  }
  writeJson(given.result, reviewWithWords(result, block));
  return block;
}

function summary() {
  let block;
  try {
    const found = summaryOf(readJson(given.agent));
    block = found === null ? NONE : screenedBlock(screen(found.whole, found.shown), found.shown);
  } catch {
    block = screenedBlock(null);
  }
  writeJson(given.out, block);
  return block;
}

const block = { review, summary }[what]();
const said = SAID[what];
if (block.state === "kept") console.log(said.kept);
else if (block.state === "left_out") warn(said.leftOut(LEFT_OUT[block.reason]));
else console.log(said.none);
setOutput("state", block.state);
