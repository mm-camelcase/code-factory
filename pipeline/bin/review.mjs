#!/usr/bin/env node
// Asks the reviewer for a verdict on one commit and writes it down with that commit.
// Usage: review.mjs --task <task.json> --diff <file> --commit <sha> --out <review.json> (--model <name> | --fixture <file>)
// With --fixture no model is called: the verdict comes from a rehearsal file.
import { checkAnswer, noVerdict, parseReview, refusalNote, reviewRequest, tooLarge } from "../lib/review.mjs";
import { fail, options, readJson, readText, setOutput, warn, writeJson } from "../lib/io.mjs";
import { reviewSize, reviewStop } from "../lib/size.mjs";

const given = options(process.argv.slice(2));
const commit = given.commit;
if (!/^[0-9a-f]{40}$/.test(commit ?? "")) fail("The review needs the exact commit it is looking at.");

let review;
if (given.fixture !== undefined) {
  const fixture = readJson(given.fixture);
  review = fixture ? checkAnswer(fixture) : noVerdict("the rehearsal has no review for this try");
  review.mode = "rehearsal";
} else {
  review = await askModel();
  review.mode = "model";
}
review.commit = commit;
writeJson(given.out, review);
setOutput("verdict", review.verdict ?? "");
console.log(review.verdict ? `Reviewer: ${review.verdict} for ${commit.slice(0, 7)}.` : `Reviewer: no verdict (${review.note}).`);

async function askModel() {
  const task = readJson(given.task);
  const diff = readText(given.diff, "");
  if (!task || diff === "") return noVerdict("there was no change to review");
  // The apply job holds a change to the same limits before it writes a branch. This is the same check, made again
  // on the text this job was given. The diff is sent whole or not at all: it is never cut short to fit.
  if (tooLarge(diff)) return noVerdict("the change is too large to review whole");
  if (reviewStop(reviewSize(diff)) === "file_not_shown") return noVerdict("the diff names a file and does not show what is in it");
  const key = process.env.OPENAI_API_KEY;
  if (!key) return noVerdict("the reviewer has no key");
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(reviewRequest({ task, diff, model: given.model })),
      signal: AbortSignal.timeout(240000),
    });
    if (!response.ok) {
      const note = refusalNote(response.status, await response.json().catch(() => null));
      warn(`No review: ${note}.`);
      return noVerdict(note);
    }
    const body = await response.json();
    const answer = parseReview(body);
    answer.model = String(body.model ?? given.model);
    answer.tokens = { input: body.usage?.input_tokens ?? null, output: body.usage?.output_tokens ?? null };
    return answer;
  } catch (error) {
    warn(`The review request failed: ${error.name}.`);
    return noVerdict(`the review request failed (${error.name})`);
  }
}
