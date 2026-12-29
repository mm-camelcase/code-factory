// Free text that travels between jobs: the output of the check command, the reviewer's words and
// the agent's summary. Each is screened by the secret scanner on the machine that holds it, before
// it is stored or shown. This file holds the fixed form the result travels in, and the one way a
// later job reads it. The rule in words is in docs/free-text.md.
//
// The form is a small block:
//   { state: "kept", ... }                the screen found nothing, and the text is passed on
//   { state: "left_out", reason: "..." }  the text is not passed on, and the reason says why
//   { state: "none" }                     there was no text
// A reader takes text only from a block that says "kept". Anything else is left out, and the reader
// says so: no block, a block in another form, or text with no block beside it. No answer from the
// scanner is never read as a clean one.
// Plain functions: no files, no clock, no network.

import { clip } from "./text.mjs";

// The most of the check command's output that is kept for the next try: its end. The checks job cuts it
// to this many bytes with the workflow's own lines, and a test holds the two numbers together.
// The next try's prompt takes 6,000 characters of detail (lib/prompt.mjs). This leaves room for the
// line that says how much was cut, so the end of the output is never the part that is lost.
export const DIAGNOSTIC_MAX = 5900;
// The most characters of the agent's summary a pull request shows. The agent's job clips the summary at
// 3,000 characters and adds a line that says so (lib/agent.mjs). This leaves room for that line.
export const SUMMARY_MAX = 3200;
// The most characters of the reviewer's words a comment shows. The review step clips each part
// (lib/review.mjs), and all of them together come to less than this.
export const REVIEW_WORDS_MAX = 24000;

// Why a piece of text was left out. Fixed words, each with the sentence a person or the next try is given.
export const LEFT_OUT = Object.freeze({
  possible_key: "the secret scanner found a possible key in this text",
  no_screen_result: "the secret scanner gave no result for this text, and no result is never read as a clean one",
  not_screened: "nothing on record shows that this text was screened",
});

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const text = (value) => (typeof value === "string" ? value : "");
const leftOut = (reason) => ({ state: "left_out", reason: Object.hasOwn(LEFT_OUT, reason) ? reason : "not_screened" });
const NONE = Object.freeze({ state: "none" });

// Colour codes and the other control characters a terminal acts on and a reader cannot see.
const ESCAPE_CODES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

// The text as a reader sees it: line breaks and tabs stay, colour codes and other control characters go.
// The scanner is given the text after this, so it reads exactly what is kept.
export function plainText(value) {
  return text(value).replace(/\r\n?/g, "\n").replace(ESCAPE_CODES, "").replace(CONTROL_CHARACTERS, "");
}

// --- on the machine that holds the text ---

// The check command's output is screened by the checks job's own step lines (.github/workflows/try.yml).
// That job runs code from the change and holds none of the factory's files, so nothing here runs there.
// It writes the same block: { state: "kept", text, cut_bytes }, where `cut_bytes` counts what is not in
// the text: the earlier output, and the control characters that were taken out.
// The output of a repo's own architecture check command is screened by the same lines, in the same job,
// and its result file carries the same block (lib/architecture.mjs).

// The agent's summary, as a pull request may show it. `whole` is all of it, for the scanner. `shown` is
// the part that is kept, and how many characters come after it. Null when there is no summary.
export function summaryOf(agent) {
  const whole = plainText(agent?.summary);
  if (whole.trim() === "") return null;
  return { whole, shown: { text: whole.slice(0, SUMMARY_MAX), cut_characters: Math.max(0, whole.length - SUMMARY_MAX) } };
}

// The reviewer's words as one text: the summary, then one line for each problem.
export function reviewWords(review) {
  const problems = (Array.isArray(review?.problems) ? review.problems : [])
    .filter((problem) => text(problem?.file) !== "" && text(problem?.note) !== "")
    .map((problem) => `- ${plainText(problem.file)}: ${plainText(problem.note)}`);
  return [plainText(review?.summary), problems.join("\n")].filter((part) => part.trim() !== "").join("\n\n");
}

// The block a job writes beside a piece of text, from what its screen answered (screenOutcome in
// lib/early-screen.mjs). `kept` is what goes with a clean answer. Any answer but "clean" leaves the text out.
export function screenedBlock(outcome, kept = {}) {
  if (outcome?.result === "clean") return { state: "kept", ...kept };
  return leftOut(outcome?.result === "key_found" ? "possible_key" : "no_screen_result");
}

// The review file as it may be stored. With a block that does not say "kept", the reviewer's words are
// taken out of the file. The verdict, the commit and the counts stay: the gate reads those.
export function reviewWithWords(review, block) {
  if (block?.state === "kept") return { ...review, words: { state: "kept" } };
  return { ...review, summary: "", problems: [], words: block?.state === "none" ? NONE : leftOut(block?.reason) };
}

// --- on a later machine ---

// What a later job may use of the check command's output. `checks` is the checks job's result file.
// A check that failed with nothing beside it is read as output that was not screened.
export function readDiagnostic(checks) {
  if (!isObject(checks)) return NONE;
  const block = checks.diagnostic;
  if (block?.state === "left_out") return leftOut(block.reason);
  if (block?.state === "kept" && text(block.text).trim() !== "") {
    const kept = plainText(block.text);
    const over = Math.max(0, kept.length - DIAGNOSTIC_MAX);
    return { state: "kept", text: kept.slice(-DIAGNOSTIC_MAX), cut_bytes: (isCount(block.cut_bytes) ? block.cut_bytes : 0) + over };
  }
  if (block?.state === "none" || checks.passed === true) return NONE;
  return leftOut("not_screened");
}

// The output as the next try is given it. A first line says how much is not there.
export function diagnosticText(diagnostic) {
  if (diagnostic?.state !== "kept") return "";
  return diagnostic.cut_bytes > 0 ? `[cut: ${diagnostic.cut_bytes} bytes of earlier output]\n${diagnostic.text}` : diagnostic.text;
}

// The end of a kept output, for when it shares the room with another one. What is cut here is added to
// the count, so the first line still says how much is not there. A block that is not "kept" is given back as it is.
export function diagnosticEnd(diagnostic, most) {
  if (diagnostic?.state !== "kept" || diagnostic.text.length <= most) return diagnostic;
  return { ...diagnostic, text: diagnostic.text.slice(-most), cut_bytes: diagnostic.cut_bytes + diagnostic.text.length - most };
}

// What a later job may use of the reviewer's words. `review` is the review job's result file.
export function readReviewWords(review) {
  if (!isObject(review)) return NONE;
  const block = review.words;
  if (block?.state === "left_out") return leftOut(block.reason);
  const words = reviewWords(review);
  if (words === "") return NONE;
  if (block?.state !== "kept") return leftOut("not_screened");
  return { state: "kept", text: clip(words, REVIEW_WORDS_MAX) };
}

// What the pull request may show of the agent's summary. `block` is what the apply job's screen wrote.
// `agent` is the result file: it is read only to tell whether there was a summary at all.
// A last line says how much was cut.
export function readSummary(block, agent) {
  if (block?.state === "left_out") return leftOut(block.reason);
  if (block?.state === "kept" && text(block.text).trim() !== "") {
    const kept = plainText(block.text);
    const cut = (isCount(block.cut_characters) ? block.cut_characters : 0) + Math.max(0, kept.length - SUMMARY_MAX);
    return { state: "kept", text: cut > 0 ? `${kept.slice(0, SUMMARY_MAX)}\n[cut: ${cut} more characters]` : kept };
  }
  if (text(agent?.summary).trim() === "") return NONE;
  return leftOut("not_screened");
}

// --- what the record says ---

// What became of the check command's output, for the record: a fixed word and two counts. Never the text.
export function diagnosticNote(checks) {
  const read = readDiagnostic(checks);
  return read.state === "kept" ? { state: "passed_on", characters: read.text.length, cut_bytes: read.cut_bytes } : read;
}

// The same for the reviewer's words.
export function reviewWordsNote(review) {
  const read = readReviewWords(review);
  return read.state === "kept" ? { state: "passed_on", characters: read.text.length } : read;
}

// --- a record inside a comment ---

// The most characters of the record a comment shows. GitHub takes 65,536 characters in one comment.
export const RECORD_IN_COMMENT_MAX = 50000;

// The lines that show the record inside the closing comment. It is shown whole or not at all: JSON that
// is cut short cannot be read back. A record too long to show with its line breaks is shown on one line.
// One too long for that is not shown, and the comment says where the whole record is.
export function recordInComment(record) {
  const spaced = JSON.stringify(record, null, 2);
  const shown = spaced.length <= RECORD_IN_COMMENT_MAX ? spaced : JSON.stringify(record);
  if (shown.length > RECORD_IN_COMMENT_MAX) {
    return ["The record of this run is too long to show here, so it is not shown. It was not cut short. The whole record is the file `record.json`, stored with this run under the name `factory-record`."];
  }
  const title = shown === spaced ? "The record of this run" : "The record of this run, on one line to fit. It is whole.";
  return [`<details><summary>${title}</summary>`, "", "```json", shown, "```", "", "</details>"];
}
