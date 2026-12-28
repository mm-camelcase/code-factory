// The early screen: a first look for keys on the agent's machine, before the hand-over is uploaded.
// An upload is stored where other people can read it. So a hand-over that holds something that
// looks like a key is not uploaded: a short result file takes its place.
// The apply job trusts none of this. It checks the hand-over and scans the change again.

import { HAND_OVER_VERSION, MODES } from "./handover.mjs";
import { scanResult } from "./scan.mjs";
import { transferRefusal } from "./size.mjs";

// Why a screen gave no result. The words are fixed, so a reason can be passed on safely.
export const NO_RESULT_REASONS = ["not_inspectable", "scanner_failed"];

const FULL_COMMIT = /^[0-9a-f]{40}$/;
const PLACE_ID = /^[a-z0-9-]{1,40}$/;
const RULE_ID = /^[a-z0-9-]{1,64}$/;

const unique = (list) => [...new Set(list)].sort();

// git writes a binary file into a patch as packed data, under a line that says exactly this.
// In a patch every line of a text file starts with a space, a plus or a minus, so only git's own heading matches.
export function hasBinarySection(patchText) {
  return /^GIT binary patch\r?$/m.test(String(patchText ?? ""));
}

// Every piece of text in a JSON value: names and values, each starting on a new line.
function textInside(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textInside);
  if (value && typeof value === "object") return Object.entries(value).flatMap(([name, inner]) => [name, ...textInside(inner)]);
  return [];
}

// What the scanner is given. `patch` and `result` are the bytes of change.patch and agent.json, or null.
// It gets each file exactly as it would be uploaded. It also gets the text inside the result file,
// because in the file a line break is written as "\n", and a key that starts right after one is missed.
// Returns { reported, parts }, or { reported, problem } when the scanner could not read into the hand-over.
// `reported` is the result file as read, or null.
export function partsToScreen({ patch, result }) {
  let reported = null;
  try {
    reported = JSON.parse(result.toString("utf8"));
  } catch {
    // No readable result file. Said below.
  }
  if (!reported || typeof reported !== "object" || Array.isArray(reported)) reported = null;
  if (!Buffer.isBuffer(patch) || !Buffer.isBuffer(result)) return { reported, problem: "a file of the hand-over is missing" };
  if (hasBinarySection(patch.toString("latin1"))) return { reported, problem: "the patch holds a binary file, and the scanner cannot read into one" };
  if (reported === null) return { reported, problem: "the result file is not readable" };
  return {
    reported,
    parts: [
      { of: "the patch", bytes: patch },
      { of: "the result file", bytes: result },
      { of: "the result file", bytes: Buffer.from(textInside(reported).join("\n"), "utf8") },
    ],
  };
}

// Decides the outcome. `scans` holds, for each part, where it came from, the scanner's exit code
// (null when it could not be run) and the text of the report it left (null when it left none).
// A finding in any part is a key. Otherwise one part with no result makes the whole result unknown:
// no result is not the same as a clean result. A report from a run that failed is not believed.
export function screenOutcome(scans) {
  const read = scans.map((scan) => ({ of: scan.of, found: scan.exitCode === 0 ? scanResult(scan.report ?? "") : null }));
  const hits = read.filter((scan) => scan.found?.key_found === true);
  if (hits.length > 0) {
    return {
      result: "key_found",
      found_in: unique(hits.map((scan) => scan.of)),
      rules: unique(hits.flatMap((scan) => scan.found.rules).map((rule) => (RULE_ID.test(rule) ? rule : "other"))),
    };
  }
  if (read.length === 0 || read.some((scan) => scan.found === null)) return { result: "unknown", reason: "scanner_failed" };
  return { result: "clean" };
}

// The five required fields of a result file, each kept only when it has its fixed form.
function requiredFields(reported) {
  const kept = {};
  if (reported?.hand_over_version === HAND_OVER_VERSION) kept.hand_over_version = HAND_OVER_VERSION;
  if (typeof reported?.place === "string" && PLACE_ID.test(reported.place)) kept.place = reported.place;
  if (typeof reported?.base_commit === "string" && FULL_COMMIT.test(reported.base_commit)) kept.base_commit = reported.base_commit;
  if (MODES.includes(reported?.mode)) kept.mode = reported.mode;
  if (typeof reported?.finished === "boolean") kept.finished = reported.finished;
  return kept;
}

// The short result file that is uploaded in place of the hand-over, when the outcome is not clean.
// It keeps the five required fields, each only when it has its fixed form, and says what the screen
// answered. Nothing the agent or the scanner wrote is in it: no patch, no summary, no note, no report.
export function shortResult(reported, outcome) {
  const kept = requiredFields(reported);
  kept.early_screen =
    outcome?.result === "key_found"
      ? { result: "key_found" }
      : { result: "unknown", reason: NO_RESULT_REASONS.includes(outcome?.reason) ? outcome.reason : "scanner_failed" };
  return kept;
}

// The short result file that is uploaded in place of a patch over the transfer ceiling (lib/size.mjs).
// It keeps the same five fields and says how many bytes the patch had and what the ceiling is.
// The patch was not scanned, so the file says nothing about an early screen. Nothing the agent wrote is in it.
export function refusedTransfer(reported, bytes) {
  return { ...requiredFields(reported), transfer: transferRefusal(bytes) };
}

// What the apply job reads from a result file. null when the file says nothing about an early screen.
// "key_found" only when it says exactly that. Anything else it says is unknown: a value this job
// does not know is never read as good news, and is never copied on.
export function readEarlyScreen(result) {
  if (!result || typeof result !== "object" || Array.isArray(result) || !Object.hasOwn(result, "early_screen")) return null;
  const said = result.early_screen;
  if (said?.result === "key_found") return { result: "key_found" };
  return { result: "unknown", reason: NO_RESULT_REASONS.includes(said?.reason) ? said.reason : null };
}

// What the apply job's own scan result becomes once the early screen is taken into account.
// `early` is "", "key_found" or "unknown", as the hand-over check set it. With no early answer the
// scan stands as it is. The early screen can only make it stricter: a key found early is a key found,
// and no early result is no scan result (null).
export function withEarlyScreen(scan, early) {
  if (!early) return scan;
  if (early === "key_found") return { ...scan, key_found: true, early_screen: "key_found" };
  return null;
}
