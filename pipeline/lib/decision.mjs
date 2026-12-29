// The gate's answer, as the policy returns it, and what the pipeline does with it.
// In practice mode the only action is a label and a comment.

import { FACTORY_CHECK } from "./checks.mjs";
import { diagnosticText, readDiagnostic, readReviewWords } from "./free-text.mjs";

export const RESULTS = ["try_again", "would_merge", "needs_person", "refused"];

export const LABELS = {
  try_again: "factory: try again",
  would_merge: "factory: would merge",
  needs_person: "factory: needs a person",
  refused: "factory: refused",
};

export const ANSWER_WORDS = {
  try_again: "try again",
  would_merge: "would merge",
  needs_person: "needs a person",
  refused: "refused",
};

// Takes the JSON that `opa eval --format=json` prints. Throws unless it holds exactly one well-formed answer.
export function readDecision(opaOutput) {
  const value = opaOutput?.result?.[0]?.expressions?.[0]?.value;
  if (!value || typeof value !== "object") throw new Error("the policy gave no answer");
  const { result, reason, tier, policy_version: policyVersion, protections } = value;
  if (!RESULTS.includes(result)) throw new Error(`the policy gave an unknown answer: ${JSON.stringify(result)}`);
  if (typeof reason !== "string" || reason === "") throw new Error("the answer has no reason");
  if (typeof policyVersion !== "string" || policyVersion === "") throw new Error("the answer has no policy version");
  return { result, reason, tier: String(tier ?? ""), policy_version: policyVersion, protections: kindsOf(protections) };
}

// Which kinds of protected path the change met, as the policy names them: "policy", "repo_list"
// and so on. Only a short plain word is kept, so no path and no file content can ride along.
const KIND = /^[a-z][a-z_]{0,39}$/;

function kindsOf(protections) {
  if (!Array.isArray(protections)) return [];
  return protections.filter((kind) => typeof kind === "string" && KIND.test(kind));
}

// What the next try is told, when the gate sends a run back: the reason, and for a failed check its
// name and exit code. `detail` is free text, and it is passed on only when the job that held it wrote
// down that its screen found nothing (lib/free-text.mjs). Otherwise `detail` is empty and `left_out`
// says why, in a fixed word. Text is never copied from a result file in any other form.
export function feedbackFor({ decision, checks, review }) {
  if (decision.result !== "try_again") return null;
  if (decision.reason === "checks_failed") {
    const output = readDiagnostic(checks);
    const check = { name: FACTORY_CHECK.name, exit_code: Number.isSafeInteger(checks?.exit_code) ? checks.exit_code : null };
    return { reason: decision.reason, check, detail: diagnosticText(output), left_out: output.reason ?? null };
  }
  const words = readReviewWords(review);
  return { reason: decision.reason, detail: words.text ?? "", left_out: words.reason ?? null };
}
