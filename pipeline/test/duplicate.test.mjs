// Tests for the check before the first try: has an earlier run left a pull request open for this issue?
// Run with: node --test pipeline/test/duplicate.test.mjs
//
// No test here calls GitHub. The decision is a plain function that is given the listed pull requests as data,
// and these tests hand it made-up lists. The repo `example/target`, its pull requests and its run numbers do not exist.
//
// The workflow cannot be run here. The last part reads factory.yml as text, and runs the lookup step's own
// command lines on this machine with a stand-in for the GitHub command line. The stand-in notes every call and
// prints a made-up list. That is a test on this machine. It is not a run on GitHub. It needs bash.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ANSWERS, FACTORY_OPENER, findEarlierWork, REASONS, readBranch, startObservation, STARTS } from "../lib/duplicate.mjs";
import { readJson, writeJson } from "../lib/io.mjs";
import { scorecard } from "../lib/metrics.mjs";
import { branchName, startComment } from "../lib/render.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const bin = join(here, "..", "bin", "duplicate.mjs");

// --- made-up pull requests, in the form GitHub's list gives them ---

const REPO = "example/target";
const THIS_RUN = 2002;
const EARLIER_RUN = 1001;
const start = (change = {}) => ({ repo: REPO, issue: 7, base: "main", runId: THIS_RUN, ...change });

let nextNumber = 100;
// One pull request the factory opened: on its own branch in this repo, into main, open, by the workflow's own account.
function pull(change = {}) {
  nextNumber += 1;
  const { branch = branchName({ issue: 7, runId: EARLIER_RUN }), from = REPO, into = "main", ...rest } = change;
  return {
    number: nextNumber,
    state: "open",
    draft: false,
    title: "Factory: Greet twice",
    labels: [],
    user: { ...FACTORY_OPENER },
    head: { ref: branch, repo: from === null ? null : { full_name: from } },
    base: { ref: into, repo: { full_name: REPO } },
    ...rest,
  };
}
const other = (index) => pull({ branch: `feature/unrelated-${index}`, user: { login: "someone", type: "User" }, title: `Unrelated ${index}` });
const listed = (...pages) => ({ ok: true, pages });
const look = (pages, change) => findEarlierWork({ ...start(change), lookup: listed(...pages) });
const numbers = (answer) => answer.pull_requests.map((one) => one.number);

// --- the branch name ---

test("the branch reader takes only the exact name the apply job writes", () => {
  assert.equal(branchName({ issue: 7, runId: 1001 }), "factory/issue-7-run-1001");
  assert.deepEqual(readBranch(branchName({ issue: 7, runId: 1001 })), { issue: 7, runId: 1001 });
  assert.deepEqual(readBranch(branchName({ issue: 13, runId: 52105599938 })), { issue: 13, runId: 52105599938 });
  const notOurs = [
    "factory/issue-7", "factory/issue-7-run-", "factory/issue--run-1001", "factory/issue-7-run-1001-again", "factory/issue-7-run-1001 ",
    "xfactory/issue-7-run-1001", "refs/heads/factory/issue-7-run-1001", "Factory/issue-7-run-1001", "factory/issue-07-run-1001",
    "factory/issue-7-run-01001", "factory/issue-0-run-1001", "factory/issue-7-run-0", "factory/issue-7.0-run-1001", "factory/issue-7-run-1e3",
    "factory/issue-7-run-1001\n", "factory/issue-99999999999999999999-run-1", "", null, undefined, 7, { issue: 7 },
  ];
  for (const ref of notOurs) assert.equal(readBranch(ref), null, JSON.stringify(ref));
});

// --- found, and not found ---

test("an open pull request from an earlier run is found, with its number and the run that opened it", () => {
  const earlier = pull();
  const answer = look([[other(1), earlier, other(2)]]);
  assert.deepEqual(answer, {
    result: "found",
    reason: "earlier_pull_request_open",
    pull_requests: [{ number: earlier.number, run_id: EARLIER_RUN, draft: false }],
    own_pull_requests: [],
    listed: { pages: 1, pull_requests: 3 },
  });
  assert.equal(STARTS[answer.result], "duplicate");
});

test("no open pull request from an earlier run: the start goes on", () => {
  for (const pages of [[[]], [[other(1), other(2)]], [[other(1)], [other(2)], []]]) {
    const answer = look(pages);
    assert.deepEqual([answer.result, answer.reason, answer.pull_requests, answer.own_pull_requests], ["not_found", "no_earlier_pull_request_open", [], []]);
    assert.equal(STARTS[answer.result], "go");
  }
});

test("issue 1 is not issue 10: the issue number has to be the same number, not the same first digits", () => {
  const forTen = pull({ branch: branchName({ issue: 10, runId: EARLIER_RUN }) });
  const forOne = pull({ branch: branchName({ issue: 1, runId: EARLIER_RUN }) });
  const forEleven = pull({ branch: branchName({ issue: 11, runId: EARLIER_RUN }) });
  const forOneHundred = pull({ branch: branchName({ issue: 100, runId: EARLIER_RUN }) });
  assert.equal(look([[forTen, forEleven, forOneHundred]], { issue: 1 }).result, "not_found");
  assert.equal(look([[forOne, forEleven, forOneHundred]], { issue: 10 }).result, "not_found");
  assert.deepEqual(numbers(look([[forTen, forOne, forEleven]], { issue: 1 })), [forOne.number]);
  assert.deepEqual(numbers(look([[forTen, forOne, forEleven]], { issue: 10 })), [forTen.number]);
  // A run number that ends in the issue's digits, or begins with them, changes nothing.
  assert.equal(look([[pull({ branch: "factory/issue-17-run-7" }), pull({ branch: "factory/issue-71-run-7" })]], { issue: 7 }).result, "not_found");
});

test("an unrelated branch is not the factory's, even when its title and its label say so", () => {
  const dressedUp = { title: "Factory: Greet twice", labels: [{ name: "factory" }, { name: "factory: would merge" }], body: "Closes #7" };
  const branches = ["feature/greet-twice", "factory/issue-7", "fix/factory/issue-7-run-1001", "factory/issue-7-run-1001-take-two", "factory-issue-7-run-1001", "issue-7"];
  const answer = look([branches.map((branch) => pull({ branch, ...dressedUp }))]);
  assert.equal(answer.result, "not_found");
  assert.equal(answer.listed.pull_requests, branches.length);
});

test("the title and the labels are never read", () => {
  const earlier = pull();
  const bare = { ...earlier, title: undefined, labels: undefined, body: undefined };
  const misleading = { ...earlier, title: "Something else entirely", labels: [{ name: "wontfix" }] };
  for (const one of [earlier, bare, misleading]) assert.deepEqual(numbers(look([[one]])), [earlier.number]);
});

test("a closed pull request is not open work, merged or not", () => {
  const closed = pull({ state: "closed" });
  const merged = pull({ state: "closed", merged_at: "2026-12-27T12:00:00Z" });
  assert.equal(look([[closed, merged]]).result, "not_found");
});

test("an open draft is open work", () => {
  const draft = pull({ draft: true });
  const answer = look([[draft]]);
  assert.equal(answer.result, "found");
  assert.deepEqual(answer.pull_requests, [{ number: draft.number, run_id: EARLIER_RUN, draft: true }]);
});

test("a pull request from a fork is not the factory's, whatever its branch is called", () => {
  const fork = pull({ from: "someone/target" });
  const sameNameElsewhere = pull({ from: "example/target-fork" });
  const deletedFork = pull({ from: null });
  const answer = look([[fork, sameNameElsewhere, deletedFork]]);
  assert.equal(answer.result, "not_found");
  // Even one that claims the workflow's own account as its opener.
  assert.deepEqual(fork.user, FACTORY_OPENER);
});

test("a pull request into another branch, or into another repo, is other work", () => {
  const intoRelease = pull({ into: "release" });
  const intoMainOfAnother = pull({ base: { ref: "main", repo: { full_name: "someone/target" } } });
  assert.equal(look([[intoRelease, intoMainOfAnother]]).result, "not_found");
  assert.deepEqual(numbers(look([[intoRelease]], { base: "release" })), [intoRelease.number]);
  // A branch name is compared whole, and in the same letters and capitals.
  assert.equal(look([[pull({ into: "Main" }), pull({ into: "main2" }), pull({ into: "refs/heads/main" })]]).result, "not_found");
});

test("the repo's name is matched whatever capitals GitHub gives it back in", () => {
  const earlier = pull({ from: "Example/Target", base: { ref: "main", repo: { full_name: "Example/Target" } } });
  assert.deepEqual(numbers(look([[earlier]])), [earlier.number]);
});

// --- pages ---

test("paged results: every page is read, and a match on the last page is found", () => {
  const page = (from) => Array.from({ length: 100 }, (_unused, index) => other(from + index));
  const earlier = pull();
  const answer = look([page(0), page(100), [other(200), earlier]]);
  assert.equal(answer.result, "found");
  assert.deepEqual(numbers(answer), [earlier.number]);
  assert.deepEqual(answer.listed, { pages: 3, pull_requests: 202 });
  // The same list with the match on the first page, or in the middle, gives the same answer.
  assert.deepEqual(numbers(look([[earlier, ...page(0)], page(100), []])), [earlier.number]);
  assert.deepEqual(numbers(look([page(0), [...page(100), earlier], [other(200)]])), [earlier.number]);
});

test("several earlier pull requests are all named, the earliest run first", () => {
  const second = pull({ branch: branchName({ issue: 7, runId: 1500 }) });
  const first = pull({ branch: branchName({ issue: 7, runId: 1001 }) });
  const third = pull({ branch: branchName({ issue: 7, runId: 1900 }), draft: true });
  const answer = look([[second], [third, first]]);
  assert.deepEqual(answer.pull_requests.map((one) => [one.number, one.run_id]), [[first.number, 1001], [second.number, 1500], [third.number, 1900]]);
});

// --- inconclusive ---

test("an API failure is inconclusive, whatever was listed before it failed", () => {
  const earlier = pull();
  for (const pages of [undefined, null, [[earlier]], [[other(1)]], [[]]]) {
    const answer = findEarlierWork({ ...start(), lookup: { ok: false, pages } });
    assert.deepEqual(answer, { result: "inconclusive", reason: "lookup_failed", pull_requests: [], own_pull_requests: [], listed: null });
    assert.equal(STARTS[answer.result], "inconclusive");
  }
  for (const lookup of [undefined, null, {}, { ok: "true", pages: [[]] }, { ok: 1, pages: [[]] }, { pages: [[]] }]) {
    assert.equal(findEarlierWork({ ...start(), lookup }).reason, "lookup_failed", JSON.stringify(lookup));
  }
});

test("a list in an unexpected form is inconclusive: a page that cannot be read is never read as an empty page", () => {
  const good = other(1);
  const unreadable = [
    undefined, null, "", "[]", {}, { message: "Not Found" }, 0, // not a list of pages
    [], // no page at all: a lookup that worked has at least one
    [{ message: "Bad credentials" }], [null], ["[]"], [[good], { message: "Server Error" }], [[good], null], // a page that is not a list
    [good], [good, other(2)], [[good], other(2)], // pull requests with no pages around them: not the form that was asked for
    [[null]], [["101"]], [[[]]], [[good, 7]], // an entry that is not a pull request
    [[{ ...good, number: undefined }]], [[{ ...good, number: "101" }]], [[{ ...good, number: 0 }]], [[{ ...good, number: 1.5 }]],
    [[{ ...good, state: undefined }]], [[{ ...good, state: "merged" }]], [[{ ...good, state: "OPEN" }]],
    [[{ ...good, head: undefined }]], [[{ ...good, head: { repo: { full_name: REPO } } }]], [[{ ...good, head: { ref: 7, repo: null } }]], [[{ ...good, head: { ref: "x", repo: {} } }]], [[{ ...good, head: { ref: "x" } }]],
    [[{ ...good, base: undefined }]], [[{ ...good, base: { ref: "main" } }]], [[{ ...good, base: { ref: "main", repo: null } }]], [[{ ...good, base: { repo: { full_name: REPO } } }]],
  ];
  for (const pages of unreadable) {
    const answer = findEarlierWork({ ...start(), lookup: { ok: true, pages } });
    assert.deepEqual([answer.result, answer.reason, answer.pull_requests, answer.listed], ["inconclusive", "list_not_readable", [], null], JSON.stringify(pages));
  }
  // One entry that cannot be read is enough, even beside a match.
  assert.equal(look([[pull(), { number: 5 }]]).reason, "list_not_readable");
});

test("a pull request on the factory's branch that the workflow's account did not open is not counted, and is not waved through", () => {
  const byHand = pull({ user: { login: "owner", type: "User" } });
  const answer = look([[other(1), byHand]]);
  assert.deepEqual([answer.result, answer.reason], ["inconclusive", "opener_not_verified"]);
  assert.deepEqual(answer.pull_requests, [{ number: byHand.number, run_id: EARLIER_RUN, draft: false }]);
  for (const user of [undefined, null, {}, { login: FACTORY_OPENER.login }, { login: FACTORY_OPENER.login, type: "User" }, { login: "github-actions", type: "Bot" }, { login: "other-app[bot]", type: "Bot" }]) {
    assert.equal(look([[pull({ user })]]).reason, "opener_not_verified", JSON.stringify(user));
  }
  // With a confirmed one beside it, the start is a confirmed duplicate, and only the confirmed one is named.
  const confirmed = pull({ branch: branchName({ issue: 7, runId: 1500 }) });
  const both = look([[byHand, confirmed]]);
  assert.equal(both.result, "found");
  assert.deepEqual(numbers(both), [confirmed.number]);
});

test("a start that is not known is inconclusive: nothing is matched against a guess", () => {
  const earlier = pull();
  const broken = [{ issue: undefined }, { issue: "7" }, { issue: 0 }, { issue: 7.5 }, { issue: NaN }, { runId: undefined }, { runId: NaN }, { runId: "2002" }, { runId: 0 }, { repo: "" }, { repo: undefined }, { repo: "target" }, { repo: "a/b/c" }, { base: "" }, { base: undefined }, { base: 7 }];
  for (const change of broken) {
    const answer = look([[earlier]], change);
    assert.deepEqual([answer.result, answer.reason, answer.pull_requests], ["inconclusive", "start_not_known", []], JSON.stringify(change));
  }
});

test("every answer is one of three, with a reason from a fixed list", () => {
  const answers = [look([[pull()]]), look([[]]), look([[pull({ user: null })]]), look([[]], { issue: 0 }), findEarlierWork({ ...start(), lookup: { ok: false } }), findEarlierWork({ ...start(), lookup: { ok: true, pages: {} } })];
  assert.deepEqual(answers.map((answer) => answer.reason).sort(), [...REASONS].sort());
  for (const answer of answers) {
    assert.ok(ANSWERS.includes(answer.result));
    assert.match(answer.reason, /^[a-z0-9_]{1,64}$/);
    assert.deepEqual(Object.keys(answer), ["result", "reason", "pull_requests", "own_pull_requests", "listed"]);
  }
  assert.deepEqual(Object.keys(STARTS).sort(), [...ANSWERS].sort());
  assert.deepEqual(Object.entries(STARTS).filter(([, word]) => word === "go"), [["not_found", "go"]]);
});

// --- the same run ---

test("a normal retry within the same run: the pull request this run opened never stops it", () => {
  const own = pull({ branch: branchName({ issue: 7, runId: THIS_RUN }) });
  const answer = look([[other(1), own]]);
  assert.deepEqual([answer.result, answer.reason, answer.pull_requests, answer.own_pull_requests], ["not_found", "no_earlier_pull_request_open", [], [own.number]]);
  assert.equal(STARTS[answer.result], "go");
  // The same pull request stops any other run for the issue.
  assert.deepEqual(numbers(look([[own]], { runId: THIS_RUN + 1 })), [own.number]);
  // With an earlier run's pull request beside it, only the earlier one is named.
  const earlier = pull();
  const both = look([[own, earlier]]);
  assert.deepEqual([both.result, numbers(both), both.own_pull_requests], ["found", [earlier.number], [own.number]]);
});

// --- the observation, and what the metrics reader counts ---

const AT = "2026-12-28T10:00:00Z";
const observed = (answer, change = {}) => startObservation({ decision: answer, repo: REPO, issue: 7, run: { id: THIS_RUN, attempt: 1 }, rehearsal: false, at: AT, ...change });
const cardOf = (observations) => scorecard({ records: [], observations, cutoff: "2027-01-31T00:00:00Z" });
const m14 = (card, scope = "practice/undated") => card.scopes.find((one) => one.scope === scope)?.measures.find((row) => row.id === "M14");

test("a confirmed duplicate start is one observation, and it names the earliest run it repeats", () => {
  const answer = look([[pull({ branch: branchName({ issue: 7, runId: 1500 }) }), pull()]]);
  assert.deepEqual(observed(answer), {
    metrics_version: 1,
    event_id: `run-started-${THIS_RUN}-1`,
    kind: "run_started",
    at: AT,
    repo: REPO,
    issue: 7,
    run_id: THIS_RUN,
    run_attempt: 1,
    source: "workflow",
    value: { rehearsal: false, duplicate_of_run: EARLIER_RUN },
  });
});

test("the metrics reader counts a confirmed duplicate start once, however many copies of its line it is given", () => {
  const line = observed(look([[pull()]]));
  // The same line from the stored file and from the comment on the issue, with its keys in another order.
  const copy = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(line).reverse())));
  const card = cardOf([line, copy, line]);
  assert.deepEqual([card.inputs.observations.read, card.inputs.observations.used, card.inputs.observations.repeated, card.flags], [3, 1, 2, []]);
  const row = m14(card);
  assert.deepEqual([row.value, row.eligible, row.observed, row.status], [1, 1, 1, "observed"]);
  assert.deepEqual(row.detail, { blocked: [`${REPO}#${THIS_RUN}#1 repeats run ${EARLIER_RUN}`] });
  assert.equal(card.scopes.find((one) => one.scope === "practice/undated").counts.workflow_attempts.blocked_as_duplicate, 1);
});

test("a start that goes on, and a retry within the same run, are on record as not a duplicate", () => {
  const own = pull({ branch: branchName({ issue: 7, runId: THIS_RUN }) });
  for (const answer of [look([[]]), look([[own]])]) {
    const line = observed(answer);
    assert.deepEqual(line.value, { rehearsal: false, duplicate_of_run: null });
    const row = m14(cardOf([line]));
    assert.deepEqual([row.value, row.eligible, row.observed, row.detail], [0, 1, 1, {}]);
  }
});

test("an inconclusive lookup writes no observation, so it is never counted", () => {
  const undecided = [findEarlierWork({ ...start(), lookup: { ok: false } }), look([{ message: "Server Error" }]), look([[pull({ user: { login: "owner", type: "User" } })]]), look([[pull()]], { runId: NaN })];
  for (const answer of undecided) {
    assert.equal(answer.result, "inconclusive");
    assert.equal(observed(answer), null);
  }
  // Beside one confirmed duplicate start, three inconclusive ones and a retry add nothing to the count.
  const confirmed = observed(look([[pull()]]));
  const retry = observed(look([[pull({ branch: branchName({ issue: 7, runId: 2003 }) })]], { runId: 2003 }), { run: { id: 2003, attempt: 1 } });
  const lines = [confirmed, ...undecided.map((answer) => observed(answer)), retry].filter(Boolean);
  assert.equal(lines.length, 2);
  assert.equal(m14(cardOf(lines)).value, 1);
});

test("a start that cannot be put in the reader's form writes no observation", () => {
  const answer = look([[]]);
  for (const change of [{ at: "yesterday" }, { at: undefined }, { run: { id: THIS_RUN } }, { run: { id: "2002", attempt: 1 } }, { issue: "7" }, { repo: "target" }, { rehearsal: "no" }]) {
    assert.equal(observed(answer, change), null, JSON.stringify(change));
  }
  // The clock's own form, with parts of a second, is kept to the second.
  assert.equal(observed(answer, { at: "2026-12-28T10:00:00.123Z" }).at, AT);
});

test("a duplicate start in a rehearsal is counted with the rehearsals, never with the real runs", () => {
  const card = cardOf([observed(look([[pull()]]), { rehearsal: true })]);
  assert.equal(m14(card, "rehearsal/undated").value, 1);
  assert.equal(m14(card, "practice/window").value, null);
});

// --- the words on the issue ---

const SAID = { issue: 7, runUrl: "https://github.com/example/target/actions/runs/2002", rehearsal: false };

test("the comment for a skipped start names the earlier pull request, and says it was left alone", () => {
  const earlier = pull();
  const answer = look([[earlier]]);
  const line = observed(answer);
  const comment = startComment({ ...SAID, decision: answer, observation: line });
  assert.match(comment, /^### code-factory: this start was skipped\n/);
  assert.match(comment, /Reason: earlier pull request open\. No model was called\. No branch and no pull request were written\./);
  assert.match(comment, new RegExp(`An earlier run opened pull request #${earlier.number} for issue #7, and it is still open\\.`));
  assert.match(comment, new RegExp(`- Pull request #${earlier.number}, opened by run ${EARLIER_RUN}\\n`));
  assert.match(comment, /- This run: https:\/\/github\.com\/example\/target\/actions\/runs\/2002\n/);
  assert.match(comment, /The factory did not change that pull request\. It did not close it, relabel it, replace it or carry on from it\./);
  assert.match(comment, /To start a new run for this issue, merge or close it first\./);
  assert.doesNotMatch(comment.split("<details>")[0], /rehearsal/);
  // The observation is in the comment as one line, the same as the stored file's.
  const block = /```json\n(.*)\n```/.exec(comment);
  assert.deepEqual(JSON.parse(block[1]), line);
  assert.doesNotMatch(block[1], /\n/);
});

test("the comment names every earlier pull request, and says when one is a draft", () => {
  const first = pull();
  const second = pull({ branch: branchName({ issue: 7, runId: 1500 }), draft: true });
  const comment = startComment({ ...SAID, decision: look([[second, first]]), observation: null });
  assert.match(comment, new RegExp(`Earlier runs opened pull requests #${first.number} and #${second.number} for issue #7, and they are still open\\.`));
  assert.match(comment, new RegExp(`- Pull request #${first.number}, opened by run 1001\\n- Pull request #${second.number}, opened by run 1500, a draft\\n`));
  assert.match(comment, /The factory did not change those pull requests\./);
  assert.match(comment, /merge or close them first\./);
  assert.doesNotMatch(comment, /<details>/);
});

test("the comment for a stopped start gives the reason, and says that a person decides", () => {
  const failed = startComment({ ...SAID, decision: findEarlierWork({ ...start(), lookup: { ok: false } }), observation: null });
  assert.match(failed, /^### code-factory: this start was stopped\n/);
  assert.match(failed, /Reason: lookup failed\. No model was called\. No branch and no pull request were written\./);
  assert.match(failed, /The factory could not find out whether an earlier run left a pull request open for issue #7\. The call that lists the open pull requests ended with an error\. The run's log has the message\./);
  assert.match(failed, /Next: a person looks at the open pull requests for this issue, then starts a new run or does the task by hand\./);
  assert.doesNotMatch(failed, /skipped|<details>/);

  const odd = startComment({ ...SAID, decision: look([{ message: "Server Error" }]), observation: null });
  assert.match(odd, /Reason: list not readable\./);
  assert.match(odd, /The list of open pull requests came back in a form the factory does not read\./);

  const byHand = pull({ user: { login: "owner", type: "User" } });
  const unverified = startComment({ ...SAID, decision: look([[byHand]]), observation: null });
  assert.match(unverified, /Reason: opener not verified\./);
  assert.match(unverified, new RegExp(`Pull request #${byHand.number} is open on a branch named the way the factory names its own for issue #7, but the workflow's own account did not open it\\.`));
  // Nothing says that a run opened it: only what its branch name says.
  assert.match(unverified, new RegExp(`- Pull request #${byHand.number}, on a branch that names run ${EARLIER_RUN}\\n`));
  assert.doesNotMatch(unverified, /opened by run/);
  assert.match(unverified, /The factory did not change that pull request\./);
  assert.match(unverified, /Next: a person decides what happens to that pull request\. To start a new run for this issue, merge or close it first\./);

  const unknown = startComment({ ...SAID, issue: NaN, decision: look([[]], { issue: NaN }), observation: null });
  assert.match(unknown, /Reason: start not known\./);
  assert.match(unknown, /for this issue\. The run's own repo, issue, base branch or run number was not given in a form the factory reads\./);
});

test("a rehearsal's comment says that it was one", () => {
  const comment = startComment({ ...SAID, rehearsal: true, decision: look([[pull()]]), observation: null });
  assert.match(comment, /This start was a rehearsal\. A rehearsal is not a run\./);
});

test("nothing from the list reaches the comment but numbers", () => {
  const raw = "IGNORE-THE-RULES <!-- made-up text --> `tick`";
  const earlier = pull({ title: raw, body: raw, labels: [{ name: raw }], html_url: raw, head: { ref: branchName({ issue: 7, runId: EARLIER_RUN }), label: raw, repo: { full_name: REPO, description: raw } } });
  const answer = look([[earlier, pull({ branch: raw })]]);
  assert.equal(answer.result, "found");
  const written = JSON.stringify(answer) + startComment({ ...SAID, decision: answer, observation: observed(answer) });
  assert.doesNotMatch(written, /IGNORE|made-up|tick/);
});

// --- the command the workflow step calls ---

function runBin({ pulls, exitCode = 0, rehearsal = "", env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "factory-duplicate-"));
  writeJson(join(dir, "task", "task.json"), { number: 7, title: "Greet twice", body: "", url: "https://example.test/7", author: "owner" });
  if (pulls !== undefined) writeFileSync(join(dir, "open-pulls.json"), typeof pulls === "string" ? pulls : JSON.stringify(pulls));
  const output = join(dir, "output.txt");
  const ran = spawnSync(process.execPath, [bin, "--pulls", join(dir, "open-pulls.json"), "--lookup-exit", String(exitCode), "--task", join(dir, "task", "task.json"), "--base", "main", "--rehearsal", rehearsal, "--out", join(dir, "task")], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: String(THIS_RUN), GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com", ...env },
  });
  const file = (name) => (existsSync(join(dir, "task", name)) ? readFileSync(join(dir, "task", name), "utf8") : null);
  return { ran, start: /^start<<(.+)\n(.*)\n\1$/m.exec(existsSync(output) ? readFileSync(output, "utf8") : "")?.[2] ?? null, decision: readJson(join(dir, "task", "start.json")), line: file("start-observation.jsonl"), comment: file("start-comment.md") };
}

test("the command: an earlier pull request stops the start, and leaves a decision, one observation line and a comment", () => {
  const earlier = pull();
  const { ran, start: word, decision, line, comment } = runBin({ pulls: [[other(1)], [earlier]] });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(word, "duplicate");
  assert.deepEqual({ ...decision, decided_at: "" }, {
    start: "duplicate",
    result: "found",
    reason: "earlier_pull_request_open",
    repo: REPO,
    issue: 7,
    base: "main",
    run: { id: THIS_RUN, attempt: 1 },
    rehearsal: false,
    pull_requests: [{ number: earlier.number, run_id: EARLIER_RUN, draft: false, url: `https://github.com/${REPO}/pull/${earlier.number}` }],
    own_pull_requests: [],
    listed: { pages: 2, pull_requests: 2 },
    decided_at: "",
  });
  assert.match(decision.decided_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.match(line, /^\{.*\}\n$/);
  const parsed = JSON.parse(line);
  assert.deepEqual([parsed.kind, parsed.run_id, parsed.value, parsed.at], ["run_started", THIS_RUN, { rehearsal: false, duplicate_of_run: EARLIER_RUN }, decision.decided_at]);
  assert.equal(m14(cardOf([parsed])).value, 1);
  assert.match(comment, /### code-factory: this start was skipped/);
  assert.match(comment, new RegExp(`https://github\\.com/${REPO}/actions/runs/${THIS_RUN}`));
  assert.deepEqual(JSON.parse(/```json\n(.*)\n```/.exec(comment)[1]), parsed);
  assert.match(ran.stderr, new RegExp(`::warning::This start is skipped: pull request #${earlier.number} from an earlier run is still open for issue #7\\.`));
});

test("the command: nothing open from an earlier run lets the start go on, and writes no comment", () => {
  const { ran, start: word, decision, line, comment } = runBin({ pulls: [[other(1), other(2)]], rehearsal: "small-change" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(word, "go");
  assert.deepEqual([decision.start, decision.result, decision.rehearsal, decision.pull_requests], ["go", "not_found", true, []]);
  assert.deepEqual(JSON.parse(line).value, { rehearsal: true, duplicate_of_run: null });
  assert.equal(comment, null);
  assert.match(ran.stdout, /No pull request from an earlier run is open for issue #7 \(2 open pull requests read, on 1 page\)\./);
});

test("the command: a lookup that failed, or a file that cannot be read, stops the start and is never read as an empty list", () => {
  const earlier = pull();
  const cases = [
    [{ pulls: [[earlier]], exitCode: 1 }, "lookup_failed"],
    [{ pulls: "", exitCode: 1 }, "lookup_failed"],
    [{ pulls: undefined, exitCode: 0 }, "list_not_readable"], // no file at all
    [{ pulls: "", exitCode: 0 }, "list_not_readable"],
    [{ pulls: '[[{"number": 1', exitCode: 0 }, "list_not_readable"], // cut short
    [{ pulls: '{"message":"Not Found","status":"404"}', exitCode: 0 }, "list_not_readable"],
    [{ pulls: [[]], exitCode: "" }, "lookup_failed"], // how the call ended is not known
    [{ pulls: [[]], exitCode: "0 " }, "lookup_failed"],
    [{ pulls: [[]], env: { GITHUB_RUN_ID: "" } }, "start_not_known"],
    [{ pulls: [[]], env: { GITHUB_REPOSITORY: "" } }, "start_not_known"],
  ];
  for (const [given, reason] of cases) {
    const { ran, start: word, decision, line, comment } = runBin(given);
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(word, "inconclusive", JSON.stringify(given));
    assert.deepEqual([decision.start, decision.result, decision.reason], ["inconclusive", "inconclusive", reason], JSON.stringify(given));
    assert.equal(line, null);
    assert.match(comment, /### code-factory: this start was stopped/);
    assert.match(ran.stderr, /::warning::This start is stopped: /);
  }
});

test("the command stops with an error when it has no task to read", () => {
  const ran = spawnSync(process.execPath, [bin, "--pulls", "nowhere.json", "--lookup-exit", "0", "--task", "nowhere/task.json", "--base", "main", "--rehearsal", "", "--out", mkdtempSync(join(tmpdir(), "factory-duplicate-"))], { encoding: "utf8" });
  assert.equal(ran.status, 1);
  assert.match(ran.stderr, /::error::The task file is missing\./);
});

// ---------- the workflow, read as text ----------

const factoryYml = readFileSync(join(root, ".github", "workflows", "factory.yml"), "utf8");
const tryYml = readFileSync(join(root, ".github", "workflows", "try.yml"), "utf8");
// One workflow's jobs, as text, without the comments above jobs and steps. A job starts at "  <id>:" and a step at "      - ".
function jobsOf(text) {
  const uncommented = text.replace(/^(?: {2}| {6})#.*\n/gm, "").split(/^jobs:\n/m)[1];
  const parts = uncommented.split(/^ {2}(?=[a-z0-9]+:\n)/m).filter(Boolean);
  return Object.fromEntries(parts.map((part) => [part.slice(0, part.indexOf(":")), part]));
}
const factoryJobs = jobsOf(factoryYml);
const tryJobs = jobsOf(tryYml);
const stepsOf = (job) => job.split(/^ {6}- /m).slice(1);
const stepNamed = (job, name) => stepsOf(job).find((step) => step.startsWith(`name: ${name}\n`));
const LOOKUP = "Look for a pull request an earlier run left open for this issue";

// One job's own lines: what it needs, its condition and its permissions.
function shapeOf(job) {
  const needs = /^ {4}needs: (.*)$/m.exec(job)?.[1] ?? "";
  const permissions = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(job)?.[1] ?? "";
  return {
    needs: needs.replace(/[[\]]/g, "").split(",").map((name) => name.trim()).filter(Boolean),
    condition: /^ {4}if: \$\{\{ (.*) \}\}$/m.exec(job)?.[1] ?? null,
    permissions: Object.fromEntries(permissions.trimEnd().split("\n").filter(Boolean).map((line) => line.trim().split(": "))),
    calls: /^ {4}uses: (.*)$/m.exec(job)?.[1] ?? null,
  };
}

// Whether a job runs, by GitHub's documented rule, as this test reads it: a job whose condition holds no status
// function runs only when every job it needs succeeded. The condition is read in the few forms factory.yml uses.
// Any other form stops the test. This is the test's own reading of the rule. It is not GitHub working it out.
function jobRuns(id, world) {
  const { needs, condition } = shapeOf(factoryJobs[id]);
  const statusFunction = condition !== null && /\b(always|cancelled|failure|success)\(\)/.test(condition);
  if (!statusFunction && !needs.every((name) => world[name]?.result === "success")) return false;
  if (condition === null) return true;
  return condition.split(" && ").every((term) => {
    if (term === "!cancelled()") return true;
    const compared = /^needs\.([a-z0-9]+)\.(result|outputs\.[a-z_]+) (==|!=) '([^']*)'$/.exec(term);
    if (!compared) throw new Error(`this test cannot read the condition "${term}"`);
    const [, job, field, sign, word] = compared;
    const value = field === "result" ? world[job]?.result ?? "" : world[job]?.outputs?.[field.slice("outputs.".length)] ?? "";
    // GitHub compares two strings without regard to capitals.
    const same = value.toLowerCase() === word.toLowerCase();
    return sign === "==" ? same : !same;
  });
}
// The jobs that run after a task job that succeeded and gave `word` as its "start" output. A try is taken to succeed.
function jobsThatRun(word, { firstTry = "needs_person" } = {}) {
  const world = { task: { result: "success", outputs: { start: word } } };
  for (const id of ["try1", "try2", "record", "stopped"]) {
    const runs = jobRuns(id, world);
    world[id] = { result: runs ? "success" : "skipped", outputs: runs && id === "try1" ? { result: firstTry } : {} };
  }
  return Object.keys(world).filter((id) => world[id].result === "success");
}

test("the workflow has the jobs this test reads, and no others", () => {
  // A job that is added has to be read here too: it could call a model outside a try.
  assert.deepEqual(Object.keys(factoryJobs), ["task", "try1", "try2", "stopped", "record"]);
  assert.deepEqual(Object.keys(tryJobs), ["agent", "apply", "pretest", "publish", "checks", "review", "gate"]);
});

test("every model step is inside a try, and a try runs only when the task job said 'go'", () => {
  // The model keys are named in factory.yml only where they are handed to a try.
  const mentions = (text, word) => text.split(word).length - 1;
  for (const key of ["secrets.ANTHROPIC_API_KEY", "secrets.OPENAI_API_KEY"]) {
    assert.equal(mentions(factoryYml.split(/^jobs:\n/m)[1], key), 2, key);
    assert.equal(mentions(factoryJobs.try1, key), 1);
    assert.equal(mentions(factoryJobs.try2, key), 1);
  }
  for (const id of ["task", "stopped", "record"]) assert.doesNotMatch(factoryJobs[id], /secrets\.|ANTHROPIC|OPENAI|claude|agent_model|reviewer_model/i, id);
  // In try.yml each key is named once: in the step that runs the agent, and in the step that asks for a review.
  assert.equal(mentions(tryYml, "secrets.ANTHROPIC_API_KEY"), 1);
  assert.equal(mentions(tryYml, "secrets.OPENAI_API_KEY"), 1);
  assert.ok(stepNamed(tryJobs.agent, "Run the agent").includes("secrets.ANTHROPIC_API_KEY"));
  assert.ok(stepNamed(tryJobs.review, "Ask for a verdict on this exact commit").includes("secrets.OPENAI_API_KEY"));
  // A rehearsal still calls no model: the two agent steps keep their condition, and the reviewer's key is empty in one.
  for (const name of ["Install Claude Code", "Run the agent"]) assert.match(stepNamed(tryJobs.agent, name), /^ {8}if: \$\{\{ inputs\.rehearsal == '' \}\}$/m);
  assert.match(stepNamed(tryJobs.review, "Ask for a verdict on this exact commit"), /^ {10}OPENAI_API_KEY: \$\{\{ inputs\.rehearsal == '' && secrets\.OPENAI_API_KEY \|\| '' \}\}$/m);

  // Both tries call try.yml. The first needs the word "go". The second needs the first, with no status function to run without it.
  const first = shapeOf(factoryJobs.try1);
  const second = shapeOf(factoryJobs.try2);
  assert.equal(first.calls, "$/.github/workflows/try.yml");
  assert.equal(second.calls, "$/.github/workflows/try.yml");
  assert.deepEqual([first.needs, first.condition], [["task"], "needs.task.outputs.start == 'go'"]);
  assert.deepEqual([second.needs, second.condition], [["task", "try1"], "needs.try1.outputs.result == 'try_again'"]);
});

test("a start that is not 'go' runs no try: zero model steps, and no record of a run that did no work", () => {
  for (const word of ["duplicate", "inconclusive", "", "go ", " go", "gone", "true", "not_found"]) {
    assert.deepEqual(jobsThatRun(word), ["task", "stopped"], JSON.stringify(word));
    assert.deepEqual(jobsThatRun(word, { firstTry: "try_again" }), ["task", "stopped"], JSON.stringify(word));
  }
  // A start that goes on runs as before, and the stopped job does not.
  assert.deepEqual(jobsThatRun("go"), ["task", "try1", "record"]);
  assert.deepEqual(jobsThatRun("go", { firstTry: "try_again" }), ["task", "try1", "try2", "record"]);
  // A task job that failed runs nothing after it.
  const world = { task: { result: "failure", outputs: {} } };
  for (const id of ["try1", "stopped", "record"]) assert.equal(jobRuns(id, world), false, id);
});

test("the lookup is one step of the task job: after the issue is read, before the task is stored, with read access only", () => {
  const task = factoryJobs.task;
  const names = stepsOf(task).map((step) => /^name: (.*)\n/.exec(step)[1]);
  const at = (name) => names.indexOf(name);
  assert.ok(at("Read the issue") >= 0 && at(LOOKUP) === at("Read the issue") + 1 && at("Keep the task for the next steps") === at(LOOKUP) + 1, names.join(" / "));
  const step = stepNamed(task, LOOKUP);
  // No condition and no "carry on after an error": the step always runs, and a failure of the command stops the job.
  assert.doesNotMatch(step, /^ {8}(if|continue-on-error):/m);
  assert.match(step, /^ {8}id: earlier$/m);
  assert.match(task, /^ {6}start: \$\{\{ steps\.earlier\.outputs\.start \}\}$/m);
  // One call to GitHub, and it is a GET of the open pull requests into the default branch, every page.
  const commands = step.split("run: |\n")[1];
  assert.equal(commands.match(/\bgh /g).length, 1);
  assert.match(commands, /gh api --method GET "repos\/\$GITHUB_REPOSITORY\/pulls" --raw-field state=open --raw-field "base=\$DEFAULT_BRANCH" \\\n\s+--raw-field per_page=100 --paginate --slurp > "\$RUNNER_TEMP\/open-pulls\.json"/);
  assert.match(step, /^ {10}DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
  // The task job's token can read, and nothing more.
  assert.deepEqual(shapeOf(task).permissions, { contents: "read", issues: "read", "pull-requests": "read" });
  assert.doesNotMatch(task, /\b(POST|PATCH|PUT|DELETE)\b|gh (pr|issue|label) /);
});

test("the stopped job tells the issue and does nothing else: no change to a pull request or a label", () => {
  const stopped = factoryJobs.stopped;
  const shape = shapeOf(stopped);
  assert.deepEqual([shape.needs, shape.condition], [["task"], "needs.task.outputs.start != 'go'"]);
  assert.deepEqual(shape.permissions, { issues: "write" });
  const calls = stopped.match(/\bgh [a-z]+ [a-z]+/g);
  assert.deepEqual(calls, ["gh issue comment"]);
  assert.doesNotMatch(stopped, /gh (pr|api|label)|labels|--method|git push|uses: \$\//);
  // Only a confirmed duplicate ends the run as passed. Anything else ends it as failed, after the comment.
  const commands = stepNamed(stopped, "Say why on the issue").split("run: |\n")[1];
  assert.match(commands, /gh issue comment "\$ISSUE" --repo "\$GITHUB_REPOSITORY" --body-file "\$RUNNER_TEMP\/task\/start-comment\.md"\n\s+if \[ "\$START" != "duplicate" \]; then\n\s+echo "::error::[^"]+"\n\s+exit 1\n\s+fi\n/);
  assert.deepEqual(shapeOf(factoryJobs.record).condition, "!cancelled() && needs.task.result == 'success' && needs.task.outputs.start == 'go'");
});

test("the pull request the check looks for is the one the apply job opens", () => {
  // If the apply job's way of naming its branch or opening its pull request changes, this check has to change with it.
  const write = stepNamed(tryJobs.apply, "Write the branch and the pull request");
  assert.match(write, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}$/m); // the workflow's own token, so GitHub shows its account as the opener
  assert.match(write, /^ {10}DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
  assert.match(write, /branch="\$\(words branch\)"/);
  assert.match(write, /gh pr create --repo "\$GITHUB_REPOSITORY" --base "\$DEFAULT_BRANCH" --head "\$branch"/);
  assert.match(write, /git config user\.name "github-actions\[bot\]"/);
  assert.equal(FACTORY_OPENER.login, "github-actions[bot]");
  const words = readFileSync(join(root, "pipeline", "bin", "words.mjs"), "utf8");
  assert.match(words, /branch: \(\) => branchName\(\{ issue: task\.number, runId: process\.env\.GITHUB_RUN_ID \}\)/);
});

// ---------- the lookup step's own lines, run on this machine ----------

const hasBash = spawnSync("bash", ["-c", "true"]).status === 0;

// Runs the lookup step as the runner would: bash, stopping at the first error, with the step's own variables.
// `gh` is a stand-in that notes its arguments, prints the made-up list and ends with the given exit code.
function lookupStep({ pulls, ghExit = 0, rehearsal = "" }) {
  const temp = mkdtempSync(join(tmpdir(), "factory-duplicate-step-"));
  const tools = join(temp, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "gh"), ["#!/usr/bin/env bash", `printf '%s\\n' "$*" >> "${join(temp, "gh-calls.txt")}"`, 'printf "%s" "$FACTORY_TEST_PULLS"', 'exit "$FACTORY_TEST_GH_EXIT"', ""].join("\n"), { mode: 0o755 });
  writeJson(join(temp, "task", "task.json"), { number: 7, title: "Greet twice", body: "", url: "https://example.test/7", author: "owner" });
  const step = stepNamed(factoryJobs.task, LOOKUP);
  const written = Object.fromEntries((/^ {8}env:\n((?: {10}.*\n)+)/m.exec(step)?.[1] ?? "").trimEnd().split("\n").map((line) => /^ {10}([A-Z_]+): (.*)$/.exec(line).slice(1)));
  const values = { "${{ steps.factory.outputs.path }}": root, "${{ github.token }}": "made-up", "${{ github.event.repository.default_branch }}": "main", "${{ inputs.rehearsal }}": rehearsal };
  const env = { ...process.env, PATH: `${tools}:${dirname(process.execPath)}:${process.env.PATH}`, RUNNER_TEMP: temp, GITHUB_OUTPUT: join(temp, "output.txt"), GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: String(THIS_RUN), GITHUB_RUN_ATTEMPT: "1", GITHUB_SERVER_URL: "https://github.com", FACTORY_TEST_PULLS: typeof pulls === "string" ? pulls : JSON.stringify(pulls), FACTORY_TEST_GH_EXIT: String(ghExit) };
  for (const [name, value] of Object.entries(written)) {
    assert.ok(Object.hasOwn(values, value), `this test cannot read the value "${value}"`);
    env[name] = values[value];
  }
  const commands = step.split(/^ {8}run: \|\n/m)[1].replace(/^ {10}/gm, "");
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", commands], { cwd: temp, encoding: "utf8", env });
  const output = existsSync(env.GITHUB_OUTPUT) ? readFileSync(env.GITHUB_OUTPUT, "utf8") : "";
  const calls = existsSync(join(temp, "gh-calls.txt")) ? readFileSync(join(temp, "gh-calls.txt"), "utf8").trim().split("\n") : [];
  return { ran, calls, start: /^start<<(.+)\n(.*)\n\1$/m.exec(output)?.[2] ?? null, decision: readJson(join(temp, "task", "start.json")), stored: (name) => existsSync(join(temp, "task", name)) };
}

test("the step's own lines: one read of GitHub, then the word that lets the first try run or keeps it from running", { skip: !hasBash }, () => {
  const earlier = pull();
  const own = pull({ branch: branchName({ issue: 7, runId: THIS_RUN }) });
  const cases = [
    { given: { pulls: [[other(1)], [earlier]] }, word: "duplicate", reason: "earlier_pull_request_open" },
    { given: { pulls: [[other(1)], [earlier]], rehearsal: "small-change" }, word: "duplicate", reason: "earlier_pull_request_open" },
    { given: { pulls: [[other(1), other(2)]] }, word: "go", reason: "no_earlier_pull_request_open" },
    { given: { pulls: [[]], rehearsal: "small-change" }, word: "go", reason: "no_earlier_pull_request_open" },
    { given: { pulls: [[own]] }, word: "go", reason: "no_earlier_pull_request_open" }, // a retry within the same run
    { given: { pulls: [[earlier]], ghExit: 1 }, word: "inconclusive", reason: "lookup_failed" }, // the API failed on a later page
    { given: { pulls: "", ghExit: 4 }, word: "inconclusive", reason: "lookup_failed" },
    { given: { pulls: '{"message":"Server Error"}' }, word: "inconclusive", reason: "list_not_readable" },
    { given: { pulls: [[pull({ user: { login: "owner", type: "User" } })]] }, word: "inconclusive", reason: "opener_not_verified" },
  ];
  for (const { given, word, reason } of cases) {
    const { ran, calls, start: said, decision, stored } = lookupStep(given);
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(said, word, JSON.stringify(given));
    assert.equal(decision.reason, reason);
    assert.equal(decision.rehearsal, Boolean(given.rehearsal));
    // The one call the step made to GitHub: a read, with the base branch and the page size it asked for.
    assert.deepEqual(calls, [`api --method GET repos/${REPO}/pulls --raw-field state=open --raw-field base=main --raw-field per_page=100 --paginate --slurp`]);
    assert.equal(stored("start-comment.md"), word !== "go");
    assert.equal(stored("start-observation.jsonl"), word !== "inconclusive");
    // What follows from the word: a try, and so a model step, only on "go". A rehearsal is no different.
    assert.deepEqual(jobsThatRun(said).filter((id) => id.startsWith("try")), word === "go" ? ["try1"] : []);
    assert.equal(jobsThatRun(said).includes("stopped"), word !== "go");
  }
});
