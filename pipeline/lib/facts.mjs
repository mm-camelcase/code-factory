// The facts the policy gate reads, gathered from what each step left behind.
// A fact that is not known is left out. The policy treats a missing fact as missing,
// never as good news, so nothing here fills a gap with a default.

import { agentFacts } from "./completion.mjs";
import { shapeSize } from "./size.mjs";
import { budgetFacts } from "./size-budget.mjs";

// `changedFiles` is what this try changed. `changesFromBase` is the whole change since the commit
// the run started from, with what happened to each file. On a second try the two differ.
// `agentJob` and `completion` say how the agent step ended. Their block, `agent`, is the one fact
// that is always written, even when empty: see agentFacts.
// `size` is the apply job's note on the size of the change, as it was read. It is passed on, in its
// fixed form, whenever the apply job left one in any form: a note that cannot be used says the change
// is not within the limits. With no note at all there is no `size` block, and the policy reads such
// facts as written before the limits existed. The apply job writes a branch only after it has measured.
// `sizeBudget` is the apply job's note on the lines of each category of file, as it was read. Its block,
// `size_budget`, is left out only when there is no note and the settings do not ask for the budget to be
// held: see budgetFacts. The budget in force is read here from the settings, never from the note.
export function gateFacts({ tryNumber, headCommit, changedFiles, changesFromBase, scan, checks, review, settings, agentJob, completion, size, sizeBudget }) {
  const facts = {};
  if (Number.isInteger(tryNumber)) facts.tries = tryNumber;
  facts.agent = agentFacts({ agentJob, completion });
  if (typeof headCommit === "string" && headCommit !== "") facts.head_commit = headCommit;
  if (Array.isArray(changedFiles)) facts.changed_files = changedFiles;
  if (Array.isArray(changesFromBase)) facts.changes_from_base = changesFromBase;
  if (size !== undefined && size !== null) facts.size = shapeSize(size);
  const budget = budgetFacts({ note: sizeBudget, settings });
  if (budget) facts.size_budget = budget;
  if (typeof scan?.key_found === "boolean") facts.scan = { key_found: scan.key_found };
  if (typeof checks?.passed === "boolean") facts.checks = { passed: checks.passed };
  if (review && typeof review.verdict === "string") {
    facts.review = { verdict: review.verdict };
    if (typeof review.commit === "string" && review.commit !== "") facts.review.commit = review.commit;
  }
  if (Array.isArray(settings?.tiers?.low)) {
    facts.settings = { tiers: { low: settings.tiers.low } };
    // The add-only list is passed on as it was read, whatever its form. The policy reads a list
    // it cannot use as a reason to call nothing low risk, so leaving an odd one out would be a default.
    if (settings.tiers.add_only !== undefined) facts.settings.tiers.add_only = settings.tiers.add_only;
    // The same for the repo's own protected list. Left out, an odd one would read as "no list".
    if (settings.tiers.protected !== undefined) facts.settings.tiers.protected = settings.tiers.protected;
  }
  return facts;
}
