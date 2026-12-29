// What is known about the checks the factory ran in one try: each one's name, where its result came from,
// the commit it tested, when it ran and how it ended. Plain functions: no files and no clock.
// Nothing here feeds the policy gate. The gate's comment and the record are written from it.

// The one check there is today: the command from the target repo's settings file, run in the factory's own
// checks job. It is not the target repo's own CI. GitHub starts or holds that separately, and the factory
// does not read it. A later check sits beside this one in the list, with a name and a source of its own.
export const FACTORY_CHECK = { name: "factory_check_command", source: "factory_checks_job" };
export const FACTORY_CHECK_LABEL = "Factory check command";

// "passed" and "failed" come from the result file the checks job left. "not_run" means GitHub says the job
// was skipped. "no_result" means there is no result file and nothing else is known.
// "unknown" is never written. It is what a record that does not say reads as.
export const OUTCOMES = ["passed", "failed", "not_run", "no_result", "unknown"];

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const UTC_TIME = /^(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?Z$/;
const SERVER = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CODE_WORD = /^[a-z0-9_]{1,64}$/;

// A full commit id, or null. A short or odd value does not name one commit, so it counts as not known.
export function fullCommit(value) {
  return typeof value === "string" && COMMIT.test(value) ? value : null;
}

// A UTC time to the second, such as 2026-12-27T12:04:48Z, or null.
export function utcTime(value) {
  const found = typeof value === "string" ? value.match(UTC_TIME) : null;
  return found ? `${found[1]}Z` : null;
}

// The number of a pull request, from a number or from digits, or null.
export function pullRequestNumber(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  return typeof value === "string" && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : null;
}

// The checks page of one pull request: where the target repo's own CI is read. Null unless every part is known.
export function checksPage({ serverUrl, repo, pullRequest }) {
  const number = pullRequestNumber(pullRequest);
  if (number === null || typeof serverUrl !== "string" || !SERVER.test(serverUrl)) return null;
  if (typeof repo !== "string" || !REPO.test(repo) || repo.split("/").some((part) => /^\.+$/.test(part))) return null;
  return `${serverUrl}/${repo}/pull/${number}/checks`;
}

// The page of one workflow run: where the factory's own jobs, their logs and the files they stored are.
// It is not the target repo's own CI. Built only from what the runner itself says: its server, the repo
// and the run's number. Null unless every part is known, in the same forms as for the checks page.
export function runPage({ serverUrl, repo, runId }) {
  const number = pullRequestNumber(runId); // a run's number has the form of a pull request's: a whole number above zero
  // A number too large to hold exactly is not written: its digits in the link could differ from the run's.
  if (number === null || !Number.isSafeInteger(number) || typeof serverUrl !== "string" || !SERVER.test(serverUrl)) return null;
  if (typeof repo !== "string" || !REPO.test(repo) || repo.split("/").some((part) => /^\.+$/.test(part))) return null;
  return `${serverUrl}/${repo}/actions/runs/${number}`;
}

// A link read back from a file. It is kept only when it is a run's page in the form runPage writes.
export function readRunPage(value) {
  const found = typeof value === "string" ? value.match(/^(https:\/\/[^/]+)\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)$/) : null;
  return found ? runPage({ serverUrl: found[1], repo: found[2], runId: found[3] }) : null;
}

// Built by the gate when it decides. `checks` is the result file the checks job left, or null.
// `jobResult` is what GitHub says about that job. `testedCommit` is the commit that job noted when it had
// checked out, before the check command ran. `headCommit` is the pull request's head, read from GitHub now.
// `pullRequest` is its number, and an empty one means that no pull request was opened.
// A value that is missing or does not fit stays null. Nothing here guesses one value from another.
export function checkEvidence({ checks, jobResult, testedCommit, headCommit, pullRequest, serverUrl, repo, decidedAt }) {
  const number = pullRequestNumber(pullRequest);
  return {
    decided_at: utcTime(decidedAt),
    pull_request: {
      opened: number !== null ? true : pullRequest === "" ? false : null,
      number,
      head_commit: fullCommit(headCommit),
      checks_page: checksPage({ serverUrl, repo, pullRequest }),
    },
    checks: [
      {
        ...FACTORY_CHECK,
        tested_commit: fullCommit(testedCommit),
        started_at: utcTime(checks?.started_at),
        finished_at: utcTime(checks?.finished_at),
        outcome: outcomeOf(checks, jobResult),
      },
    ],
    // The factory's own exit code says nothing about the repo's CI, so this never depends on it.
    repo_ci: "not_read",
  };
}

// Reads evidence back, from the gate's file or from a record. A record written before version 4 has none,
// and a damaged one may hold anything. Whatever is missing or does not fit reads as unknown.
// Nothing is filled in from the rest of the record, so an older "checks passed" never becomes a tested commit.
export function readCheckEvidence(value) {
  const given = isObject(value) ? value : {};
  const pull = isObject(given.pull_request) ? given.pull_request : {};
  const number = pullRequestNumber(pull.number);
  const page = typeof pull.checks_page === "string" ? pull.checks_page.match(/^(https:\/\/[^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)\/checks$/) : null;
  return {
    decided_at: utcTime(given.decided_at),
    pull_request: {
      opened: number !== null ? true : pull.opened === false ? false : null,
      number,
      head_commit: fullCommit(pull.head_commit),
      // A link is kept only when it points at this pull request.
      checks_page: page && number !== null && Number(page[3]) === number ? checksPage({ serverUrl: page[1], repo: page[2], pullRequest: number }) : null,
    },
    checks: (Array.isArray(given.checks) ? given.checks : []).filter((entry) => isObject(entry) && isCodeWord(entry.name) && isCodeWord(entry.source)).map(readCheck),
    repo_ci: given.repo_ci === "not_read" ? "not_read" : "unknown",
  };
}

// The factory check command's entry in evidence that has been read. When there is none, every field is unknown.
export function factoryCheck(evidence) {
  const found = (evidence?.checks ?? []).find((entry) => entry.name === FACTORY_CHECK.name && entry.source === FACTORY_CHECK.source);
  return found ?? { ...FACTORY_CHECK, tested_commit: null, started_at: null, finished_at: null, outcome: "unknown" };
}

function readCheck(entry) {
  return {
    name: entry.name,
    source: entry.source,
    tested_commit: fullCommit(entry.tested_commit),
    started_at: utcTime(entry.started_at),
    finished_at: utcTime(entry.finished_at),
    outcome: OUTCOMES.includes(entry.outcome) ? entry.outcome : "unknown",
  };
}

function outcomeOf(checks, jobResult) {
  if (checks?.passed === true) return "passed";
  if (checks?.passed === false) return "failed";
  return jobResult === "skipped" ? "not_run" : "no_result";
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCodeWord(value) {
  return typeof value === "string" && CODE_WORD.test(value);
}
