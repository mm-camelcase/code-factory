// Metrics version 1: turns run records and optional observations into a scorecard.
// Plain functions: no files, no clock, no network. bin/metrics.mjs reads the files, replays the policy and writes the result.
// Nothing here feeds the policy gate. The definitions are in docs/metrics.md.

import { readEvidence, REQUIREMENTS, STATES, statusOf } from "./architecture-status.mjs";
import { shapeAuthorTest } from "./author-test.mjs";
import { RESULTS } from "./decision.mjs";

// Separate from the record version. A change to a definition below, or to the follow-up window, starts a new series: raise it.
export const METRICS_VERSION = 1;
export const FOLLOW_UP_DAYS = 30;
export const STATUSES = ["observed", "partial", "pending", "unavailable", "not_applicable"];
export const HEADLINE = ["H01", "M12", "M04"];
export const MEASURES = [
  ["H01", "Verified issues delivered per human hour", "issues per hour"],
  ["M01", "Eligible issue completion rate", "fraction"],
  ["M02", "First-attempt acceptance rate", "fraction"],
  ["M03", "Correct refusal rate", "fraction"],
  ["M04", "Incorrect approval rate", "fraction"],
  ["M05", "Unnecessary escalation rate", "fraction"],
  ["M06", "Independent acceptance pass rate", "fraction"],
  ["M07", "Mutation score", "fraction"],
  ["M08", "Reviewer finding precision", "fraction"],
  ["M09", "Human intervention minutes", "minutes"],
  ["M10", "Time from issue to accepted change", "hours"],
  ["M11", "Time from issue to production", "hours"],
  ["M12", "Cost per accepted issue", "USD per accepted issue"],
  ["M13", "Budget exhaustion rate", "fraction"],
  ["M14", "Duplicate work prevented", "blocked starts"],
  ["M15", "Escaped defect rate", "fraction"],
  ["M16", "Revert and repair rate", "fraction"],
  ["M17", "Policy decision reproducibility", "fraction"],
  ["M18", "Recovery time after failure", "hours"],
].map(([id, name, unit]) => ({ id, name, unit }));

// The observation kinds, and the identity each needs besides `repo`. The last two are facts about a whole repo.
const ISSUE = ["issue"];
const COMMIT = ["issue", "commit"];
const RUN = ["issue", "run_id", "run_attempt"];
export const KINDS = {
  intake: ISSUE, human_minutes: ISSUE, finding_adjudicated: ISSUE, mutation_summary: ISSUE, follow_up: ISSUE, production_incident: ISSUE, cost: ISSUE,
  change_accepted: COMMIT, independent_check: COMMIT, merged: COMMIT, deployed: COMMIT,
  run_started: RUN, decision_assessed: [...RUN, "try"],
  human_rate: [], repo_delivery: [],
};

// Never one headline total across these: real model calls, rehearsals, labelled fixtures, and anything else.
const POPULATIONS = {
  practice: "real model calls in practice mode",
  rehearsal: "rehearsals, with fixture files in place of the models",
  fixture: "labelled fixtures, where the right answer was known before the run",
  other: "another mode, a mix of modes, or a start whose mode is not known",
};
const COHORTS = { window: "issues whose intake decision falls in the window", undated: "undated sample, with no intake date and so no window" };
const COST_PARTS = ["reviewer", "runner", "infrastructure", "repair"];
// The policy sends a higher risk tier to a person whatever else is true, so that referral is never counted as avoidable.
const MANDATORY_REFERRAL = "higher_risk_tier";

// Every piece of text the scorecard takes from an input has to fit one of these, so free text cannot get into it.
// The run record's allowlist (lib/allowlist.mjs) uses the same shapes, so the reader and the record hold to one rule.
const shaped = (pattern) => (value) => typeof value === "string" && pattern.test(value);
const isRepo = shaped(/^[\w.-]{1,100}\/[\w.-]{1,100}$/);
const isId = shaped(/^[\w.:-]{1,100}$/);
export const isCommit = shaped(/^[0-9a-f]{7,64}$/);
export const isVersion = shaped(/^[\w.+-]{1,40}$/);
const isTime = shaped(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
// The words the scorecard copies from a record: a plain code, such as a stage or a reason, and a model id.
// A word in any other form is shown as "other", so a sentence or a link cannot pass as one.
const isCode = shaped(/^[a-z0-9_]{1,64}$/);
const isModel = shaped(/^[\w.:@[\]-]{1,100}$/);
export const code = (value) => (isCode(value) ? value : "other");
export const modelId = (value) => (isModel(value) ? value : "other");
const FIELD_FITS = { issue: Number.isInteger, run_id: Number.isInteger, run_attempt: Number.isInteger, try: Number.isInteger, commit: isCommit };
const DAY = 24 * 60 * 60 * 1000;

const time = (text) => (isTime(text) ? Date.parse(text) : NaN);
const sum = (list) => list.reduce((total, n) => total + n, 0);
const round = (n, places = 4) => Number(n.toFixed(places));
const amount = (n) => Number.isFinite(n) && n >= 0;
const isCount = (n) => Number.isInteger(n) && n >= 0;
const need = (...items) => items.filter(Boolean);
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const coverage = (observed, eligible) => (observed === 0 ? "unavailable" : observed < eligible ? "partial" : "observed");
const byTime = (a, b) => time(a.at) - time(b.at) || (a.event_id < b.event_id ? -1 : 1);

function median(list) {
  const sorted = [...list].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Hours between two UTC times. Null when either is missing or they are out of order.
function hoursBetween(from, to) {
  const hours = (time(to) - time(from)) / 3600000;
  return hours >= 0 ? hours : null;
}

// The same value always gives the same text, whatever order its keys were written in.
function canon(value) {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canon(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

// One value, or none when the observations disagree. A disagreement is flagged, never settled by a guess.
function agreed(values, flags, ref) {
  const distinct = new Set(values.map(canon));
  if (distinct.size > 1) flags.push({ flag: "observations_disagree", ref });
  return distinct.size === 1 ? values[0] : undefined;
}

// Groups copies by key. The same thing twice is one thing. Copies that differ are a conflict, and none of them is used.
function dedupe(items, keyOf) {
  const copies = new Map();
  for (const item of items) copies.set(keyOf(item), (copies.get(keyOf(item)) ?? new Map()).set(canon(item), item));
  const keys = [...copies.keys()].sort();
  return {
    unique: keys.filter((key) => copies.get(key).size === 1).map((key) => [...copies.get(key).values()][0]),
    conflicting: keys.filter((key) => copies.get(key).size > 1),
    repeated: items.length - sum([...copies.values()].map((versions) => versions.size)),
  };
}

// ---------- reading the inputs ----------

// The record versions this reader takes. Version 3 adds one fact and one settings list to the saved gate facts.
// Version 4 adds check_evidence to each try. The reader does not read it, and still takes the
// check command's result from checks.passed.
// Version 5 adds how the agent step ended to the saved gate facts, and how the run ended to the record.
// The reader takes how the agent's job ended, and the record's `terminal`: the try, the stage, the reason and the next action.
// It takes each try's own gate answer, never the record's `outcome`, whose meaning changed in version 5.
// Version 6 adds the kinds of protected path a change met to each gate answer, and two more things to the saved facts.
// The reader takes none of them.
// Version 7 adds the reviewer's token counts to each try's review. The reader takes them.
// A field is read where it is found, whatever version the record gives. Where an older record does not hold one,
// the value is not known. It is never read as zero, and nothing is worked out in its place.
// Version 8 adds the size of the change to each try and to the saved facts. The reader does not read it.
// Version 9 adds the size budget to each try and to the saved facts. The reader does not read it.
// Version 10 keeps less: the record's own allowlist (lib/allowlist.mjs) leaves out the task's title, the agent's
// summary and note, and the reviewer's words. The reader took none of them. Every field it reads is still there.
// Version 11 adds a target repo's architecture check to the saved facts and to check_evidence, for a repo
// that declares one. The reader does not read it.
// Version 12 adds where that check stands on each try that reached the gate (check_evidence.architecture_status).
// The reader takes three fixed words from it: the requirement, the state and the reason. A try whose record
// holds no such block reads as unknown. Nothing is worked out for it from the older fields.
// Version 13 adds what came of a test the author asked for before anything was published (author_test), on
// each try of a repo that switches such requests on. The reader takes fixed words and two numbers from it:
// what was asked, whether the command ran, how it ended, the reason, the seconds it took and the exit code.
// The try number is the try's own. A try whose record holds no such block has none here, and nothing is
// worked out in its place.
const RECORD_VERSIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

function isRecord(record) {
  const known = RECORD_VERSIONS.includes(record?.record_version) && isRepo(record.repo) && Number.isInteger(record.run?.id) && Number.isInteger(record.run?.attempt);
  return known && Array.isArray(record.tries) && record.tries.every((entry) => Number.isInteger(entry?.try));
}

// Only the fields the measures need. Titles, summaries, names, links and logs are left behind.
// A workflow attempt is keyed by repo, run id and run attempt, and a try by that plus its number.
export function project(record) {
  const key = `${record.repo}#${record.run.id}#${record.run.attempt}`;
  const modes = ["model", "rehearsal"];
  const rehearsal = record.rehearsal === true || record.tries.some((entry) => entry.agent?.mode === "rehearsal");
  const tries = record.tries.map((entry) => {
    const { agent, gate, review } = entry;
    const { result, reason, tier, policy_version: policyVersion } = gate?.decision ?? {};
    const mode = modes.includes(agent?.mode) ? agent.mode : null;
    // How GitHub says the agent's job ended: as the gate was told, or else as the apply job noted it.
    const job = gate?.facts?.agent?.job ?? entry.apply?.completion?.job ?? null;
    return {
      key: `${key}#${entry.try}`,
      number: entry.try,
      // An author try is one where the author's model was called, or may have been. A try with no agent result
      // that says what made it, in a run that is not a rehearsal, is one: its job may have been cut off after the
      // model was called. A job that GitHub says was skipped did not run, so it called no model.
      author: mode === "model" || (mode === null && !rehearsal && job !== "skipped"),
      agent: agent && {
        mode,
        spent_usd: amount(agent.spent_usd) ? agent.spent_usd : null,
        stopped_because: typeof agent.stopped_because === "string" ? agent.stopped_because : "",
        models: Array.isArray(agent.models) ? [...new Set(agent.models.map(modelId))].sort() : [],
        max_turns: isCount(agent.limits?.max_turns) ? agent.limits.max_turns : null,
        cap_usd: amount(agent.limits?.cap_usd) ? agent.limits.cap_usd : null,
      },
      agent_job: job === null ? null : code(job),
      head: isCommit(entry.apply?.head_commit) ? entry.apply.head_commit : null,
      checks: typeof entry.checks?.passed === "boolean" ? entry.checks.passed : null,
      review: ["approve", "changes_requested"].includes(review?.verdict) ? review.verdict : null,
      // Who gave the verdict, and the token counts the reviewer's API reported. A count the record does not hold is not known.
      reviewer: review
        ? {
            mode: modes.includes(review.mode) ? review.mode : null,
            model: review.model == null ? null : modelId(review.model),
            input: isCount(review.tokens?.input) ? review.tokens.input : null,
            output: isCount(review.tokens?.output) ? review.tokens.output : null,
          }
        : null,
      decision: RESULTS.includes(result) ? { result, reason: String(reason ?? ""), tier: String(tier ?? ""), policy_version: String(policyVersion ?? "") } : null,
      // Where the target repo's architecture check stood on this try, as the gate wrote it down: three fixed words.
      // A try whose record holds no such block reads as unknown.
      architecture: standing(entry.check_evidence),
      // What came of a test the author asked for on this try, in the record's own fixed form. Null when the
      // record holds no such block: the repo has not switched requests on, or the record is older.
      author_test: requested(entry.author_test),
      facts: gate?.facts ?? null,
    };
  });
  // How the run ended, in the record's own words. A record from before version 5 does not say.
  const { terminal } = record;
  const ended = terminal && typeof terminal === "object" ? { try: Number.isInteger(terminal.try) ? terminal.try : null, stage: code(terminal.stage), reason: code(terminal.reason), next: code(terminal.next) } : null;
  return {
    key,
    repo: record.repo,
    run_id: record.run.id,
    run_attempt: record.run.attempt,
    issue: Number.isInteger(record.task?.issue) ? record.task.issue : null,
    population: rehearsal ? "rehearsal" : record.mode === "practice mode" ? "practice" : "other",
    ended,
    tries,
  };
}

// The requirement, the state and the reason from a try's check evidence, read through the record's own reader.
function standing(evidence) {
  const { requirement, state, reason } = statusOf(readEvidence(evidence));
  return { requirement, state, reason };
}

// The words and numbers of a try's requested test, read through the record's own shaper.
function requested(block) {
  const known = shapeAuthorTest(block);
  if (known === null) return null;
  const { request, execution, result, reason, seconds, exit_code: exitCode, published } = known;
  return { request, execution, result, reason, seconds, exit_code: exitCode, published };
}

function readRecords(records, flags) {
  const usable = records.filter(isRecord).map(project);
  const { unique, conflicting, repeated } = dedupe(usable, (run) => run.key);
  for (const key of conflicting) flags.push({ flag: "conflicting_record", ref: key });
  for (const run of unique.filter((one) => one.issue === null)) flags.push({ flag: "record_without_issue", ref: run.key });
  const stats = { read: records.length, skipped: records.length - usable.length, unique: unique.length, repeated, conflicting: conflicting.length };
  return { runs: unique.filter((run) => run.issue !== null), stats };
}

function isEvent(event) {
  const known = event?.metrics_version === METRICS_VERSION && isId(event.event_id) && Object.hasOwn(KINDS, event.kind) && isTime(event.at) && isRepo(event.repo);
  return known && KINDS[event.kind].every((field) => FIELD_FITS[field](event[field])) && Boolean(event.value) && typeof event.value === "object";
}

// An event is keyed by its id. It is dropped only when a later event of the same kind names it in `supersedes`.
// Events after the cutoff are left out, corrections included, so an earlier report can be made again.
function readObservations(observations, cutoff, flags) {
  const usable = observations.filter(isEvent);
  const { unique, conflicting, repeated } = dedupe(usable, (event) => event.event_id);
  for (const id of conflicting) flags.push({ flag: "conflicting_observation", ref: id });
  const inTime = unique.filter((event) => time(event.at) <= cutoff);
  const replaced = new Set();
  for (const event of inTime.filter((one) => one.supersedes != null)) {
    if (inTime.some((other) => other.event_id === event.supersedes && other.kind === event.kind)) replaced.add(event.supersedes);
    else flags.push({ flag: "supersedes_nothing_known", ref: event.event_id });
  }
  const events = inTime.filter((event) => !replaced.has(event.event_id));
  const stats = { read: observations.length, invalid: observations.length - usable.length, unique: unique.length, repeated, conflicting: conflicting.length };
  return { events, stats: { ...stats, after_cutoff: unique.length - inTime.length, superseded: replaced.size, used: events.length } };
}

// An issue is counted once, by repo and issue number. It is known from a record, a start or an intake decision.
function gatherIssues(runs, events, flags) {
  const issues = new Map();
  const home = new Map(); // workflow attempt -> the one issue it belongs to
  const issueFor = (repo, issue) => {
    const key = `${repo}#${issue}`;
    if (!issues.has(key)) issues.set(key, { key, repo, issue, attempts: [], events: [] });
    return issues.get(key);
  };
  const attach = (key, repo, issue, attempt) => {
    home.set(key, `${repo}#${issue}`);
    issueFor(repo, issue).attempts.push({ key, ...attempt });
  };
  for (const run of runs) attach(run.key, run.repo, run.issue, { run_id: run.run_id, run_attempt: run.run_attempt, record: run, tries: run.tries });
  for (const event of events) {
    const key = `${event.repo}#${event.run_id}#${event.run_attempt}`;
    if (event.kind === "intake") issueFor(event.repo, event.issue);
    if (event.kind === "run_started" && !home.has(key)) attach(key, event.repo, event.issue, { run_id: event.run_id, run_attempt: event.run_attempt, record: null, tries: [] });
  }
  for (const event of events.filter((one) => KINDS[one.kind].includes("issue"))) {
    const issue = `${event.repo}#${event.issue}`;
    if (event.kind === "run_started" && home.get(`${event.repo}#${event.run_id}#${event.run_attempt}`) !== issue) flags.push({ flag: "run_named_on_two_issues", ref: event.event_id });
    else if (issues.has(issue)) issues.get(issue).events.push(event);
    else flags.push({ flag: "observation_for_unknown_issue", ref: event.event_id });
  }
  return [...issues.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

// Works out, for one issue, what its records and observations say. Nothing is inferred from an outcome.
function describe(item, events, flags) {
  const of = (kind) => item.events.filter((event) => event.kind === kind);
  const repoFact = (kind, field) => agreed(events.filter((event) => event.kind === kind && event.repo === item.repo).map((event) => event.value[field] ?? null), flags, `${kind}:${item.repo}`);
  const flag = (name, ref) => flags.push({ flag: name, ref });

  const intakes = of("intake").map(({ at, value }) => ({
    at,
    eligible: typeof value.eligible === "boolean" ? value.eligible : null,
    created: isTime(value.issue_created_at) ? value.issue_created_at : null,
  }));
  const intake = agreed(intakes, flags, `intake:${item.key}`);
  item.eligible = intake?.eligible ?? null;
  item.intakeAt = intake?.at ?? null;
  item.createdAt = intake?.created ?? null;

  // Workflow attempts in the order they ran: run ids only go up, and a rerun keeps its run id.
  item.attempts.sort((a, b) => a.run_id - b.run_id || a.run_attempt - b.run_attempt);
  for (const attempt of item.attempts) {
    const mine = (event) => event.run_id === attempt.run_id && event.run_attempt === attempt.run_attempt;
    const starts = of("run_started").filter(mine).map(({ at, value }) => ({
      at,
      rehearsal: typeof value.rehearsal === "boolean" ? value.rehearsal : null,
      guarded: Object.hasOwn(value, "duplicate_of_run"), // the duplicate guard's decision is on record for this start
      duplicate_of_run: Number.isInteger(value.duplicate_of_run) ? value.duplicate_of_run : null,
    }));
    attempt.start = agreed(starts, flags, `run_started:${attempt.key}`) ?? null;
    attempt.blocked = !attempt.record && attempt.start?.duplicate_of_run != null; // stopped by the duplicate guard before any author work
    attempt.lost = !attempt.record && !attempt.blocked; // started, no final record: its outcome is not known
    attempt.population = attempt.record?.population ?? (attempt.start?.rehearsal === true ? "rehearsal" : attempt.start?.rehearsal === false ? "practice" : "other");
    // Author spend comes from the record. Only a start with no record takes it from a cost observation that names the run.
    const paid = of("cost").filter(mine).map((event) => event.value.usd?.author).filter((usd) => usd !== undefined);
    if (attempt.record && paid.length > 0) flag("author_cost_for_recorded_run", attempt.key);
    attempt.authorCost = attempt.lost && paid.length > 0 && paid.every(amount) ? sum(paid) : null;
  }
  const tries = item.attempts.flatMap((attempt) => attempt.tries);

  // An assessment counts only for the exact commit the gate answered on. One made on a later fix says nothing about the first proposal.
  const labels = new Map(tries.map((entry) => [entry.key, []]));
  for (const event of of("decision_assessed")) {
    const entry = tries.find((one) => one.key === `${event.repo}#${event.run_id}#${event.run_attempt}#${event.try}`);
    if (!entry) flag("assessment_matches_no_try", event.event_id);
    else if (entry.head && event.commit !== entry.head) flag("assessment_of_another_commit", event.event_id);
    else labels.get(entry.key).push(event.value.expected ?? null);
  }
  for (const entry of tries) {
    const expected = agreed(labels.get(entry.key), flags, `decision_assessed:${entry.key}`);
    entry.expected = RESULTS.includes(expected) ? expected : null;
  }

  const proposals = tries.map((entry) => entry.head).filter(Boolean);
  item.firstProposal = proposals[0] ?? null;
  const verdicts = of("change_accepted").filter((event) => typeof event.value.accepted === "boolean");
  item.accepted = (commit) => agreed(verdicts.filter((event) => event.commit === commit).map((event) => event.value.accepted), flags, `change_accepted:${item.key}:${commit}`);
  const firstYes = verdicts.filter((event) => item.accepted(event.commit) === true).sort(byTime)[0];
  item.acceptedCommit = firstYes?.commit ?? null;
  item.acceptedAt = firstYes?.at ?? null;
  item.acceptanceKnown = verdicts.some((event) => item.accepted(event.commit) !== undefined);
  item.finalCandidate = item.acceptedCommit ?? proposals.at(-1) ?? null;
  // All the independent checks on one commit: any failure fails it, and it passes only when every one passed.
  item.check = (commit) => {
    const results = of("independent_check").filter((event) => event.commit === commit).map((event) => event.value.passed);
    if (results.includes(false)) return false;
    return results.length > 0 && results.every((passed) => passed === true) ? true : null;
  };
  const merges = of("merged").sort(byTime);
  item.mergedAt = merges[0]?.at ?? null;
  item.mergedCommits = merges.map((event) => event.commit);
  item.delivered = item.acceptedCommit !== null && merges.some((event) => event.commit === item.acceptedCommit);
  const latest = item.attempts.filter((attempt) => !attempt.blocked).at(-1);
  item.started = latest !== undefined;
  item.stopped = Boolean(latest?.record) && latest.tries.findLast((entry) => entry.decision)?.decision.result !== "would_merge";
  item.firstStartAt = item.attempts.map((attempt) => attempt.start).filter(Boolean).sort(byTime)[0]?.at ?? null;

  item.noProduction = repoFact("repo_delivery", "production") === false;
  const live = (event) => event.commit === item.acceptedCommit && event.value.environment === "production" && event.value.succeeded === true;
  item.deployedAt = of("deployed").filter(live).sort(byTime)[0]?.at ?? null;
  item.incidents = of("production_incident").map((event) => hoursBetween(event.value.started_at, event.value.restored_at));
  item.followUp = agreed(of("follow_up").map(({ value }) => ({ defect: value.defect ?? null, revert_or_repair: value.revert_or_repair ?? null })), flags, `follow_up:${item.key}`) ?? null;

  const minutes = of("human_minutes").map((event) => event.value.minutes);
  item.minutes = minutes.length > 0 && minutes.every(amount) ? sum(minutes) : null;
  const hourRate = repoFact("human_rate", "usd_per_hour");
  item.hourRate = amount(hourRate) ? hourRate : null;
  item.costs = {};
  for (const part of COST_PARTS) {
    const stated = of("cost").map((event) => event.value.usd?.[part]).filter((usd) => usd !== undefined);
    item.costs[part] = stated.length > 0 && stated.every(amount) ? sum(stated) : null;
  }

  // Repeats of one problem share a finding id, so each problem is counted once.
  const findingIds = [...new Set(of("finding_adjudicated").map((event) => event.value.finding_id).filter(isId))].sort();
  item.findings = findingIds.map((id) => {
    const disposition = agreed(of("finding_adjudicated").filter((event) => event.value.finding_id === id).map((event) => event.value.disposition ?? null), flags, `finding:${item.key}:${id}`);
    return ["confirmed", "not_actionable"].includes(disposition) ? disposition : null;
  });
  const whole = (event) => ["killed", "survived", "uncovered"].every((field) => Number.isInteger(event.value[field]) && event.value[field] >= 0);
  item.mutation = of("mutation_summary").filter(whole).sort(byTime).at(-1)?.value ?? null;

  const modes = new Set(item.attempts.map((attempt) => attempt.population));
  const labelled = of("decision_assessed").some((event) => event.source === "fixture");
  item.population = labelled ? "fixture" : modes.size === 0 ? "practice" : modes.size === 1 ? [...modes][0] : "other";
}

// ---------- the measures ----------

// What an author try said it spent on its own model calls. Null when it said nothing, or is not an author try.
function spendOf(entry) {
  return entry.author ? entry.agent?.spent_usd ?? null : null;
}

// Which limit an author try stopped at. Only the agent's own stop reason confirms one. It is a word from the agent's
// result, such as "completed", "max_turns" or "budget_exhausted". With no stop reason the answer is not known.
// A job cut off at its time limit leaves no stop reason, and so does a cancelled job. Neither is counted as a limit stop.
function limitReached(entry) {
  const word = entry.agent?.stopped_because ?? "";
  if (word === "") return "not_known";
  return word.includes("max_turns") ? "turns" : word.includes("budget") ? "spend" : "none";
}

// A rate over a population of which only a part may have been measured. No measurement gives no value, never a zero.
// `none` says why there is nothing to measure. `gap` names the evidence that the unmeasured part lacks.
function rate(hits, measured, eligible, { none, gap, also = [], detail }) {
  return {
    value: measured > 0 ? round(hits / measured) : null,
    numerator: measured > 0 ? hits : null,
    denominator: measured,
    eligible,
    observed: measured,
    status: coverage(measured, eligible),
    missing_evidence: eligible === 0 ? [none] : need(measured < eligible && gap, ...also),
    detail,
  };
}

// A duration: the median, with the sample size beside it.
function span(samples, eligible, { none, gap, detail }) {
  return {
    value: samples.length > 0 ? round(median(samples), 2) : null,
    eligible,
    observed: samples.length,
    status: coverage(samples.length, eligible),
    missing_evidence: eligible === 0 ? [none] : need(samples.length < eligible && gap),
    detail: { sample: samples.length, ...detail },
  };
}

function measure(issues, { cutoff, replay }) {
  const attempts = issues.flatMap((item) => item.attempts);
  const tries = attempts.flatMap((attempt) => attempt.tries);
  const decisions = tries.filter((entry) => entry.decision);
  const answered = (result) => decisions.filter((entry) => entry.decision.result === result);
  const assessed = (pool) => pool.filter((entry) => entry.expected !== null);
  const lost = attempts.filter((attempt) => attempt.lost).length;
  const noIssue = "no issue in this scope";
  const rows = {};

  // H01, M01, M02: the eligible cohort. Eligibility comes from an intake decision and from nowhere else.
  const cohort = issues.filter((item) => item.eligible === true);
  const maybe = issues.filter((item) => item.eligible !== false);
  const unknown = maybe.length - cohort.length;
  const intakeGap = unknown > 0 && `an intake eligibility decision for ${count(unknown, "issue")}`;
  const noCohort = maybe.length === 0 && "no eligible issue in this scope";
  const unjudged = maybe.filter((item) => !item.acceptanceKnown).length;
  const acceptanceGap = unjudged > 0 && `acceptance of a named commit, by the owner or an independent evaluator, for ${count(unjudged, "issue")}`;
  const untimed = maybe.filter((item) => item.minutes === null).length;
  // A result worked out while some issues have no intake decision covers only a part of the scope.
  const capped = (status) => (status === "observed" && unknown > 0 ? "partial" : status);
  const judged = cohort.filter((item) => item.acceptanceKnown);
  const done = cohort.filter((item) => item.delivered);
  const verified = done.filter((item) => item.check(item.acceptedCommit) === true);
  const unchecked = done.filter((item) => item.check(item.acceptedCommit) === null).length;
  const timed = cohort.filter((item) => item.minutes !== null);
  const hours = sum(timed.map((item) => item.minutes)) / 60;
  const ready = judged.length > 0 && timed.length === cohort.length && hours > 0;
  rows.H01 = {
    value: ready ? round(verified.length / hours) : null,
    numerator: judged.length > 0 ? verified.length : null,
    denominator: timed.length > 0 ? round(hours) : null,
    eligible: cohort.length,
    observed: timed.length,
    status: !ready ? "unavailable" : unchecked > 0 ? "partial" : capped("observed"),
    missing_evidence: need(
      intakeGap,
      noCohort,
      judged.length === 0 && acceptanceGap,
      unchecked > 0 && `a conclusive independent check of the accepted commit of ${count(unchecked, "issue")}`,
      untimed > 0 && `active minutes for ${count(untimed, "issue")}`,
      cohort.length > 0 && timed.length === cohort.length && hours === 0 && "active time above zero: with zero minutes there is no rate per hour",
    ),
    detail: { accepted_and_merged: done.length, independently_verified: verified.length },
  };

  const started = cohort.filter((item) => item.started);
  const stopped = started.filter((item) => !item.delivered && item.stopped).length;
  rows.M01 = {
    value: judged.length > 0 ? round(done.length / cohort.length) : null,
    numerator: judged.length > 0 ? done.length : null,
    denominator: cohort.length,
    eligible: cohort.length,
    observed: judged.length,
    status: capped(coverage(judged.length, cohort.length)),
    missing_evidence: need(intakeGap, noCohort, acceptanceGap),
    detail: { completed: done.length, stopped, open: started.length - done.length - stopped, unstarted: cohort.length - started.length },
  };

  // First-try credit goes only to the head commit of the first try of the first workflow attempt.
  const firstTry = (item) => {
    const first = item.attempts.find((attempt) => !attempt.blocked);
    if (!first.record) return null; // no final record: not known
    const head = first.tries[0]?.head ?? null;
    if (!head) return false; // a confirmed stop before proposing is a miss
    if (item.accepted(head) !== undefined) return item.accepted(head);
    return item.acceptedCommit ? false : null; // another commit was accepted, so the first try needed a repair
  };
  const firsts = started.map(firstTry).filter((hit) => hit !== null);
  rows.M02 = rate(firsts.filter(Boolean).length, firsts.length, started.length, {
    none: intakeGap || "no started eligible issue in this scope",
    gap: "a final record and an owner decision on the first try's commit",
    also: [intakeGap],
  });
  rows.M02.status = capped(rows.M02.status);

  // M03, M04, M05: the gate's answers against independent labels.
  const refusals = answered("refused");
  const mustRefuse = tries.filter((entry) => entry.expected === "refused");
  rows.M03 = rate(assessed(refusals).filter((entry) => entry.expected === "refused").length, assessed(refusals).length, refusals.length, {
    none: "no refused change in this scope",
    gap: "an independent label for each refusal",
    detail: { labelled_must_refuse: mustRefuse.length, of_those_refused: mustRefuse.filter((entry) => entry.decision?.result === "refused").length },
  });
  const approvals = answered("would_merge");
  rows.M04 = rate(assessed(approvals).filter((entry) => entry.expected !== "would_merge").length, assessed(approvals).length, approvals.length, {
    none: "no would_merge answer in this scope",
    gap: "an independent assessment of the exact commit behind each would_merge answer",
  });
  const referrals = answered("needs_person");
  const mandatory = (entry) => entry.decision.reason === MANDATORY_REFERRAL;
  const avoidable = assessed(referrals).filter((entry) => ["would_merge", "try_again"].includes(entry.expected) && !mandatory(entry));
  rows.M05 = rate(avoidable.length, assessed(referrals).length, referrals.length, {
    none: "no needs_person answer in this scope",
    gap: "an independent label for each referral",
    detail: { mandatory_referrals: referrals.filter(mandatory).length },
  });

  // M06, M07: independent checks and mutation reports on proposed changes.
  const proposed = issues.filter((item) => item.firstProposal);
  const noProposal = "no proposed change in this scope";
  const firstResults = proposed.map((item) => item.check(item.firstProposal)).filter((passed) => passed !== null);
  const finalResults = proposed.map((item) => item.check(item.finalCandidate)).filter((passed) => passed !== null);
  rows.M06 = rate(firstResults.filter(Boolean).length, firstResults.length, proposed.length, {
    none: noProposal,
    gap: "a conclusive independent acceptance check of each first candidate",
    detail: { final_candidates_passed: finalResults.filter(Boolean).length, final_candidates_conclusive: finalResults.length },
  });
  // The latest whole report per issue. Reports are added up only when they share one tool, version and scope.
  const reports = proposed.map((item) => item.mutation).filter(Boolean);
  const total = (field) => sum(reports.map((report) => (Number.isInteger(report[field]) ? report[field] : 0)));
  const mutants = total("killed") + total("survived") + total("uncovered");
  const comparable = new Set(reports.map((report) => canon([report.tool ?? null, report.tool_version ?? null, report.scope ?? null]))).size <= 1;
  const scored = comparable && mutants > 0;
  rows.M07 = {
    value: scored ? round(total("killed") / mutants) : null,
    numerator: scored ? total("killed") : null,
    denominator: scored ? mutants : 0,
    eligible: proposed.length,
    observed: reports.length,
    status: scored ? coverage(reports.length, proposed.length) : "unavailable",
    missing_evidence: need(
      proposed.length === 0 && noProposal,
      reports.length < proposed.length && `a mutation report for ${count(proposed.length - reports.length, "issue")}`,
      !comparable && "mutation reports that share one tool, version and scope",
    ),
    detail: reports.length > 0 ? { reports: reports.length, timed_out: total("timed_out"), errors: total("errors"), excluded: total("excluded") } : {},
  };

  const findings = issues.flatMap((item) => item.findings);
  const settled = findings.filter(Boolean);
  rows.M08 = rate(settled.filter((disposition) => disposition === "confirmed").length, settled.length, findings.length, {
    none: "stable finding ids and dispositions: the run record holds no list of findings",
    gap: "a disposition for each distinct finding",
  });

  // M09, M10, M11, M18: minutes and durations.
  const minuted = issues.filter((item) => item.minutes !== null);
  rows.M09 = {
    value: minuted.length > 0 ? round(sum(minuted.map((item) => item.minutes)), 2) : null,
    eligible: issues.length,
    observed: minuted.length,
    status: coverage(minuted.length, issues.length),
    missing_evidence: issues.length === 0 ? [noIssue] : need(minuted.length < issues.length && `active minutes from the owner for ${count(issues.length - minuted.length, "issue")}`),
    detail: minuted.length > 0 ? { median_per_issue: round(median(minuted.map((item) => item.minutes)), 2) } : {},
  };
  const known = (gaps) => gaps.filter((gap) => gap !== null);
  const queue = known(issues.map((item) => hoursBetween(item.createdAt, item.firstStartAt)));
  rows.M10 = span(known(issues.map((item) => hoursBetween(item.createdAt, item.acceptedAt))), issues.length, {
    none: noIssue,
    gap: "the issue's creation time and a timestamped acceptance",
    detail: { waiting: issues.filter((item) => item.acceptedAt === null).length, queue_hours_median: queue.length > 0 ? round(median(queue), 2) : null, queue_sample: queue.length },
  });
  // A repo that is stated to have no production delivery makes the two production measures not applicable.
  const live = issues.filter((item) => !item.noProduction);
  const noProduction = { issues_without_production_delivery: issues.length - live.length };
  const notApplicable = issues.length > 0 && live.length === 0 && { eligible: 0, observed: 0, status: "not_applicable", missing_evidence: [], detail: noProduction };
  rows.M11 = notApplicable || span(known(live.map((item) => hoursBetween(item.createdAt, item.deployedAt))), live.length, {
    none: noIssue,
    gap: "the issue's creation time and a production deployment linked to the accepted change, or a statement that the repo has no production delivery",
    detail: { waiting: live.filter((item) => item.acceptedCommit !== null && item.deployedAt === null).length, ...noProduction },
  });
  const incidents = live.flatMap((item) => item.incidents);
  rows.M18 = notApplicable || span(known(incidents), incidents.length, {
    none: "no failed production deployment linked to a change in this scope",
    gap: "verified restoration for each open incident",
    detail: { unresolved: incidents.length - known(incidents).length },
  });

  // M12: every cost is counted once, failed work included. One unknown part leaves the total unknown: nothing is filled in.
  const merged = issues.filter((item) => item.mergedAt !== null);
  const closed = merged.filter((item) => time(item.mergedAt) + FOLLOW_UP_DAYS * DAY <= time(cutoff));
  const parts = ["author", ...COST_PARTS, "human"];
  const bills = issues.map((item) => {
    const authorTries = item.attempts.flatMap((attempt) => attempt.tries).filter((entry) => entry.author);
    const bill = { author: [...authorTries.map(spendOf), ...item.attempts.filter((attempt) => attempt.lost).map((attempt) => attempt.authorCost)] };
    for (const part of COST_PARTS) bill[part] = item.started ? [item.costs[part]] : [];
    bill.human = [item.minutes !== null && item.hourRate !== null ? (item.minutes / 60) * item.hourRate : null];
    return bill; // for each part: the amounts wanted, null where one is not known
  });
  const wanted = (part) => bills.flatMap((bill) => bill[part]);
  const have = (part) => known(wanted(part));
  const gaps = parts.filter((part) => have(part).length < wanted(part).length);
  const direct = ["author", ...COST_PARTS].flatMap(have);
  const totalCost = issues.length > 0 && gaps.length === 0 ? sum(direct) + sum(have("human")) : null;
  const accepted = issues.filter((item) => item.acceptedCommit !== null).length;
  rows.M12 = {
    value: totalCost !== null && accepted > 0 ? round(totalCost / accepted) : null,
    numerator: totalCost !== null ? round(totalCost) : null,
    denominator: accepted,
    eligible: issues.length,
    observed: bills.filter((bill) => parts.every((part) => !bill[part].includes(null))).length,
    status: totalCost !== null && accepted > 0 ? "observed" : "unavailable",
    missing_evidence: issues.length === 0 ? [noIssue] : need(
      gaps.includes("author") && "author spend for every author try, and for every start with no final record",
      ...COST_PARTS.filter((part) => gaps.includes(part)).map((part) => `${part} cost for every started issue: a zero has to be stated`),
      issues.some((item) => item.minutes === null) && `active minutes for ${count(issues.filter((item) => item.minutes === null).length, "issue")}`,
      issues.some((item) => item.hourRate === null) && "an agreed rate for human time: none is assumed",
      accepted === 0 && "an accepted issue: acceptance of a named commit",
    ),
    detail: {
      known_author_spend_usd: have("author").length > 0 ? round(sum(have("author"))) : null,
      known_direct_spend_usd: direct.length > 0 ? round(sum(direct)) : null,
      valued_human_cost_usd: gaps.includes("human") || issues.length === 0 ? null : round(sum(have("human"))),
      known_of_wanted: Object.fromEntries(parts.map((part) => [part, `${have(part).length} of ${wanted(part).length}`])),
      provisional: merged.some((item) => !closed.includes(item) || typeof item.followUp?.revert_or_repair !== "boolean"), // repair costs can still arrive
    },
  };

  // M13, M14: what the records and the starts say by themselves.
  // An author try with no stop reason stays in the count of tries, and is in neither part of the fraction.
  const authored = tries.filter((entry) => entry.author);
  const stops = authored.map(limitReached).filter((limit) => limit !== "not_known");
  const byTurns = stops.filter((limit) => limit === "turns").length;
  const bySpend = stops.filter((limit) => limit === "spend").length;
  rows.M13 = rate(byTurns + bySpend, stops.length, authored.length, {
    none: "no author try with a model in this scope",
    gap: "a stop reason for each author try",
    also: ["workflow timeouts: the run record does not hold them", lost > 0 && `a final record for ${count(lost, "workflow start")}`],
    detail: { stopped_by_turn_limit: byTurns, stopped_by_spend_limit: bySpend, workflow_timeouts: null },
  });
  const guarded = attempts.filter((attempt) => attempt.start?.guarded);
  const blocked = guarded.filter((attempt) => attempt.blocked);
  rows.M14 = {
    value: guarded.length > 0 ? blocked.length : null,
    eligible: attempts.length,
    observed: guarded.length,
    status: coverage(guarded.length, attempts.length),
    missing_evidence: need(
      attempts.length === 0 && "no workflow start in this scope",
      attempts.length > guarded.length && `the duplicate guard's decision at intake for ${count(attempts.length - guarded.length, "workflow start")}`,
    ),
    detail: blocked.length > 0 ? { blocked: blocked.map((attempt) => `${attempt.key} repeats run ${attempt.start.duplicate_of_run}`) } : {},
  };

  // M15, M16: a merged change counts once its follow-up window is over and someone has stated what was found. Silence is not a clean result.
  const followUp = (field, what) => {
    const stated = closed.filter((item) => typeof item.followUp?.[field] === "boolean");
    const waiting = merged.length - closed.length;
    const row = rate(stated.filter((item) => item.followUp[field]).length, stated.length, merged.length, {
      none: "no merge observation in this scope",
      also: [
        closed.length > stated.length && `a follow-up observation (${what}) for ${count(closed.length - stated.length, "merged change")} whose window is over`,
        waiting > 0 && `the ${FOLLOW_UP_DAYS}-day window to end for ${count(waiting, "merged change")}`,
      ],
      detail: { follow_up_days: FOLLOW_UP_DAYS, pending: waiting },
    });
    return waiting > 0 && closed.length === 0 ? { ...row, status: "pending" } : row;
  };
  rows.M15 = followUp("defect", "defect found or not");
  rows.M16 = followUp("revert_or_repair", "reverted or repaired, or not");

  // M17: a recorded answer is replayed only under the policy version that gave it. The current policy never stands in for another.
  const withFacts = decisions.filter((entry) => entry.facts !== null);
  const sameVersion = withFacts.filter((entry) => replay && entry.decision.policy_version === replay.policy_version);
  const replayed = sameVersion.filter((entry) => RESULTS.includes(replay.answers?.[entry.key]?.result));
  const exact = replayed.filter((entry) => ["result", "reason", "tier", "policy_version"].every((field) => replay.answers[entry.key][field] === entry.decision[field]));
  const otherVersion = replay ? withFacts.length - sameVersion.length : 0;
  const failed = sameVersion.length - replayed.length;
  rows.M17 = rate(exact.length, replayed.length, decisions.length, {
    none: "no recorded gate answer in this scope",
    also: [
      withFacts.length < decisions.length && `the recorded gate facts of ${count(decisions.length - withFacts.length, "answer")}`,
      !replay && withFacts.length > 0 && "a policy replay: none was run",
      otherVersion > 0 && `the policy files of the recorded version for ${count(otherVersion, "answer")}: the local policy is ${replay.policy_version}, and it is not used in their place`,
      failed > 0 && `a replay answer for ${count(failed, "answer")}: the replay failed`,
    ],
    detail: { facts_missing: decisions.length - withFacts.length, policy_version_differs: otherVersion, replay_errors: failed, replay_not_run: replay ? 0 : withFacts.length },
  });
  return rows;
}

// Plain counts for one scope: what the records and starts show before any measure is worked out.
function countsOf(issues) {
  const attempts = issues.flatMap((item) => item.attempts);
  const tries = attempts.flatMap((attempt) => attempt.tries);
  const tally = (values, names) => Object.fromEntries(names.map((name) => [name, values.filter((value) => value === name).length]));
  const having = (list, test) => list.filter(test).length;
  const priced = tries.map(spendOf).filter((usd) => usd !== null);
  const repos = [...new Set(issues.map((item) => item.repo))].sort();
  const tiers = tries.filter((entry) => entry.decision).map((entry) => (["low", "high"].includes(entry.decision.tier) ? entry.decision.tier : "other"));
  return {
    issues: issues.length,
    eligibility: tally(issues.map((item) => (item.eligible === null ? "unknown" : item.eligible ? "eligible" : "not_eligible")), ["eligible", "not_eligible", "unknown"]),
    workflow_attempts: {
      total: attempts.length,
      with_final_record: having(attempts, (attempt) => attempt.record),
      no_final_record: having(attempts, (attempt) => attempt.lost),
      blocked_as_duplicate: having(attempts, (attempt) => attempt.blocked),
      start_observed: having(attempts, (attempt) => attempt.start),
    },
    tries: { total: tries.length, author: having(tries, (entry) => entry.author), rehearsal: having(tries, (entry) => entry.agent?.mode === "rehearsal") },
    configured_checks: tally(tries.map((entry) => (entry.checks === null ? "not_run" : entry.checks ? "passed" : "failed")), ["passed", "failed", "not_run"]),
    reviews: tally(tries.map((entry) => entry.review ?? "none"), ["approve", "changes_requested", "none"]),
    gate_answers: tally(tries.map((entry) => entry.decision?.result ?? "none"), [...RESULTS, "none"]),
    recorded_author_spend_usd: priced.length > 0 ? round(sum(priced)) : null,
    author_tries_with_spend: priced.length,
    task_mix: { issues_by_repo: Object.fromEntries(repos.map((repo) => [repo, having(issues, (item) => item.repo === repo)])), answers_by_tier: tally(tiers, ["low", "high", "other"]) },
  };
}

// Model usage for one scope, as the records hold it, with one row for each try.
// The author's spend is what its command line reported for its own model calls. It is not the cost of delivery.
// A token count is not a cost, and no price is applied to one here.
// A total is null when nothing was reported. `partial` marks a total that leaves something out. A zero is a reported zero.
function usageOf(issues) {
  const attempts = issues.flatMap((item) => item.attempts);
  const rows = issues.flatMap((item) => item.attempts.flatMap((attempt) => attempt.tries.map((entry) => ({ issue: item.issue, entry }))));
  const tries = rows.map((row) => row.entry);
  const authored = tries.filter((entry) => entry.author);
  const priced = authored.map(spendOf).filter((usd) => usd !== null);
  // Started, no final record: its tries and their usage are not known. A start marked as a rehearsal called no model.
  const lost = attempts.filter((attempt) => attempt.lost && attempt.start?.rehearsal !== true).length;
  const reviews = tries.filter((entry) => entry.reviewer?.mode === "model");
  const counted = reviews.filter((entry) => entry.reviewer.input !== null && entry.reviewer.output !== null);
  const distinct = (names) => [...new Set(names)].sort();
  return {
    author: {
      tries: authored.length,
      tries_with_spend: priced.length,
      spend_usd: priced.length > 0 ? round(sum(priced)) : null,
      partial: priced.length > 0 && (priced.length < authored.length || lost > 0),
      starts_with_no_record: lost,
      models: distinct(authored.flatMap((entry) => entry.agent?.models ?? [])),
    },
    reviewer: {
      reviews: reviews.length,
      reviews_with_tokens: counted.length,
      input_tokens: counted.length > 0 ? sum(counted.map((entry) => entry.reviewer.input)) : null,
      output_tokens: counted.length > 0 ? sum(counted.map((entry) => entry.reviewer.output)) : null,
      partial: counted.length > 0 && counted.length < reviews.length,
      models: distinct(reviews.map((entry) => entry.reviewer.model).filter((name) => name !== null)),
    },
    // A try's id is its repo, run id, run attempt and number. `author` is null when no author model was called,
    // and `reviewer` is null when no model reviewed the try.
    tries: rows.map(({ issue, entry }) => ({
      try: entry.key,
      issue,
      author: entry.author
        ? {
            models: entry.agent?.models ?? [],
            max_turns: entry.agent?.max_turns ?? null,
            spend_cap_usd: entry.agent?.cap_usd ?? null,
            stop_reason: entry.agent?.stopped_because ? code(entry.agent.stopped_because) : null,
            limit_reached: limitReached(entry),
            agent_job: entry.agent_job,
            spend_usd: spendOf(entry),
          }
        : null,
      reviewer: entry.reviewer?.mode === "model" ? { model: entry.reviewer.model, verdict: entry.review, input_tokens: entry.reviewer.input, output_tokens: entry.reviewer.output } : null,
    })),
  };
}

// The reasons that mark a stopped run: the agent step was interrupted, or the run's last try left no answer from the gate.
const STOPPED = ["agent_run_interrupted", "second_try_left_no_answer", "no_gate_answer"];

// How the runs of one scope ended. The stage and the reason come from the record's `terminal`, and are kept apart from
// the last answer any gate gave. A record that does not say how its run ended is counted as such.
// A proposal is a try whose change was written to the branch as a commit. Four things are observed of it, and none is worked out from another:
// the gate recommended it, a merge was seen on its issue, the merged commit is another one, and the owner assessed
// this exact commit. A merge that was not seen is not known. It is never counted as "not merged".
function endingsOf(issues) {
  const attempts = issues.flatMap((item) => item.attempts);
  const runs = issues.flatMap((item) => item.attempts.filter((attempt) => attempt.record).map((attempt) => {
    const { ended } = attempt.record;
    const answered = attempt.tries.findLast((entry) => entry.decision);
    const merged = item.mergedCommits.length > 0;
    return {
      run: attempt.key,
      issue: item.issue,
      tries: attempt.tries.length,
      retried: attempt.tries.some((entry) => entry.number === 2) || ended?.try === 2, // a second try is on record, or was due
      stopped: ended ? STOPPED.includes(ended.reason) : null,
      ended,
      last_gate_answer: answered ? { try: answered.number, result: answered.decision.result, reason: code(answered.decision.reason) } : null,
      proposals: attempt.tries.filter((entry) => entry.head).map((entry) => ({
        try: entry.key,
        commit: entry.head,
        gate_answer: entry.decision?.result ?? null,
        recommended: entry.decision?.result === "would_merge",
        merged_later: merged ? true : null,
        commit_changed: merged ? !item.mergedCommits.includes(entry.head) : null,
        assessed: entry.expected !== null,
        assessed_as: entry.expected,
      })),
    };
  }));
  const tally = (words) => Object.fromEntries([...new Set(words)].sort().map((word) => [word, words.filter((one) => one === word).length]));
  const having = (list, test) => list.filter(test).length;
  const proposals = runs.flatMap((run) => run.proposals);
  const told = runs.filter((run) => run.ended);
  return {
    runs: {
      with_final_record: runs.length,
      no_final_record: having(attempts, (attempt) => attempt.lost),
      retried: having(runs, (run) => run.retried),
      stopped: having(runs, (run) => run.stopped === true),
      ending_not_recorded: runs.length - told.length,
    },
    ended_at: tally(told.map((run) => run.ended.stage)),
    ended_because: tally(told.map((run) => run.ended.reason)),
    last_gate_answers: Object.fromEntries([...RESULTS, "none"].map((result) => [result, having(runs, (run) => (run.last_gate_answer?.result ?? "none") === result)])),
    proposals: {
      total: proposals.length,
      recommended: having(proposals, (one) => one.recommended),
      merged_later: having(proposals, (one) => one.merged_later === true),
      merge_not_observed: having(proposals, (one) => one.merged_later === null),
      commit_changed: having(proposals, (one) => one.commit_changed === true),
      assessed: having(proposals, (one) => one.assessed),
      not_assessed: having(proposals, (one) => !one.assessed),
    },
    by_run: runs,
  };
}

// Where the target repos' architecture checks stood, for one scope, as the gate wrote it down on each try.
// Two questions are kept apart, and neither is worked out from the other:
//   adoption  of the runs whose record says, how many were of a repo that declares a check at all
//   results   of the tries whose check passed or failed for the pull request's head, how many passed
// A declared check with no verified result (missing, inconclusive or stale) is counted on its own, and is in
// neither figure. A try whose record does not say is unknown. It is never counted as unconfigured, and never as a pass.
function architectureOf(issues) {
  const attempts = issues.flatMap((item) => item.attempts.filter((attempt) => attempt.record).map((attempt) => ({ repo: item.repo, issue: item.issue, attempt })));
  const rows = attempts.flatMap(({ issue, attempt }) => attempt.tries.map((entry) => ({ issue, entry })));
  const tally = (values, names) => Object.fromEntries(names.map((name) => [name, values.filter((value) => value === name).length]));
  const fraction = (hits, of) => (of > 0 ? round(hits / of) : null);
  // The settings are read once for a run, so a run's requirement is the one its last try that says gives.
  const runs = attempts.map(({ repo, attempt }) => ({ repo, requirement: attempt.tries.map((entry) => entry.architecture.requirement).findLast((word) => word !== "unknown") ?? "unknown" }));
  const adoptionOf = (list) => {
    const unconfigured = list.filter((run) => run.requirement === "none").length;
    const declared = list.filter((run) => !["none", "unknown"].includes(run.requirement)).length;
    return { runs: list.length, known: declared + unconfigured, declared, unconfigured, not_known: list.length - declared - unconfigured };
  };
  const adoption = adoptionOf(runs);
  const states = tally(rows.map((row) => row.entry.architecture.state), STATES);
  const verified = states.verified_passed + states.failed;
  return {
    adoption: {
      ...adoption,
      coverage: fraction(adoption.declared, adoption.known),
      by_requirement: tally(runs.map((run) => run.requirement), REQUIREMENTS),
      by_repo: Object.fromEntries([...new Set(runs.map((run) => run.repo))].sort().map((repo) => [repo, adoptionOf(runs.filter((run) => run.repo === repo))])),
    },
    states: { tries: rows.length, ...states },
    results: {
      verified,
      passed: states.verified_passed,
      failed: states.failed,
      pass_rate: fraction(states.verified_passed, verified),
      declared_without_verified_result: { missing: states.missing, inconclusive: states.inconclusive, stale: states.stale },
    },
    by_try: rows.map(({ issue, entry }) => ({ try: entry.key, issue, ...entry.architecture })),
  };
}

// The tests authors asked for before anything was published, for one scope: one row for each try whose
// record holds the block, with the try number and the seconds the command took. An empty list when no
// record in the scope holds one. A duration the record does not hold is not known, and is never zero.
function authorTestsOf(issues) {
  return issues
    .flatMap((item) => item.attempts.filter((attempt) => attempt.record).flatMap((attempt) => attempt.tries.map((entry) => ({ issue: item.issue, entry }))))
    .filter(({ entry }) => entry.author_test !== null)
    .map(({ issue, entry }) => ({ try: entry.key, issue, try_number: entry.number, ...entry.author_test }));
}

// The recorded gate answers that can be replayed under the local policy: same policy version, and the facts are on record.
export function replayPlan(records, policyVersion) {
  const tries = readRecords(records, []).runs.flatMap((run) => run.tries);
  return tries.filter((entry) => entry.decision?.policy_version === policyVersion && entry.facts !== null).map((entry) => ({ key: entry.key, facts: entry.facts }));
}

// records: parsed version 2 to 13 run records. observations: parsed events. replay: { policy_version, answers } from the
// local policy, or null when none was run. cutoff and the window edges are UTC times, and the window is half-open.
export function scorecard({ records = [], observations = [], replay = null, cutoff, window = {} }) {
  const from = window.from ?? null;
  const to = window.to ?? null;
  for (const [name, value] of [["cutoff", cutoff], ["from", from], ["to", to]]) {
    if ((name === "cutoff" || value !== null) && !isTime(value)) throw new Error(`"${name}" has to be a UTC time, such as 2026-12-27T00:00:00Z`);
  }
  const local = replay && isVersion(replay.policy_version) ? replay : null;
  const flags = [];
  const read = readRecords(records, flags);
  const seen = readObservations(observations, time(cutoff), flags);
  const issues = gatherIssues(read.runs, seen.events, flags);
  for (const item of issues) describe(item, seen.events, flags);

  const groups = new Map();
  let outside = 0;
  for (const item of issues) {
    const at = time(item.intakeAt);
    const inWindow = (from === null || at >= time(from)) && (to === null || at < time(to));
    const scope = `${item.population}/${item.intakeAt === null ? "undated" : "window"}`;
    if (item.intakeAt !== null && !inWindow) outside += 1;
    else groups.set(scope, [...(groups.get(scope) ?? []), item]);
  }
  // The scope of real runs is always shown, so the headline measures and the 18 rows are there even with nothing to count.
  if (![...groups.keys()].some((scope) => scope.startsWith("practice/"))) groups.set("practice/window", []);
  const place = (scope) => Object.keys(POPULATIONS).indexOf(scope.split("/")[0]) * 2 + Object.keys(COHORTS).indexOf(scope.split("/")[1]);
  const scopes = [...groups.keys()].sort((a, b) => place(a) - place(b)).map((scope) => {
    const [population, cohort] = scope.split("/");
    const rows = measure(groups.get(scope), { cutoff, replay: local });
    const shared = { definition_version: METRICS_VERSION, scope, window: cohort === "window" ? { from, to } : { from: null, to: null }, cutoff };
    const all = MEASURES.map(({ id, name, unit }) => {
      const { value = null, numerator = null, denominator = null, eligible, observed, status, missing_evidence: missing, detail = {} } = rows[id];
      return { id, name, ...shared, unit, value, numerator, denominator, eligible, observed, missing: Math.max(eligible - observed, 0), status, missing_evidence: missing, detail };
    });
    return {
      scope,
      population: POPULATIONS[population],
      cohort: COHORTS[cohort],
      counts: countsOf(groups.get(scope)),
      usage: usageOf(groups.get(scope)),
      endings: endingsOf(groups.get(scope)),
      architecture: architectureOf(groups.get(scope)),
      author_tests: authorTestsOf(groups.get(scope)),
      headline: HEADLINE.map((id) => all.find((row) => row.id === id)),
      measures: all.filter((row) => row.id.startsWith("M")),
    };
  });

  const distinct = new Map(flags.map((flag) => [canon(flag), flag]));
  return {
    metrics_version: METRICS_VERSION,
    cutoff,
    window: { from, to },
    follow_up_days: FOLLOW_UP_DAYS,
    local_policy_version: local?.policy_version ?? null,
    inputs: { records: read.stats, observations: seen.stats, issues_outside_window: outside },
    flags: [...distinct.keys()].sort().map((key) => distinct.get(key)),
    scopes,
  };
}

// ---------- the Markdown summary ----------

export function scorecardMarkdown(card) {
  const show = (value) => {
    if (value === null) return "not known";
    if (Array.isArray(value)) return value.map(show).join(", ");
    if (typeof value === "object") return Object.entries(value).map(([key, inner]) => `${key} ${show(inner)}`).join(", ");
    return String(value);
  };
  const words = (value) => show(value).replaceAll("_", " ");
  const line = (row) => {
    const value = row.value === null ? "" : row.unit === "fraction" ? String(row.value) : `${row.value} ${row.unit}`;
    const counted = row.denominator === null ? "" : `${row.numerator ?? "not known"} / ${row.denominator}`;
    const detail = Object.entries(row.detail).map(([key, inner]) => `${key.replaceAll("_", " ")}: ${show(inner)}`).join("; ");
    const cells = [row.id, row.name, value, counted, `${row.observed} of ${row.eligible}`, row.status, row.missing_evidence.join("; "), detail];
    return `| ${cells.map((cell) => cell || "—").join(" | ")} |`;
  };
  const head = ["ID", "Measure", "Value", "Counted", "Observed", "Status", "Missing evidence", "Detail"];
  const table = (rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(line)];
  // The two tables of usage and endings. A value that is not known says so. A dash means there is nothing to show.
  const cell = (value) => (value === null ? "not known" : value === true ? "yes" : value === false ? "no" : Array.isArray(value) ? value.join(", ") || "not known" : String(value));
  const grid = (heads, rows) => (rows.length === 0 ? [] : ["", `| ${heads.join(" | ")} |`, `| ${heads.map(() => "---").join(" | ")} |`, ...rows.map((cells) => `| ${cells.join(" | ")} |`)]);
  const several = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const partial = (flag) => (flag ? " The total is partial." : "");
  const blank = (cells) => cells.map(() => "—");
  const usageLines = ({ author, reviewer, tries }) => {
    const spend = author.tries === 0
      ? "no author try in this scope."
      : author.spend_usd === null
        ? `not known, for ${several(author.tries, "author try", "author tries")}.`
        : `${author.spend_usd} USD, from ${author.tries_with_spend} of ${author.tries} author tries.${partial(author.partial)} This is author spend only. It is not the total cost.`;
    const tokens = reviewer.reviews === 0
      ? "no review by a model in this scope."
      : reviewer.input_tokens === null
        ? `not known, for ${several(reviewer.reviews, "review", "reviews")} by a model.`
        : `${reviewer.input_tokens} input and ${reviewer.output_tokens} output, from ${reviewer.reviews_with_tokens} of ${reviewer.reviews} reviews by a model.${partial(reviewer.partial)}`;
    const authorCells = (one) => [cell(one.models), cell(one.max_turns), cell(one.spend_cap_usd), cell(one.stop_reason), one.limit_reached, cell(one.agent_job), cell(one.spend_usd)];
    const reviewerCells = (one) => [cell(one.model), one.verdict ?? "no verdict", cell(one.input_tokens), cell(one.output_tokens)];
    const heads = ["Try", "Author models", "Turn limit", "Spend limit (USD)", "Stop reason", "Limit reached", "Agent job", "Reported spend (USD)", "Reviewer model", "Verdict", "Input tokens", "Output tokens"];
    return [
      "### Model usage",
      "",
      "Usage as the records hold it, try by try. A token count is not a cost, and no price is applied to one.",
      "",
      `- Reported author spend: ${spend}`,
      ...(author.starts_with_no_record > 0 ? [`- Starts with no final record: ${author.starts_with_no_record}. Their usage is not known.`] : []),
      ...(author.tries > 0 ? [`- Author models: ${cell(author.models)}`] : []),
      `- Reviewer tokens: ${tokens}`,
      ...(reviewer.reviews > 0 ? [`- Reviewer models: ${cell(reviewer.models)}`] : []),
      ...grid(heads, tries.map((one) => [one.try, ...(one.author ? authorCells(one.author) : blank(heads.slice(1, 8))), ...(one.reviewer ? reviewerCells(one.reviewer) : blank(heads.slice(8)))])),
    ];
  };
  const endingLines = ({ runs, ended_at: endedAt, ended_because: endedBecause, last_gate_answers: lastAnswers, proposals, by_run: byRun }) => {
    const last = (answer) => (answer ? `${answer.result} (${answer.reason}), try ${answer.try}` : "none");
    const seen = (value) => (value === null ? "not observed" : cell(value));
    const untold = runs.with_final_record === 0 ? "no run with a final record in this scope" : "not recorded";
    return [
      "### How the runs ended",
      "",
      "The stage and the reason a run ended at come from its record. They are shown apart from the last answer the gate gave. A record from before version 5 does not say how its run ended.",
      "",
      `- Runs with a final record: ${runs.with_final_record}. Retried: ${runs.retried}. Stopped: ${runs.stopped}. Ending not recorded: ${runs.ending_not_recorded}. Starts with no final record: ${runs.no_final_record}.`,
      `- Ended at: ${show(endedAt) || untold}`,
      `- Ended because: ${show(endedBecause) || untold}`,
      `- Last gate answers: ${show(lastAnswers)}`,
      `- Proposals: ${proposals.total}. Recommended: ${proposals.recommended}. Merged later: ${proposals.merged_later}. No merge observed: ${proposals.merge_not_observed}. Commit changed: ${proposals.commit_changed}. Assessed: ${proposals.assessed}. Not assessed: ${proposals.not_assessed}.`,
      "",
      "A proposal is a try whose change was written to the branch as a commit. The counts above are separate observations. None is worked out from another, and no rate is worked out from them.",
      ...grid(
        ["Run", "Tries", "Retried", "Stopped", "Ended at", "Reason", "Next", "Last gate answer"],
        byRun.map((run) => [run.run, run.tries, cell(run.retried), cell(run.stopped), run.ended?.stage ?? "not recorded", run.ended?.reason ?? "not recorded", run.ended?.next ?? "not recorded", last(run.last_gate_answer)]),
      ),
      ...grid(
        ["Proposal", "Commit", "Gate answer", "Recommended", "Merged later", "Commit changed", "Assessed"],
        byRun.flatMap((run) => run.proposals).map((one) => [one.try, one.commit.slice(0, 12), one.gate_answer ?? "none", cell(one.recommended), seen(one.merged_later), seen(one.commit_changed), one.assessed ? `yes (${one.assessed_as})` : "no"]),
      ),
    ];
  };
  const architectureLines = ({ adoption, states, results, by_try: byTry }) => {
    const share = (value) => (value === null ? "not known" : String(value));
    const { tries, ...byState } = states;
    return [
      "### Architecture checks",
      "",
      "Where each repo's own architecture check stood, as the gate wrote it down on each try. A record from before version 12 does not say, and reads as unknown. Adoption and the pass rate are two figures. Neither is worked out from the other.",
      "",
      `- Adoption, by run: ${adoption.declared} of ${adoption.known} runs whose record says were of a repo that declares a check. Coverage: ${share(adoption.coverage)}. Unconfigured: ${adoption.unconfigured}. Not known: ${adoption.not_known}.`,
      `- Requirement, by run: ${words(adoption.by_requirement)}`,
      `- State, by try: ${words(byState)}. Tries: ${tries}.`,
      `- Verified results, by try: ${results.passed} passed and ${results.failed} failed, for the pull request head. Pass rate among those ${results.verified}: ${share(results.pass_rate)}.`,
      `- Declared, with no verified result: ${words(results.declared_without_verified_result)}. These are in neither figure.`,
      ...grid(["Try", "Requirement", "State", "Reason"], byTry.map((one) => [one.try, one.requirement.replaceAll("_", " "), one.state.replaceAll("_", " "), (one.reason ?? "none").replaceAll("_", " ")])),
    ];
  };
  // Shown only for a scope with at least one try whose record holds the block.
  const authorTestLines = (rows) =>
    rows.length === 0
      ? []
      : [
          "",
          "### Tests the author asked for",
          "",
          "What came of each test an author asked for before anything was published, as the gate wrote it down. One row for each try of a repo that switches such requests on. A pass here is not a pass of the check command: that is counted from the published commit, above. A duration the record does not hold is shown as not known.",
          ...grid(
            ["Try", "Try number", "Asked", "Ran", "Result", "Reason", "Seconds", "Published"],
            rows.map((one) => [one.try, one.try_number, one.request.replaceAll("_", " "), one.execution, one.result ?? "none", (one.reason ?? "none").replaceAll("_", " "), one.seconds ?? "not known", one.published ? "yes" : "no"]),
          ),
        ];
  const { records, observations } = card.inputs;
  const { from, to } = card.window;
  const lines = [
    `# Scorecard, metrics version ${card.metrics_version}`,
    "",
    `Cutoff: ${card.cutoff}. Window: ${from || to ? `${from ?? "open"} to ${to ?? "open"}, the end not included` : "not set"}. Follow-up window: ${card.follow_up_days} days.`,
    "",
    card.local_policy_version ? `Policy replay: recorded answers were replayed only under the local policy, version ${card.local_policy_version}.` : "Policy replay: none was run.",
    "",
    `Records: ${records.read} read, ${count(records.unique, "unique workflow attempt")}, ${records.repeated} repeated, ${records.conflicting} conflicting, ${records.skipped} skipped.`,
    `Observations: ${observations.read} read, ${observations.used} used, ${observations.repeated} repeated, ${observations.conflicting} conflicting,` +
      ` ${observations.invalid} not valid, ${observations.superseded} superseded, ${observations.after_cutoff} after the cutoff.`,
    "",
    "These rows describe this pipeline's own runs in the files that were read, and nothing wider. A row with a missing input is unavailable. Nothing is estimated.",
  ];
  if (card.flags.length > 0) lines.push("", "## Flags", "", ...card.flags.map((flag) => `- ${flag.flag.replaceAll("_", " ")}: \`${flag.ref}\``));
  for (const scope of card.scopes) {
    const { counts } = scope;
    lines.push(
      "",
      `## ${scope.scope}`,
      "",
      `Population: ${scope.population}. Cohort: ${scope.cohort}.`,
      "",
      `- Issues: ${counts.issues} (${words(counts.eligibility)})`,
      `- Workflow attempts: ${words(counts.workflow_attempts)}`,
      `- Tries: ${show(counts.tries)}`,
      `- Configured checks: ${words(counts.configured_checks)}`,
      `- Reviews: ${words(counts.reviews)}`,
      `- Gate answers: ${show(counts.gate_answers)}`,
      `- Task mix: ${show(counts.task_mix.issues_by_repo) || "no issues"}. Gate answers by tier: ${show(counts.task_mix.answers_by_tier)}`,
      "",
      "### Headline measures",
      "",
      ...table(scope.headline),
      "",
      "### All 18 measures",
      "",
      ...table(scope.measures),
      "",
      ...usageLines(scope.usage),
      "",
      ...endingLines(scope.endings),
      "",
      ...architectureLines(scope.architecture),
      ...authorTestLines(scope.author_tests),
    );
  }
  return `${lines.join("\n")}\n`;
}
