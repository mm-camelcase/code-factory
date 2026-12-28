// The check before the first try: has an earlier run left a pull request open for this issue?
// Plain functions: no files, no clock, no network. The list of open pull requests is given as data.
// bin/duplicate.mjs reads the file the workflow step wrote and hands it over. Nothing here feeds the policy gate.
//
// A pull request counts as an earlier run's only when every one of these is read from the entry itself:
// it is open, it goes into the same base branch of this repo, its branch is in this repo and not in a fork,
// the branch has the exact name the apply job writes for this issue, with another run's number in it,
// and the workflow's own account opened it. The title, the labels and the body are never read.

import { utcTime } from "./checks.mjs";
import { METRICS_VERSION } from "./metrics.mjs";
import { branchName } from "./render.mjs";

// The apply job opens the pull request with the workflow's own token, and GitHub shows the account behind
// that token under this name.
export const FACTORY_OPENER = { login: "github-actions[bot]", type: "Bot" };

// The three answers. "inconclusive" is never read as "not found": the run stops, and a person decides.
export const ANSWERS = ["found", "not_found", "inconclusive"];

// What each answer means for the run, as the task job's "start" output. Only "go" lets the first try run.
export const STARTS = { not_found: "go", found: "duplicate", inconclusive: "inconclusive" };

// The reason that goes with an answer. Fixed words, so a reader can count them.
// "lookup_failed": the call that lists the pull requests ended with an error, or how it ended is not known.
// "list_not_readable": the list, one of its pages or one of its entries is not in the form GitHub documents.
// "opener_not_verified": a pull request fits in every way but one: the workflow's own account did not open it.
// "start_not_known": the run's own repo, issue, base branch or run number was not given in a usable form.
export const REASONS = ["earlier_pull_request_open", "no_earlier_pull_request_open", "lookup_failed", "list_not_readable", "opener_not_verified", "start_not_known"];

const BRANCH = /^factory\/issue-([1-9]\d*)-run-([1-9]\d*)$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// The issue and the run in a branch name, or null when the name is not exactly what the apply job writes.
// The numbers are put back through the apply job's own function, so a name that only looks alike is not taken.
export function readBranch(ref) {
  const found = typeof ref === "string" ? ref.match(BRANCH) : null;
  if (!found) return null;
  const named = { issue: Number(found[1]), runId: Number(found[2]) };
  return branchName(named) === ref ? named : null;
}

// `lookup` is what the listing gave: { ok, pages }. `ok` is true only when the call ended without an error.
// `pages` is every page of open pull requests, each page a list, as `gh api --paginate --slurp` prints them.
// `repo` is "owner/name", `base` the branch the run's own pull request would go into, `runId` this run's number.
// Returns { result, reason, pull_requests, own_pull_requests, listed }. `pull_requests` holds the earlier runs'
// pull requests, the earliest run first, or the ones whose opener could not be verified. `own_pull_requests`
// holds the numbers of pull requests this same run opened: they are never a duplicate.
export function findEarlierWork({ repo, issue, base, runId, lookup }) {
  const stop = (reason) => ({ result: "inconclusive", reason, pull_requests: [], own_pull_requests: [], listed: null });
  if (!isNumber(issue) || !isNumber(runId) || typeof repo !== "string" || !REPO.test(repo) || typeof base !== "string" || base === "") return stop("start_not_known");
  if (lookup?.ok !== true) return stop("lookup_failed");
  const { pages } = lookup;
  // A lookup that worked has at least one page, even when that page is empty.
  if (!Array.isArray(pages) || pages.length === 0 || !pages.every(Array.isArray)) return stop("list_not_readable");
  const entries = pages.flat();
  if (!entries.every(isListed)) return stop("list_not_readable");

  const confirmed = [];
  const unverified = [];
  const own = [];
  for (const entry of entries) {
    const named = readBranch(entry.head.ref);
    const here = sameRepo(entry.head.repo?.full_name, repo) && sameRepo(entry.base.repo.full_name, repo);
    if (entry.state !== "open" || entry.base.ref !== base || !here || named?.issue !== issue) continue;
    const found = { number: entry.number, run_id: named.runId, draft: entry.draft === true };
    if (named.runId === runId) own.push(entry.number);
    else if (entry.user?.login === FACTORY_OPENER.login && entry.user?.type === FACTORY_OPENER.type) confirmed.push(found);
    else unverified.push(found);
  }
  const answer = (result, reason, found) => ({
    result,
    reason,
    pull_requests: found.sort((a, b) => a.run_id - b.run_id || a.number - b.number),
    own_pull_requests: own.sort((a, b) => a - b),
    listed: { pages: pages.length, pull_requests: entries.length },
  });
  if (confirmed.length > 0) return answer("found", "earlier_pull_request_open", confirmed);
  if (unverified.length > 0) return answer("inconclusive", "opener_not_verified", unverified);
  return answer("not_found", "no_earlier_pull_request_open", []);
}

// One line for the metrics reader: an observation of kind `run_started` (docs/metrics.md), with the check's
// decision in `duplicate_of_run`. A confirmed duplicate start names the earliest run it repeats, by the run
// number in that run's branch name. A start that goes on says null. `at` is the caller's clock, in UTC.
// An inconclusive lookup gives no line: the check did not decide, so there is nothing to count.
// So does a start that cannot be put in the reader's form.
export function startObservation({ decision, repo, issue, run, rehearsal, at }) {
  const time = utcTime(at);
  if (!["found", "not_found"].includes(decision?.result) || time === null) return null;
  if (!isNumber(issue) || !isNumber(run?.id) || !isNumber(run?.attempt) || typeof repo !== "string" || !REPO.test(repo) || typeof rehearsal !== "boolean") return null;
  return {
    metrics_version: METRICS_VERSION,
    event_id: `run-started-${run.id}-${run.attempt}`,
    kind: "run_started",
    at: time,
    repo,
    issue,
    run_id: run.id,
    run_attempt: run.attempt,
    source: "workflow",
    value: { rehearsal, duplicate_of_run: decision.result === "found" ? decision.pull_requests[0].run_id : null },
  };
}

// An entry of the list, in the parts this check reads. `head.repo` is null when a fork has been deleted.
function isListed(entry) {
  if (!isObject(entry) || !isNumber(entry.number) || !["open", "closed"].includes(entry.state)) return false;
  const { head, base } = entry;
  if (!isObject(head) || typeof head.ref !== "string" || !(head.repo === null || hasName(head.repo))) return false;
  return isObject(base) && typeof base.ref === "string" && hasName(base.repo);
}

function hasName(repo) {
  return isObject(repo) && typeof repo.full_name === "string";
}

// GitHub does not tell two repo names apart by capitals alone, so neither does this.
function sameRepo(listed, repo) {
  return typeof listed === "string" && listed.toLowerCase() === repo.toLowerCase();
}

function isNumber(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
