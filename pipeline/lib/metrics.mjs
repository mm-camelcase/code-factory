// Metrics version 1: turns run records and optional observations into a scorecard.
// Plain functions: no files, no clock, no network. bin/metrics.mjs reads the files, replays the policy and writes the result.
// Nothing here feeds the policy gate. The definitions are in docs/metrics.md.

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
const shaped = (pattern) => (value) => typeof value === "string" && pattern.test(value);
const isRepo = shaped(/^[\w.-]{1,100}\/[\w.-]{1,100}$/);
const isId = shaped(/^[\w.:-]{1,100}$/);
const isCommit = shaped(/^[0-9a-f]{7,64}$/);
const isVersion = shaped(/^[\w.+-]{1,40}$/);
const isTime = shaped(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
const FIELD_FITS = { issue: Number.isInteger, run_id: Number.isInteger, run_attempt: Number.isInteger, try: Number.isInteger, commit: isCommit };
const DAY = 24 * 60 * 60 * 1000;

const time = (text) => (isTime(text) ? Date.parse(text) : NaN);
const sum = (list) => list.reduce((total, n) => total + n, 0);
const round = (n, places = 4) => Number(n.toFixed(places));
const amount = (n) => Number.isFinite(n) && n >= 0;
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
// The reader reads none of these. It only hands the saved facts to the policy for the replay, so all five versions read alike.
// It takes each try's own gate answer, never the record's `outcome`, whose meaning changed in version 5.
// Version 6 adds the kinds of protected path a change met to each gate answer, and two more things to the saved facts.
// The reader takes none of them.
// Version 7 adds the size of the change to each try and to the saved facts. The reader does not read it.
const RECORD_VERSIONS = [2, 3, 4, 5, 6, 7];

function isRecord(record) {
  const known = RECORD_VERSIONS.includes(record?.record_version) && isRepo(record.repo) && Number.isInteger(record.run?.id) && Number.isInteger(record.run?.attempt);
  return known && Array.isArray(record.tries) && record.tries.every((entry) => Number.isInteger(entry?.try));
}

// Only the fields the measures need. Titles, summaries, names, links and logs are left behind.
// A workflow attempt is keyed by repo, run id and run attempt, and a try by that plus its number.
export function project(record) {
  const key = `${record.repo}#${record.run.id}#${record.run.attempt}`;
  const tries = record.tries.map((entry) => {
    const { agent, gate } = entry;
    const { result, reason, tier, policy_version: policyVersion } = gate?.decision ?? {};
    return {
      key: `${key}#${entry.try}`,
      agent: agent && {
        mode: ["model", "rehearsal"].includes(agent.mode) ? agent.mode : null,
        spent_usd: amount(agent.spent_usd) ? agent.spent_usd : null,
        stopped_because: typeof agent.stopped_because === "string" ? agent.stopped_because : "",
      },
      head: isCommit(entry.apply?.head_commit) ? entry.apply.head_commit : null,
      checks: typeof entry.checks?.passed === "boolean" ? entry.checks.passed : null,
      review: ["approve", "changes_requested"].includes(entry.review?.verdict) ? entry.review.verdict : null,
      decision: RESULTS.includes(result) ? { result, reason: String(reason ?? ""), tier: String(tier ?? ""), policy_version: String(policyVersion ?? "") } : null,
      facts: gate?.facts ?? null,
    };
  });
  const rehearsal = record.rehearsal === true || tries.some((entry) => entry.agent?.mode === "rehearsal");
  return {
    key,
    repo: record.repo,
    run_id: record.run.id,
    run_attempt: record.run.attempt,
    issue: Number.isInteger(record.task?.issue) ? record.task.issue : null,
    population: rehearsal ? "rehearsal" : record.mode === "practice mode" ? "practice" : "other",
    tries,
  };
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
    const authorTries = item.attempts.flatMap((attempt) => attempt.tries).filter((entry) => entry.agent?.mode === "model");
    const bill = { author: [...authorTries.map((entry) => entry.agent.spent_usd), ...item.attempts.filter((attempt) => attempt.lost).map((attempt) => attempt.authorCost)] };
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
  // The author's stop reason is a word from the agent's own result, such as "completed", "max_turns" or "budget_exhausted".
  const authored = tries.filter((entry) => entry.agent?.mode === "model");
  const stops = authored.map((entry) => entry.agent.stopped_because).filter((word) => word !== "");
  const byTurns = stops.filter((word) => word.includes("max_turns")).length;
  const bySpend = stops.filter((word) => word.includes("budget")).length;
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
  const priced = tries.filter((entry) => entry.agent?.mode === "model" && entry.agent.spent_usd !== null);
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
    tries: { total: tries.length, author: having(tries, (entry) => entry.agent?.mode === "model"), rehearsal: having(tries, (entry) => entry.agent?.mode === "rehearsal") },
    configured_checks: tally(tries.map((entry) => (entry.checks === null ? "not_run" : entry.checks ? "passed" : "failed")), ["passed", "failed", "not_run"]),
    reviews: tally(tries.map((entry) => entry.review ?? "none"), ["approve", "changes_requested", "none"]),
    gate_answers: tally(tries.map((entry) => entry.decision?.result ?? "none"), [...RESULTS, "none"]),
    recorded_author_spend_usd: priced.length > 0 ? round(sum(priced.map((entry) => entry.agent.spent_usd))) : null,
    author_tries_with_spend: priced.length,
    task_mix: { issues_by_repo: Object.fromEntries(repos.map((repo) => [repo, having(issues, (item) => item.repo === repo)])), answers_by_tier: tally(tiers, ["low", "high", "other"]) },
  };
}

// The recorded gate answers that can be replayed under the local policy: same policy version, and the facts are on record.
export function replayPlan(records, policyVersion) {
  const tries = readRecords(records, []).runs.flatMap((run) => run.tries);
  return tries.filter((entry) => entry.decision?.policy_version === policyVersion && entry.facts !== null).map((entry) => ({ key: entry.key, facts: entry.facts }));
}

// records: parsed version 2, 3, 4, 5 or 6 run records. observations: parsed events. replay: { policy_version, answers } from the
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
    const spend = counts.recorded_author_spend_usd === null
      ? "Recorded author spend: not known."
      : `Recorded author spend: ${counts.recorded_author_spend_usd} USD, from ${counts.author_tries_with_spend} of ${counts.tries.author} author tries. This is author spend only. It is not the total cost.`;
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
      `- ${spend}`,
      `- Task mix: ${show(counts.task_mix.issues_by_repo) || "no issues"}. Gate answers by tier: ${show(counts.task_mix.answers_by_tier)}`,
      "",
      "### Headline measures",
      "",
      ...table(scope.headline),
      "",
      "### All 18 measures",
      "",
      ...table(scope.measures),
    );
  }
  return `${lines.join("\n")}\n`;
}
