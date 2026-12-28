#!/usr/bin/env node
// Holds a proposed change to the two hard size limits, in the apply job, before anything is written.
// The limits, and what each one counts, are in lib/size.mjs. The agent's machine is not trusted to
// have kept to the transfer ceiling, so this job counts the bytes again for itself.
//
//   size.mjs transfer --in <hand-over folder> --note <size.json>
//     Run before the patch is applied. It counts the bytes of change.patch without reading the file,
//     and reads what the result file says about a patch its own job did not hand over.
//     A patch that may not be applied is removed from this machine, so no later step can read it.
//   size.mjs review --base <full commit id> --note <size.json>
//     Run inside the working copy, after the patch is applied. It measures the staged change against
//     the commit the run started from, in the form the reviewer is given, and completes the note.
//     It sets the output "within_limits": "true" only when the whole change is within both limits.
//
// The note holds sizes, limits, commit and tree ids and fixed words. It never holds a path or a line of
// the change, and nothing here prints one. A size that cannot be worked out is never read as a small one.
import { execFileSync } from "node:child_process";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fail, options, readJson, setOutput, warn, writeJson } from "../lib/io.mjs";
import { cumulativeOf, REVIEW_DIFF_OPTIONS, REVIEW_LIMIT, reviewSize, shapeSize, TRANSFER_CEILING, transferNote, transferStop } from "../lib/size.mjs";

const [mode, ...rest] = process.argv.slice(2);
const given = options(rest);
if (!given.note) fail("size.mjs needs --note.");

const count = (number) => String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const NOTHING_WRITTEN = "Nothing will be written, and the change goes to a person.";

if (mode === "transfer") measureTransfer();
else if (mode === "review") measureReview();
else fail('size.mjs needs to be told what to measure: "transfer" or "review".');

function measureTransfer() {
  if (!given.in) fail("size.mjs transfer needs --in.");
  const patch = join(given.in, "change.patch");
  const transfer = transferNote({ bytes: bytesOf(patch), result: readJson(join(given.in, "agent.json")) });
  const stop = transferStop(transfer);
  // Removed before anything else in this job runs: the next lines of the step apply whatever patch is there.
  if (stop) rmSync(patch, { recursive: true, force: true });
  writeJson(given.note, shapeSize({ transfer }));
  if (stop === "transfer_refused_by_agent_job") {
    warn(`The agent's job did not hand its patch over: it was over the transfer ceiling of ${count(TRANSFER_CEILING)} bytes. ${NOTHING_WRITTEN}`);
  } else if (stop === "transfer_over_ceiling") {
    warn(`The patch is ${count(transfer.bytes)} bytes, over the transfer ceiling of ${count(TRANSFER_CEILING)}. It was removed from this machine before anything read it. ${NOTHING_WRITTEN}`);
  } else if (stop) {
    warn(`The bytes of the patch could not be counted, so it was removed from this machine. ${NOTHING_WRITTEN}`);
  } else {
    console.log(`The patch is ${count(transfer.bytes)} bytes. The transfer ceiling is ${count(TRANSFER_CEILING)}.`);
  }
}

// The size of the file as it is stored, without reading it. 0 when there is no patch: nothing was handed over.
// Null when what is there is not an ordinary file, or cannot be looked at.
function bytesOf(path) {
  try {
    const found = lstatSync(path);
    return found.isFile() ? found.size : null;
  } catch (error) {
    return error.code === "ENOENT" ? 0 : null;
  }
}

function measureReview() {
  const before = readJson(given.note);
  const transfer = before?.transfer;
  // A patch that was not applied left nothing on this machine to measure for the reviewer.
  const measured = transferStop(transfer) ? {} : sinceTheStart(given.base);
  const note = shapeSize({ transfer, ...measured });
  writeJson(given.note, note);
  setOutput("within_limits", note.within_limits ? "true" : "false");
  if (note.within_limits) {
    console.log(`Since the run began the change is ${count(note.review.characters)} characters as the reviewer's diff. The limit is ${count(REVIEW_LIMIT)}.`);
  } else if (note.stopped_by === "review_over_limit") {
    warn(`Since the run began the change is ${count(note.review.characters)} characters as the reviewer's diff, over the limit of ${count(REVIEW_LIMIT)}. It is not cut short to fit. ${NOTHING_WRITTEN}`);
  } else if (note.stopped_by === "file_not_shown") {
    warn(`The reviewer's diff names ${count(note.review.files_not_shown)} file(s) without showing what is in them, so the change cannot be reviewed whole. ${NOTHING_WRITTEN}`);
  } else if (note.stopped_by === "not_measured") {
    warn(`The size of the change could not be measured. ${NOTHING_WRITTEN}`);
  }
}

// The whole change so far, measured against the commit the run started from. On a second try that
// commit is not HEAD, and this copy may not hold it, so it is fetched from origin first.
// When anything here fails, nothing is returned, and the note says the size was not measured.
function sinceTheStart(commit) {
  const git = (...args) => execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  const text = (...args) => git(...args).toString("utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) return {};
  try {
    try {
      git("cat-file", "-e", `${commit}^{commit}`);
    } catch {
      git("fetch", "--quiet", "--depth=1", "origin", commit);
    }
    // "--" after the commit: a file named like the commit must not confuse git.
    const diff = git("diff", "--cached", ...REVIEW_DIFF_OPTIONS, commit, "--");
    const numstat = text("diff", "--cached", "--numstat", "--no-renames", commit, "--");
    return {
      base_commit: commit,
      candidate: { parent: text("rev-parse", "HEAD"), tree: text("write-tree") },
      review: reviewSize(diff),
      cumulative: cumulativeOf(numstat),
    };
  } catch {
    return {};
  }
}
