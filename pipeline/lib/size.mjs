// The size of a proposed change, and the two hard limits on it.
// One definition for the whole pipeline: the agent's machine, the apply job, the reviewer's program,
// the gate's facts and the record all take it from this file.
//
// Two measures. They count different things, and neither stands in for the other:
//   transfer bytes     the bytes of change.patch, as the file is stored. This is what the agent's job
//                      hands to the apply job.
//   review characters  the length of the change as text, in the form the reviewer is given: one git diff
//                      against the commit the run started from. On a second try that is the whole change
//                      so far, not the second try's part. It is counted the way the reviewer's program
//                      counts, as the length of a JavaScript string.
// Text outside plain English takes more bytes than characters: "é" is two bytes and one character,
// and an emoji is four bytes and two characters.
//
// Both limits are hard. A change over either one is never cut short to fit. It is not written,
// and it goes to a person. No setting moves them. The size budget a repo can set for itself is a
// separate thing, in lib/size-budget.mjs. It reads the numbers this file gives, and moves neither limit.

// The most characters the reviewer is given. A change over this is not reviewed at all.
export const REVIEW_LIMIT = 60000;

// The most bytes a patch may have to be handed from the agent's job to the apply job. A local choice.
// How it was chosen: a reviewable change is at most REVIEW_LIMIT characters, and a character counted
// this way is at most 3 bytes, so its text is at most 180,000 bytes. A second try can take out what the
// first try wrote and write as much again, so its patch can be twice that: 360,000 bytes. The ceiling
// is set above that. By this reckoning a patch of text over the ceiling could not have been reviewed
// whole anyway. The measurements behind the number are in docs/hand-over.md.
export const TRANSFER_CEILING = 500000;

// How git is asked for the change as the reviewer reads it. The review job and the apply job both
// use these, so both measure the same text. "--full-index": git otherwise shortens the ids on each
// "index" line, to a length that depends on how much history the copy holds. The apply job's copy
// holds less than the review job's, so the two texts could differ in length.
export const REVIEW_DIFF_OPTIONS = Object.freeze(["--no-color", "--no-ext-diff", "--full-index"]);

// Why a change is not within the limits. Fixed words, in the order they are looked for.
//   transfer_refused_by_agent_job  the agent's job said its patch was over the ceiling, and did not hand it over
//   transfer_over_ceiling          the apply job counted the patch's bytes itself, and they are over the ceiling
//   not_measured                   a size could not be worked out. No size is never read as a small size
//   file_not_shown                 the reviewer's diff names a file and does not show what is in it
//   review_over_limit              the change is longer than the reviewer is given
export const SIZE_STOPS = Object.freeze(["transfer_refused_by_agent_job", "transfer_over_ceiling", "not_measured", "file_not_shown", "review_over_limit"]);

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// --- the transfer ---

// True when a patch of this many bytes may not be handed over. A count that is not known may not be.
export function overCeiling(bytes) {
  return !isCount(bytes) || bytes > TRANSFER_CEILING;
}

// What the agent's job writes into its short result file in place of a patch it did not hand over.
export function transferRefusal(bytes) {
  return { result: "refused", bytes: isCount(bytes) ? bytes : null, limit: TRANSFER_CEILING };
}

// What the apply job reads from a result file about a patch that was not handed over. Null when the
// file says nothing about it. Anything it says under `transfer` is read as a refusal, so the agent's
// machine can make the apply job stricter and never less strict. The byte count is that machine's own.
export function readTransferRefusal(result) {
  if (!isObject(result) || !Object.hasOwn(result, "transfer")) return null;
  return isCount(result.transfer?.bytes) ? { refused: true, bytes: result.transfer.bytes } : { refused: true };
}

// The apply job's own account of the transfer. `bytes` is its own count of the patch it downloaded:
// 0 when there is no patch, null when the count could not be made. `result` is the result file.
export function transferNote({ bytes, result }) {
  const note = { bytes: isCount(bytes) ? bytes : null, limit: TRANSFER_CEILING };
  const refusal = readTransferRefusal(result);
  if (refusal) note.agent_job = refusal;
  return note;
}

// Why a patch may not be applied, or null when it may.
export function transferStop(transfer) {
  if (isObject(transfer) && Object.hasOwn(transfer, "agent_job")) return "transfer_refused_by_agent_job";
  if (!isCount(transfer?.bytes)) return "not_measured";
  return transfer.bytes > TRANSFER_CEILING ? "transfer_over_ceiling" : null;
}

// --- the review ---

// The text the reviewer's program would read from these bytes. A string is taken as it is.
function asReviewText(diff) {
  return Buffer.isBuffer(diff) ? diff.toString("utf8") : String(diff ?? "");
}

// Measures a diff in the reviewer's form. `diff` is the bytes git printed, or their text.
//   characters       the length the reviewer's program would count
//   bytes            the same text as bytes
//   files_not_shown  files the diff names without showing their content. Git writes one line for
//                    each, "Binary files ... differ". In a diff every line of a file's own content
//                    starts with a space, a plus or a minus, so only git's own line matches.
//                    A line here ends at a line feed and nowhere else, as it does for git.
export function reviewSize(diff) {
  const text = asReviewText(diff);
  return {
    characters: text.length,
    bytes: Buffer.isBuffer(diff) ? diff.length : Buffer.byteLength(text, "utf8"),
    limit: REVIEW_LIMIT,
    files_not_shown: text.split("\n").filter((line) => /^Binary files [\s\S]* differ\r?$/.test(line)).length,
  };
}

// Why a change of this size cannot be given whole to the reviewer, or null when it can.
export function reviewStop(review) {
  if (!isCount(review?.characters) || !isCount(review?.files_not_shown)) return "not_measured";
  if (review.files_not_shown > 0) return "file_not_shown";
  return review.characters > REVIEW_LIMIT ? "review_over_limit" : null;
}

// --- both together ---

// Whether a change is within both limits, and the first reason it is not. The transfer is looked at
// first: a patch that was not applied left nothing here to measure for the reviewer.
export function sizeVerdict({ transfer, review }) {
  const stop = transferStop(transfer) ?? reviewStop(review);
  return stop ? { within_limits: false, stopped_by: stop } : { within_limits: true };
}

// The apply job's note on the size of a change, in its fixed form. Used for the note itself, for the
// facts the gate reads and for the record. `within_limits` is worked out again from the numbers, so
// a note cannot say "within the limits" for sizes that are not. The two limits are written from this
// file, so the limit on record is always the one that was held. Only sizes, limits, ids and fixed
// words are kept: never a path, and never a line of the change.
//   base_commit  the commit the run started from. Every cumulative number is measured against it
//   candidate    what was measured: the tree that was staged, and the commit it would be added to
//   transfer     the patch's bytes and the ceiling, and what the agent's job said if it refused
//   review       the whole change since the run began, as the reviewer would be given it
//   cumulative   files that differ and lines added and removed since the run began, as git counts them
export function shapeSize(note) {
  const given = isObject(note) ? note : {};
  const kept = {};
  if (OBJECT_ID.test(given.base_commit ?? "")) kept.base_commit = given.base_commit;
  const candidate = {};
  if (OBJECT_ID.test(given.candidate?.parent ?? "")) candidate.parent = given.candidate.parent;
  if (OBJECT_ID.test(given.candidate?.tree ?? "")) candidate.tree = given.candidate.tree;
  if (Object.keys(candidate).length > 0) kept.candidate = candidate;
  if (isObject(given.transfer)) {
    kept.transfer = { bytes: isCount(given.transfer.bytes) ? given.transfer.bytes : null, limit: TRANSFER_CEILING };
    if (Object.hasOwn(given.transfer, "agent_job")) {
      kept.transfer.agent_job = isCount(given.transfer.agent_job?.bytes) ? { refused: true, bytes: given.transfer.agent_job.bytes } : { refused: true };
    }
  }
  if (isObject(given.review)) {
    kept.review = {};
    for (const name of ["characters", "bytes"]) if (isCount(given.review[name])) kept.review[name] = given.review[name];
    kept.review.limit = REVIEW_LIMIT;
    if (isCount(given.review.files_not_shown)) kept.review.files_not_shown = given.review.files_not_shown;
  }
  if (isObject(given.cumulative)) {
    kept.cumulative = {};
    if (isCount(given.cumulative.files)) kept.cumulative.files = given.cumulative.files;
    if (isCount(given.cumulative.lines?.added) && isCount(given.cumulative.lines?.removed)) {
      kept.cumulative.lines = { added: given.cumulative.lines.added, removed: given.cumulative.lines.removed };
    }
  }
  return { ...sizeVerdict(kept), ...kept };
}

// Files that differ and lines added and removed, from `git diff --numstat --no-renames`:
// "<added>\t<removed>\t<path>" on each line, with "-" for both counts of a binary file.
export function cumulativeOf(numstat) {
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const line of String(numstat ?? "").split("\n")) {
    const [plus, minus, path] = line.split("\t");
    if (path === undefined) continue;
    files += 1;
    if (/^[0-9]+$/.test(plus)) added += Number(plus);
    if (/^[0-9]+$/.test(minus)) removed += Number(minus);
  }
  return { files, lines: { added, removed } };
}
