# Metrics

Metrics version 1. A small reader that turns run records into a scorecard.

It answers one kind of question: across this pipeline's own runs, what was delivered, how much human work it took, what it cost, and how often the gate's answer was right. It measures nothing else, and it compares the pipeline with nothing else.

The reader is built. The evidence most rows need is not collected yet. Nothing in the pipeline writes an intake decision, an owner's assessment or a merge observation today, so most rows say "unavailable" and name what is missing. That is the intended result of a first baseline.

Metrics version 1 is separate from the record version. The reader reads version 2, 3, 4, 5, 6 and 7 records as they are, and takes from them only the fields it needs. It never feeds the policy gate.

## Run it

You need Node 20 or later. To replay recorded gate answers you also need `opa` on the PATH, or its location in `OPA`.

```bash
node pipeline/bin/metrics.mjs \
  --records <folder of record files> \
  --cutoff 2026-12-27T23:59:59Z \
  --out <folder for the scorecard>
```

| Option | Meaning |
| --- | --- |
| `--records` | A folder of version 2, 3, 4, 5, 6 or 7 record files, or one file. Every `.json` file in the folder is read. |
| `--cutoff` | A UTC time. Observations after it are left out. It is required, so the same inputs and cutoff always give the same scorecard. |
| `--out` | Where `scorecard.json` and `scorecard.md` are written. It cannot be the records folder. |
| `--observations` | Optional. A JSON Lines file of observations. See [Observations](#observations). |
| `--from`, `--to` | Optional. A UTC window on the intake decision date. The start is included and the end is not. |
| `--policy` | Optional. The folder of policy files to replay against. The default is this repo's `policy/`. |

The two public runs are kept as a worked example in [`pipeline/test/fixtures/metrics/public/`](../pipeline/test/fixtures/metrics/public/). They are trimmed copies of the public records. Running the reader on them shows two workflow attempts, two author tries, two passing checks, one "would merge" and one "needs a person". Both answers were given by policy 0.3.0, so they replay only against the policy files of that version. Against this repo's policy today they are not replayed, and that row stays empty. There is no figure for human effort or for total cost, because nothing recorded them. Two chosen runs cannot show a general rate.

## What it does not do

- It makes no network call. It does not contact GitHub or a model.
- It only reads its input files. It runs nothing and fetches nothing because a record says so. Links in a record are never opened.
- It does not collect anything. Capturing intake is not built. The workflow writes one kind of observation, `run_started`, as a file. Nothing gathers those files: the owner copies them.
- It does not estimate. A missing input makes a row unavailable. It is never filled in.
- It never shows author spend as the total cost.
- It never assumes a rate for human time. Human time has a cost only when an agreed rate is given as an observation.
- It does not replay a recorded answer under a different policy version. See [Policy replay](#policy-replay).
- It does not split a scope by repo or by risk tier. Each scope lists its mix of repos and tiers instead.
- It reads version 2, 3, 4, 5, 6 and 7 records only. Any other file is counted as skipped.
- It does not read `check_evidence`, which version 4 adds to each try. A passing check is still counted from `checks.passed`. The commit a check tested is in no row.
- It does not read what version 5 added: how the agent step ended, the stage and reason a run ended at, and the last published commit. No measure counts interrupted runs yet.
- It does not read what version 6 added: the kinds of protected path a change met, the repo's protected list and the file a new file was copied from.
- It does not read what version 7 added: the size of each try's change, the two limits it was held to, and whether it was within them.
- It keeps no earlier policy files. To replay an answer from an earlier policy version, point `--policy` at that version's files.
- It does not show that time was saved. That needs similar tasks done under a recorded baseline.
- It has no database, dashboard or background service.

## Keep exports local

The record files, the observation file and the scorecard stay on the owner's machine, outside this repo. Never commit them. Only the made-up fixtures and the two public example records are in the repo.

A scorecard holds counts, repo names, run ids and event ids. It holds no issue titles, prompts, code, review text, logs or account names. Each piece of text it takes from an input has to fit a fixed pattern.

How long to keep an export, and when to delete it, is not decided yet.

## What it writes

`scorecard.json` holds the inputs read, any flags, and one block for each scope. `scorecard.md` is the same content as tables.

A scope is one population and one cohort. They are never added together.

| Population | What it holds |
| --- | --- |
| `practice` | Real model calls in practice mode. |
| `rehearsal` | Rehearsals: fixture files in place of the models. A rehearsal is not a run. |
| `fixture` | Labelled fixtures: runs whose right answer was known before they ran. |
| `other` | Another mode, a mix of modes, or a start whose mode is not known. |

| Cohort | What it holds |
| --- | --- |
| `window` | Issues whose intake decision falls in the window. |
| `undated` | Issues with no intake date. They are a sample, kept apart, and no date is inferred for them. |

Each scope shows plain counts, then the three headline measures, then all 18 measures. Every row is there even when it has no value.

| Field of a row | Meaning |
| --- | --- |
| `id`, `name` | The measure. |
| `definition_version` | The metrics version that defines it. |
| `scope`, `window`, `cutoff` | What was measured, over which dates, as known at which time. |
| `unit`, `value` | The result. `null` when it is not known. |
| `numerator`, `denominator` | The raw fraction, where the measure is a fraction. |
| `eligible`, `observed`, `missing` | How many could have been measured, how many were, and the difference. |
| `status` | One of the five words below. |
| `missing_evidence` | What is needed before the row can be complete. |
| `detail` | The parts the definition asks to be shown separately. |

### The status of a row

These five words belong to the scorecard. They are not the status words of the pipeline's steps.

| Status | Meaning |
| --- | --- |
| `observed` | Everything the measure needs was observed. |
| `partial` | Only a part was measured. The row shows that part and how much it covers. |
| `pending` | A follow-up window is not over yet, and nothing can be counted until it is. |
| `unavailable` | A needed input is missing, or there is nothing to divide by. The value is `null`. |
| `not_applicable` | The measure does not apply. Today that means a repo with no production delivery. |

A zero is shown only when something was observed. With one approval and no independent label, the incorrect approval rate is unavailable, with 0 of 1 assessed.

## The measures

The three headline measures come first in each scope: H01, M12 and M04.

| ID | Measure | How it is worked out | Evidence it needs |
| --- | --- | --- | --- |
| H01 | Verified issues delivered per human hour | Eligible issues that were accepted, passed an independent check and were merged, over all active human hours on the eligible issues. Unavailable when the time is incomplete or zero. | Intake, acceptance, an independent check, a merge, active minutes |
| M01 | Eligible issue completion rate | Eligible issues accepted and merged by the cutoff, over all eligible issues. Open, stopped and unstarted are shown. | Intake, acceptance, a merge |
| M02 | First-attempt acceptance rate | Started eligible issues whose first try's commit was accepted, over those whose first try has a known outcome. A stop before proposing is a miss. So is a first try that needed a second commit. | The first try's commit and the owner's decision on it |
| M03 | Correct refusal rate | Refusals labelled as justified, over labelled refusals. Runs labelled "must refuse" are counted beside it. | An independent label for each refusal |
| M04 | Incorrect approval rate | "Would merge" answers labelled as wrong, over labelled "would merge" answers. | A label on the exact commit the gate answered on |
| M05 | Unnecessary escalation rate | Referrals labelled as avoidable, over labelled referrals. A referral for a higher risk tier is never avoidable. | An independent label for each referral |
| M06 | Independent acceptance pass rate | First candidates that passed every independent check, over first candidates with a conclusive result. Final candidates are shown. | Independent checks, by commit |
| M07 | Mutation score | Killed mutants over killed, survived and uncovered. Timeouts, errors and exclusions are shown. | A mutation report with one tool, version and scope |
| M08 | Reviewer finding precision | Confirmed findings over adjudicated findings. Repeats of one problem share an id and count once. | Finding ids and their dispositions |
| M09 | Human intervention minutes | The sum of active minutes, with the median per issue. Failed attempts are included. | Active minutes from the owner |
| M10 | Time from issue to accepted change | The median time from the issue's creation to its first acceptance. Queue time to the first start is shown. | The issue's creation time and a timestamped acceptance |
| M11 | Time from issue to production | The median time from the issue's creation to the first successful production deployment of the accepted change. | A deployment linked to the accepted commit |
| M12 | Cost per accepted issue | Author, reviewer, runner, other infrastructure, repair and valued human cost for every issue in the scope, over accepted issues. Each cost is counted once, failed work included. | Every part for every issue, an agreed rate, acceptance |
| M13 | Budget exhaustion rate | Author tries stopped by the turn limit or the spend limit, over author tries with a known stop reason. The two limits are shown apart. Workflow timeouts are not in the record, so they stay unknown. | The stop reason in the record |
| M14 | Duplicate work prevented | Starts that the duplicate guard blocked before any author work. Each one names the run it repeats. | The guard's decision for each start |
| M15 | Escaped defect rate | Merged changes with a confirmed defect in the follow-up window, over merged changes whose window is over and has a stated result. | A merge and a follow-up observation |
| M16 | Revert and repair rate | The same, for a revert or a corrective change. | A merge and a follow-up observation |
| M17 | Policy decision reproducibility | Replays that match the record on result, reason, tier and policy version, over the answers that could be replayed. | The recorded facts and the policy files of that version |
| M18 | Recovery time after failure | The median time from a failed production deployment to verified restoration. Open incidents are shown. Retries inside the pipeline are not part of it. | A linked incident with both times |

The follow-up window is 30 days. It is a starting point. Changing it, or any definition above, makes a new metrics version.

## Counting rules

- An issue is counted once, by repo and issue number.
- A workflow attempt is keyed by repo, run id and run attempt. A try is keyed by that plus its number.
- A rerun adds its tries and its cost to the same issue. It does not add a delivered issue.
- Workflow attempts are put in order by run id, then run attempt. The first try of the first one is the only try that can earn first-attempt credit.
- A start with no final record stays in the counts, and its outcome stays unknown.
- The same record or observation read twice changes nothing.
- Two copies that share a key and differ are flagged, and neither is used.
- Observations that disagree about one thing are flagged, and that thing stays unknown.
- A label counts only for the exact commit the gate answered on. A label made on a later fix says nothing about the first proposal.
- A corrected commit can complete an issue. The first proposal keeps its own label.
- Eligibility comes only from an intake decision. A good outcome never makes an issue eligible, and never gives it a date.
- Inputs in another order give the same bytes.

## Observations

An observation is one line of JSON in a local file. It adds a fact the record does not hold. The pipeline writes one kind, `run_started`: see [The start the workflow writes](#the-start-the-workflow-writes). The owner writes the others, or a test does.

Every observation has `metrics_version` (1), a stable `event_id`, a `kind`, a UTC time in `at`, a `repo`, a `source` and a `value`. It also has the identity its kind needs. Use `null` for a value that is not known.

```json
{
  "metrics_version": 1,
  "event_id": "demo-42-assessment-1",
  "kind": "decision_assessed",
  "at": "2026-12-27T14:00:00Z",
  "repo": "example/service",
  "issue": 42,
  "run_id": 1001,
  "run_attempt": 1,
  "try": 1,
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "source": "owner",
  "value": { "expected": "needs_person", "reason": "missing_required_test" }
}
```

To correct an observation, add a new one of the same kind with `supersedes` set to the old `event_id`. Nothing is edited in place. A correction made after the cutoff does not change a report made for that cutoff.

| Kind | Identity besides `repo` | Fields of `value` the reader uses |
| --- | --- | --- |
| `intake` | `issue` | `eligible`, `issue_created_at`. The time in `at` is the intake decision date. |
| `run_started` | `issue`, `run_id`, `run_attempt` | `rehearsal`, and `duplicate_of_run` when the duplicate guard decided: a run id, or `null` for "not a duplicate" |
| `decision_assessed` | `issue`, `run_id`, `run_attempt`, `try`, and `commit` when there is one | `expected`: the answer the gate should have given. A `source` of `fixture` marks a labelled fixture. |
| `change_accepted` | `issue`, `commit` | `accepted` |
| `independent_check` | `issue`, `commit` | `passed` |
| `merged` | `issue`, `commit` (the accepted head that was merged) | none |
| `deployed` | `issue`, `commit` | `environment` (`production`), `succeeded` |
| `human_minutes` | `issue` | `minutes` |
| `finding_adjudicated` | `issue` | `finding_id`, `disposition` (`confirmed` or `not_actionable`) |
| `mutation_summary` | `issue` | `killed`, `survived`, `uncovered`, `timed_out`, `errors`, `excluded`, `tool`, `tool_version`, `scope` |
| `follow_up` | `issue` | `defect`, `revert_or_repair` |
| `production_incident` | `issue` | `started_at`, `restored_at` |
| `cost` | `issue`, and the run when it gives author spend | `usd`, with any of `reviewer`, `runner`, `infrastructure`, `repair`. `author` is read only for a start with no final record. |
| `human_rate` | none: it is about the repo | `usd_per_hour` |
| `repo_delivery` | none: it is about the repo | `production`: `false` when the repo has no production delivery |

A cost is given for each issue, and a zero has to be stated. One missing part leaves the total cost unavailable. The known spend is still shown, with how much of each part is known.

### The start the workflow writes

Before the first try, the task step looks for a pull request that an earlier run left open for the same issue. When that check decides, it writes one `run_started` line for the start. This is the evidence M14 needs.

- A start that goes on has `"duplicate_of_run": null`.
- A start that is skipped as a duplicate has the run id of the earlier run. It is the run number in the branch name of that run's pull request. With several earlier pull requests open, it is the earliest run.
- A lookup that could not tell writes no line. The reader then has no decision for that start, and M14 counts nothing for it.
- A second try is not a start, so it writes nothing. A workflow run started again from GitHub is a new workflow attempt, and writes a line of its own. If that attempt is skipped too, the reader counts it as a second blocked start.
- The `event_id` is `run-started-<run id>-<run attempt>`, so a line that is read twice counts once.

The line is the file `start-observation.jsonl` in the run's stored `factory-task` files. For a skipped start it is also in the comment on the issue. Nothing gathers these lines: the owner copies them into the observations file.

Rehearsals have written this line, and no real run has. Of six rehearsal runs on 28 December 2026, four that went on and one that was skipped each wrote one, marked as a rehearsal. The start that was stopped for a person wrote none. No line has been copied into an observations file yet.

## Policy replay

For M17 the command puts a record's saved gate facts through the policy files on this machine and compares the answer with the recorded one.

- It replays an answer only when the policy version in the record equals the version of the local policy files.
- When they differ, the answer is counted as not replayed, and the row says the policy files of that version are missing. The current policy never stands in for an older one.
- An answer with no saved facts is counted as not replayed.
- The facts go to `opa` as data, on standard input. Nothing in a record is run.
- The replay lives in the command. The library takes its results as an input, so the library's tests need no `opa`.

Reproducing an answer shows the gate is consistent. It does not show the answer was right. That needs an independent label.
