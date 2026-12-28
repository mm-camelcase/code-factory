#!/usr/bin/env node
// The early screen. Runs on the agent's machine, after the proposal is collected and before anything is uploaded.
// First it counts the bytes of the patch. A patch over the transfer ceiling (lib/size.mjs) is not read,
// not scanned and not uploaded: one short result file takes its place.
// Otherwise it gives the secret scanner each file of the hand-over, then fills a new folder with what may be uploaded:
// both files as they are when nothing was found, or one short result file when a key was found or
// the scanner gave no result.
// Usage: early-screen.mjs --scanner <gitleaks> --in <folder with change.patch and agent.json> --out <new folder to upload>
// It ends normally in all four cases and sets the output "result": clean, key_found, unknown or too_large.
// Nothing here prints what a file holds. The scanner's reports are read and deleted, and never go into <out>.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { partsToScreen, refusedTransfer, screenOutcome, shortResult } from "../lib/early-screen.mjs";
import { fail, options, readJson, readText, setOutput, warn, writeJson } from "../lib/io.mjs";
import { overCeiling, TRANSFER_CEILING } from "../lib/size.mjs";

const given = options(process.argv.slice(2));
for (const needed of ["scanner", "in", "out"]) if (!given[needed]) fail(`early-screen.mjs needs --${needed}.`);
if (existsSync(given.out) && readdirSync(given.out).length > 0) fail("The folder to upload already holds something. The screen fills a new folder only.");

// The transfer ceiling comes first, on the size of the file as it is stored. This machine is not trusted:
// the apply job counts the bytes again for itself. The job still ends normally, so the short result file
// is uploaded and the gate can say why nothing was written.
const patchBytes = existsSync(join(given.in, "change.patch")) ? statSync(join(given.in, "change.patch")).size : null;
if (patchBytes !== null && overCeiling(patchBytes)) {
  writeJson(join(given.out, "agent.json"), refusedTransfer(readJson(join(given.in, "agent.json")), patchBytes));
  warn(`The patch is ${patchBytes} bytes, over the transfer ceiling of ${TRANSFER_CEILING}. It is not uploaded, and it was not scanned. A short result file takes its place.`);
  setOutput("result", "too_large");
  process.exit(0);
}

const bytes = (name) => (existsSync(join(given.in, name)) ? readFileSync(join(given.in, name)) : null);
const patch = bytes("change.patch");
const result = bytes("agent.json");

// The scanner runs in an empty folder with an empty environment. So it reads no settings file and no
// ignore file from the repo, and none named by a variable: the agent could have written one.
// "--ignore-gitleaks-allow" is for the same reason: a line cannot excuse itself with a comment.
// The other options are the apply job's. What the scanner prints is thrown away.
const work = mkdtempSync(join(tmpdir(), "early-screen-"));
function scan(part, index) {
  const folder = join(work, `empty-${index}`);
  const report = join(work, `report-${index}.json`);
  mkdirSync(folder);
  const ran = spawnSync(
    given.scanner,
    ["stdin", "--no-banner", "--redact", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path", report],
    { input: part.bytes, cwd: folder, env: {}, stdio: ["pipe", "ignore", "ignore"], timeout: 120_000 },
  );
  const left = readText(report, null);
  rmSync(report, { force: true });
  return { of: part.of, exitCode: ran.error ? null : ran.status, report: left };
}

let reported = null;
let outcome;
try {
  const prepared = partsToScreen({ patch, result });
  reported = prepared.reported;
  outcome = prepared.problem
    ? { result: "unknown", reason: "not_inspectable", why: prepared.problem }
    : screenOutcome(prepared.parts.map(scan));
} catch {
  // Anything unexpected is no result. It is never read as a clean one. The error is not printed:
  // an error message can repeat the text that caused it.
  outcome = { result: "unknown", reason: "scanner_failed", why: "the screen stopped on an error of its own" };
} finally {
  rmSync(work, { recursive: true, force: true });
}

// The bytes written here are the bytes the scanner read: the files are not read from disk a second time.
mkdirSync(given.out, { recursive: true });
if (outcome.result === "clean") {
  writeFileSync(join(given.out, "change.patch"), patch);
  writeFileSync(join(given.out, "agent.json"), result);
  console.log("The early screen found no key in the patch or in the result file. Both are handed over as they are.");
} else {
  writeJson(join(given.out, "agent.json"), shortResult(reported, outcome));
  const instead = "The patch and the agent's own words are not uploaded. A short result file takes their place.";
  if (outcome.result === "key_found") {
    warn(`The early screen found a possible key in ${outcome.found_in.join(" and ")} (${outcome.rules.join(", ")}). ${instead}`);
  } else {
    const why = outcome.why ?? "the scanner did not run to its end, or left no report that could be read";
    warn(`The early screen could not give a result: ${why}. ${instead}`);
  }
}
setOutput("result", outcome.result);
