// The facts the policy gate reads, gathered from what each step left behind.
// A fact that is not known is left out. The policy treats a missing fact as missing,
// never as good news, so nothing here fills a gap with a default.

export function gateFacts({ tryNumber, headCommit, changedFiles, scan, checks, review, settings }) {
  const facts = {};
  if (Number.isInteger(tryNumber)) facts.tries = tryNumber;
  if (typeof headCommit === "string" && headCommit !== "") facts.head_commit = headCommit;
  if (Array.isArray(changedFiles)) facts.changed_files = changedFiles;
  if (typeof scan?.key_found === "boolean") facts.scan = { key_found: scan.key_found };
  if (typeof checks?.passed === "boolean") facts.checks = { passed: checks.passed };
  if (review && typeof review.verdict === "string") {
    facts.review = { verdict: review.verdict };
    if (typeof review.commit === "string" && review.commit !== "") facts.review.commit = review.commit;
  }
  if (Array.isArray(settings?.tiers?.low)) facts.settings = { tiers: { low: settings.tiers.low } };
  return facts;
}
