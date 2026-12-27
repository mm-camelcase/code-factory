// How the agent step ended, as three facts that are kept apart:
//   job                 how GitHub says the agent's job ended
//   hand_over_accepted  whether the hand-over passed its check (handover.mjs)
//   finished            whether the accepted hand-over says the agent run finished
// The check asks only whether the hand-over is well formed. A well-formed hand-over can still say
// that the run did not finish. So one fact never stands in for another, and a fact that is not
// known is left out: nothing here fills a gap with a default.

// The words GitHub uses for how a job ended. Anything else is not a job result.
export const JOB_RESULTS = ["success", "failure", "cancelled", "skipped"];

// `agentJob` is what GitHub reports about the agent's job. `checked` is what checkHandOver returned.
// `result` is the result file. Its `finished` is read only when the check accepted the file.
export function completionOf({ agentJob, checked, result }) {
  const found = {};
  if (JOB_RESULTS.includes(agentJob)) found.job = agentJob;
  if (typeof checked?.accepted === "boolean") found.hand_over_accepted = checked.accepted;
  if (checked?.accepted === true && typeof result?.finished === "boolean") found.finished = result.finished;
  return { ...found, complete: isComplete(found) };
}

// Only complete work is written to the branch and the pull request. It takes all three: the job ended
// normally, the hand-over was accepted, and it says the run finished. A run's own word that it finished
// is not enough. An accepted hand-over that is not complete is still applied on the apply job's machine,
// so that its change is scanned for keys like any other.
export function isComplete(found) {
  return found?.job === "success" && found.hand_over_accepted === true && found.finished === true;
}

// The same three facts, as the policy gate reads them. `agentJob` is the gate job's own view of the
// agent's job. `completion` is what the apply job wrote. The block is always there, even when it is
// empty: the policy reads facts with no block at all as written before these facts existed.
// Both jobs are told how the agent's job ended. When the apply job's note says something else than
// the gate job was told, or does not say, the two do not match and the fact is left out.
export function agentFacts({ agentJob, completion }) {
  const facts = {};
  const noted = Boolean(completion) && typeof completion === "object";
  if (JOB_RESULTS.includes(agentJob) && (!noted || completion.job === agentJob)) facts.job = agentJob;
  if (typeof completion?.hand_over_accepted === "boolean") facts.hand_over_accepted = completion.hand_over_accepted;
  if (typeof completion?.finished === "boolean") facts.finished = completion.finished;
  return facts;
}

// The apply job's note, as the record keeps it: the three facts in their fixed form, and `complete`
// worked out from them again. Anything else in the note is left behind.
export function shapeCompletion(note) {
  if (!note || typeof note !== "object") return null;
  const found = agentFacts({ agentJob: note.job, completion: note });
  return { ...found, complete: isComplete(found) };
}

// Why incomplete work is not written, in the gate's own two words. The policy decides the answer.
// This is for the apply job's log line, and it follows the same order as the policy.
export function stopReason(found) {
  if (found?.job !== "success") return "agent_run_interrupted";
  if (found.hand_over_accepted !== true) return "hand_over_not_accepted";
  if (found.finished !== true) return "agent_run_interrupted";
  return null;
}
