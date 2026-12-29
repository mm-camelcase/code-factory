# Metrics

Metrics version 1. A small reader that turns run records into a scorecard.

It answers one kind of question: across this pipeline's own runs, what was delivered, how much human work it took, what it cost, and how often the gate's answer was right. It measures nothing else, and it compares the pipeline with nothing else.

The reader is built. The evidence most rows need is not collected yet. Nothing in the pipeline writes an intake decision, an owner's assessment or a merge observation today, so most rows say "unavailable" and name what is missing. That is the intended result of a first baseline.

Metrics version 1 is separate from the record version. The reader reads version 2 to 13 records as they are, and takes from them only the fields it needs. It never feeds the policy gate.

Beside the measures it reports three more things from the records: [the model usage of each try](#model-usage), [how each run ended](#how-the-runs-ended), and [where each repo's architecture check stood](#architecture-checks). All three are observations, and none is a measure. No rate is worked out from the first two. The third gives two fractions, kept apart.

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
| `--records` | A folder of version 2 to 13 record files, or one file. Every `.json` file in the folder is read. |
| `--cutoff` | A UTC time. Observations after it are left out. It is required, so the same inputs and cutoff always give the same scorecard. |
| `--out` | Where `scorecard.json` and `scorecard.md` are written. It cannot be the records folder. |
| `--observations` | Optional. A JSON Lines file of observations. See [Observations](#observations). |
| `--from`, `--to` | Optional. A UTC window on the intake decision date. The start is included and the end is not. |
| `--policy` | Optional. The folder of policy files to replay against. The default is this repo's `policy/`. |

The two public runs are kept as a worked example in [`pipeline/test/fixtures/metrics/public/`](../pipeline/test/fixtures/metrics/public/). They are trimmed copies of the public records. Running the reader on them shows two workflow attempts, two author tries, two passing checks, one "would merge" and one "needs a person". Both answers were given by policy 0.3.0, so they replay only against the policy files of that version. Against this repo's policy today they are not replayed, and that row stays empty. There is no figure for human effort or for total cost, because nothing recorded them. Two chosen runs cannot show a general rate.

Under "Model usage" the same two records show the author's model, each try's limits and its stop reason, and the spend the two author tries reported, added up. That sum is author spend only. The reviewer's model is named. Its token counts are not known, because both records are version 2 and a record kept no token counts before version 7. Under "How the runs ended" both endings are not recorded, because a record says how its run ended only from version 5. One proposal was recommended. No merge and no owner's assessment is among the inputs, so both proposals stay "not observed" and "not assessed". Nothing in these two records gives a reviewer cost, says whether a person agreed with the gate, or gives a success rate.

Neither public run was retried or stopped, and neither is a rehearsal. [A worked summary](#a-worked-summary) shows those cases on made-up records.

## What it does not do

- It makes no network call. It does not contact GitHub or a model.
- It only reads its input files. It runs nothing and fetches nothing because a record says so. Links in a record are never opened.
- It does not collect anything. Capturing intake is not built. The workflow writes one kind of observation, `run_started`, as a file. Nothing gathers those files: the owner copies them.
- It does not estimate. A missing input makes a row unavailable. It is never filled in.
- It never shows author spend as the total cost.
- It puts no price on a token count. The reviewer's tokens stay counts.
- It never assumes a rate for human time. Human time has a cost only when an agreed rate is given as an observation.
- It does not replay a recorded answer under a different policy version. See [Policy replay](#policy-replay).
- It does not split a scope by repo or by risk tier. Each scope lists its mix of repos and tiers instead.
- It reads version 2 to 13 records only. Any other file is counted as skipped.
- Of `check_evidence`, which version 4 adds to each try, it reports one block: the architecture status that version 12 adds. A passing check is still counted from `checks.passed`. The commit a check tested is in no row.
- Of what version 5 added, it reads how the agent's job ended and the record's `terminal`: the try, the stage, the reason and the next action a run ended at. It does not read `last_decision` or `last_published_commit`. The last gate answer is taken from the tries themselves.
- No measure counts interrupted runs. They are counted under [How the runs ended](#how-the-runs-ended), beside the 18 measures.
- It does not confirm a timeout. See [Limit stops and timeouts](#limit-stops-and-timeouts).
- It does not carry the reviewer's reason for giving no verdict. That reason is free text.
- It does not read what version 6 added: the kinds of protected path a change met, the repo's protected list and the file a new file was copied from.
- It does not read what version 8 added: the size of each try's change, the two limits it was held to, and whether it was within them.
- It does not read what version 9 added: the lines of each try's change split by category of file, and the size budget's band.
- Version 10 changed what the record keeps of free text. It did not change what the reader takes. The reader does not read what version 10 added: the `left_out` lists, and what became of the check's output and the reviewer's words. See [`free-text.md`](free-text.md).
- It reports nothing of what version 11 added: a target repo's architecture check, as its settings declare it and as the checks job reported it, and the `architecture` block of a try. It uses the check's entry in `check_evidence` for one thing only: to hold the version 12 status against it.
- Of what version 12 added, it reads three fixed words for each try: the requirement, the state and the reason. It does not read the two commits or the link. See [Architecture checks](#architecture-checks).
- Of what version 13 added, it lists each try's `author_test` block: three fixed words, the reason, the try number, the seconds, the exit code and whether the try published. It does not read the commits or the trees, and no measure uses the list. See [Tests the author asked for](#tests-the-author-asked-for).
- It keeps no earlier policy files. To replay an answer from an earlier policy version, point `--policy` at that version's files.
- It does not show that time was saved. That needs similar tasks done under a recorded baseline.
- It has no database, dashboard or background service.

## Keep exports local

The record files, the observation file and the scorecard stay on the owner's machine, outside this repo. Never commit them. Only the made-up fixtures and the two public example records are in the repo.

A scorecard holds counts, amounts, repo names, run ids, event ids, commit ids, model ids and plain codes such as a stage or a reason. It holds no issue titles, prompts, code, review text, logs or account names. Each piece of text it takes from an input has to fit a fixed pattern. A model id or a code in any other form is written as `other`. From record version 10 the record itself is built with the same patterns: see [`free-text.md`](free-text.md#what-the-record-keeps).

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

After the measures each scope has three more blocks, `usage`, `endings` and `architecture`. They are described under [Model usage](#model-usage), [How the runs ended](#how-the-runs-ended) and [Architecture checks](#architecture-checks). It also has one list, `author_tests`, described under [Tests the author asked for](#tests-the-author-asked-for). The list is empty for a scope with no such test.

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
| M13 | Budget exhaustion rate | Author tries stopped by the turn limit or the spend limit, over author tries with a known stop reason. The two limits are shown apart. An author try with no stop reason is in neither part of the fraction, and the row is then partial. Workflow timeouts are not in the record, so they stay unknown. | The stop reason in the record |
| M14 | Duplicate work prevented | Starts that the duplicate guard blocked before any author work. Each one names the run it repeats. | The guard's decision for each start |
| M15 | Escaped defect rate | Merged changes with a confirmed defect in the follow-up window, over merged changes whose window is over and has a stated result. | A merge and a follow-up observation |
| M16 | Revert and repair rate | The same, for a revert or a corrective change. | A merge and a follow-up observation |
| M17 | Policy decision reproducibility | Replays that match the record on result, reason, tier and policy version, over the answers that could be replayed. | The recorded facts and the policy files of that version |
| M18 | Recovery time after failure | The median time from a failed production deployment to verified restoration. Open incidents are shown. Retries inside the pipeline are not part of it. | A linked incident with both times |

The follow-up window is 30 days. It is a starting point. Changing it, or any definition above, makes a new metrics version.

## Model usage

The `usage` block of a scope holds what the records say the two models used. It adds nothing the records do not say.

| Field | Meaning |
| --- | --- |
| `author.tries` | Author tries in the scope. |
| `author.tries_with_spend` | How many of them reported a spend. |
| `author.spend_usd` | The sum of the spend those tries reported. `null` when none reported one. |
| `author.partial` | `true` when a sum is shown and it leaves something out: an author try with no reported spend, or a start with no final record. |
| `author.starts_with_no_record` | Starts with no final record, apart from those marked as a rehearsal. Their tries and their usage are not known. |
| `author.models` | The author model ids the records name. |
| `reviewer.reviews` | Tries whose review step ran with a model, and not with a rehearsal file. |
| `reviewer.reviews_with_tokens` | How many of them have both token counts. |
| `reviewer.input_tokens`, `reviewer.output_tokens` | The sums over those reviews. `null` when no review has counts. |
| `reviewer.partial` | `true` when sums are shown and one of those reviews has no counts. |
| `reviewer.models` | The reviewer model ids the records name. |
| `tries` | One row for each try, in the order the reader counts them. |

A row of `tries` has the try's id, the issue, and two parts.

| Field | Meaning |
| --- | --- |
| `try` | The try's id: repo, run id, run attempt and try number. |
| `author` | `null` when no author model was called, as in a rehearsal. |
| `author.models` | The model ids the agent's result names. |
| `author.max_turns`, `author.spend_cap_usd` | The two limits the try ran under. |
| `author.stop_reason` | The stop reason in the agent's result. |
| `author.limit_reached` | `turns`, `spend`, `none` or `not_known`. See [Limit stops and timeouts](#limit-stops-and-timeouts). |
| `author.agent_job` | How GitHub said the agent's job ended. Records hold it from version 5. |
| `author.spend_usd` | The spend the try reported. |
| `reviewer` | `null` unless the try's review step ran with a model. |
| `reviewer.model`, `reviewer.verdict` | The reviewer's model id, and its verdict when it gave one. |
| `reviewer.input_tokens`, `reviewer.output_tokens` | The token counts the reviewer's API reported. |

- A value that is not known is `null` in `scorecard.json` and "not known" in `scorecard.md`. A zero is shown only when a zero was reported.
- The author's spend is what its command line reported for its own model calls. Nothing checks it against a bill.
- A try that left no agent result has no models, no limits, no stop reason and no spend. They are all not known.
- A review step that ran with a model did not always get an answer. The change may have been empty or too large, or the call may have failed. The record does not say which in a fixed form. Such a review has no token counts, so its counts are not known, and the sums are marked as partial.
- An author spend given by a `cost` observation, for a start with no final record, is used by M12 only. It is not added here.
- `counts.recorded_author_spend_usd` is the same sum as `author.spend_usd`. It is kept for readers of earlier scorecards.

### Token counts in the record

From record version 7, each try's `review` in the record holds the reviewer's token counts:

```json
"tokens": { "input": 1200, "output": 300 }
```

- The counts are the ones the reviewer's API reported for that review. The review step already wrote them down. The record left them out before version 7.
- `tokens` is `null` when no count is known: a rehearsal, a review that made no call, or a call that failed or was refused.
- One count can be `null` beside a known one. A count is kept only when it is a whole number of zero or more.
- A version 2 to 6 record has no `tokens`. The reader shows its counts as not known, never as zero.
- No policy rule reads the counts.

### Limit stops and timeouts

`limit_reached` says whether the agent's own result names a limit as its stop reason.

| Value | Meaning |
| --- | --- |
| `turns` | The stop reason names the turn limit. |
| `spend` | The stop reason names the spend limit. |
| `none` | There is a stop reason, and it names neither limit. |
| `not_known` | There is no stop reason. |

Only the agent's own result confirms a stop at a limit. `agent_job` is a different fact: `success`, `failure`, `cancelled` or `skipped`, as GitHub reports a job. None of the four words names a time limit. A try whose job was cut off leaves no agent result, whatever cut it off. So the reader never counts a timeout, and it never counts a cut-off try as a stop at a limit. M13 keeps `workflow_timeouts` as `null`.

Which word GitHub gives a job that ran out of time has not been checked here. Which stop reason the author's command line writes when it stops at a limit has not been seen on a public run either: both public records say `completed`.

### What M12 still lacks

The reported author spend is not the cost of delivering a change. M12 stays unavailable until every part below is known for every issue in the scope.

- Reviewer cost. The record holds token counts from version 7 and no cost. A count becomes a cost only with a dated price, and the reader holds no prices.
- Runner time, other infrastructure and repair work. Nothing collects them. They come only from `cost` observations.
- Human time. It needs the active minutes and an agreed rate, both as observations.
- The author spend of a try that was cut off. It left no report, and no observation can give it yet.
- The author spend of a start with no final record. It is known only when a `cost` observation gives it.
- Acceptance. The measure divides by accepted issues, and nothing in the pipeline writes an acceptance yet.

Even with every part, the author part is the command line's own report. Nothing compares it with a bill.

## How the runs ended

The `endings` block of a scope says how each run ended, apart from what the gate last answered.

| Field | Meaning |
| --- | --- |
| `runs.with_final_record` | Workflow attempts that left a final record. |
| `runs.no_final_record` | Starts with no final record. Nothing is known of how they ended. |
| `runs.retried` | Runs with a second try on record, or with a second try that was due. |
| `runs.stopped` | Runs whose record gives one of the three stopping reasons below. |
| `runs.ending_not_recorded` | Runs whose record does not say how the run ended. Records before version 5 do not. |
| `ended_at`, `ended_because` | Counts by the stage and by the reason the runs ended at. |
| `last_gate_answers` | Counts by the last answer a gate gave in each run. `none` when no gate answered. |
| `proposals` | Counts over the proposals. See [Proposals](#proposals). |
| `by_run` | One row for each run: `run`, `issue`, `tries`, `retried`, `stopped`, `ended`, `last_gate_answer` and its `proposals`. |

- `ended` is the record's `terminal` as it stands: the try, the stage, the reason and the next action. The reader does not work it out.
- `last_gate_answer` is the last answer a gate gave in that run, with its try and its reason.
- The two can differ. When a second try was due and left no answer, the run ended with the reason `second_try_left_no_answer`, and the last gate answer is still the first try's "try again".
- A run is stopped when its ending reason is `agent_run_interrupted`, `second_try_left_no_answer` or `no_gate_answer`.
- For a record that does not say how its run ended, `ended` and `stopped` are `null`. Nothing is inferred from the gate's answer.
- A rehearsal is never in a `practice` scope, so its ending is never counted with the real runs there.

### Proposals

A proposal is a try whose change was written to the branch as a commit. Four things are observed of each one, and none is worked out from another.

| Field | Meaning |
| --- | --- |
| `recommended` | The gate answered "would merge" on this commit. |
| `merged_later` | `true` when a `merged` observation names the proposal's issue. `null` when there is none: a merge that was not seen is not known, and it is never counted as "not merged". |
| `commit_changed` | `true` when a merge was seen and the merged commit is not this one. `null` when no merge was seen. |
| `assessed`, `assessed_as` | Whether the owner assessed the gate's answer on this exact commit, and the answer the owner expected. |

- An assessment is matched by the rule the measures use: it counts only for the try and the exact commit it names. One made on another commit is flagged as `assessment_of_another_commit`, and the proposal stays not assessed.
- A recommendation is not a merge, and a merge is not an assessment. A proposal can be recommended, merged with another commit, and never assessed.
- No rate is worked out from these counts. Whether the gate was right is M04, and it needs labels.

## Architecture checks

The `architecture` block of a scope says where each repo's own architecture check stood, as the gate wrote it down on each try. The states are described in [`architecture-check.md`](architecture-check.md#where-the-check-stands). The block is optional reading: no measure uses it.

It answers two questions, and keeps them apart:

- **Adoption**: of the runs whose record says, how many were of a repo that declares a check at all.
- **Results**: of the tries whose check passed or failed for the pull request's head, how many passed.

| Field | Meaning |
| --- | --- |
| `adoption.runs` | Runs with a final record. |
| `adoption.known` | Runs whose record says whether a check is declared. |
| `adoption.declared`, `adoption.unconfigured` | Of those, the runs of a repo that declares a check, and of a repo that declares none. |
| `adoption.not_known` | Runs whose record does not say. Records before version 12 do not. |
| `adoption.coverage` | `declared` over `known`. `null` when `known` is 0. |
| `adoption.by_requirement` | Counts of runs by requirement: `required`, `advisory`, `held_as_required`, `none`, `unknown`. |
| `adoption.by_repo` | The same five counts as the first rows, for each repo. |
| `states` | Counts of tries by state, and the number of tries. |
| `results.verified` | Tries in the state `verified_passed` or `failed`. |
| `results.passed`, `results.failed` | The two parts of that count. |
| `results.pass_rate` | `passed` over `verified`. `null` when `verified` is 0. |
| `results.declared_without_verified_result` | Tries of a declared check in the state `missing`, `inconclusive` or `stale`. |
| `by_try` | One row for each try: `try`, `issue`, `requirement`, `state` and `reason`. |

- Adoption is counted by run, because the settings are read once for a run. Results are counted by try, because each try has its own commit.
- The two fractions have different bottoms, and neither is worked out from the other. A repo with no check lowers coverage and is in no pass rate. A declared check that never ran is in coverage and in no pass rate.
- A try whose record holds no status is `unknown`. It is not counted as unconfigured, as zero, or as a pass. This holds for every record before version 12, whatever its older fields say.
- A status is read through the record's own reader. One that says a pass, a failure or a stale result counts only when the check's entry in the same evidence says so too.
- A failed advisory check counts as `failed` here. The state says what was observed. Whether the gate required it is the `requirement`.
- These are counts over the records given. With few runs they describe those runs and nothing more.

These counts have run in this repo's own tests and, once, by hand on one machine over the eight records of the rehearsals of 29 December 2026. No real run has written a record that holds a status, so every try of a real run reads as `unknown` today.

## Tests the author asked for

A repo can switch on a test before publication: the author asks, and the check command runs on its candidate before a branch or a pull request is written. See [`author-tests.md`](author-tests.md). From record version 13 the record of such a repo holds an `author_test` block for each try.

The `author_tests` list of a scope has one row for each try whose record holds that block. It is optional reading: no measure uses it.

| Field of a row | Meaning |
| --- | --- |
| `try` | The try's key: the repo, the run, the attempt and the try. |
| `issue` | The issue's number. |
| `try_number` | 1 or 2. |
| `request` | `none`, `check`, `refused` or `not_known`. |
| `execution` | `none`, `skipped`, `interrupted` or `ran`. |
| `result` | `passed` or `failed` for a command that ran. If not, `null`. |
| `reason` | A fixed word for anything that is not a plain pass or failure. If there is none, `null`. |
| `seconds` | How long the command took. `null` when the record does not hold it. |
| `exit_code` | The command's exit code. `null` when the record does not hold it. |
| `published` | Whether that try wrote a commit. |

In `scorecard.md` the section is there only for a scope with at least one row.

- A pass in this list is not a pass of the check command. A passing check is still counted from `checks.passed`, which is about the published commit.
- A try with a request that was refused, or with no request, has a row too. Its execution is `none`.
- Seconds that the record does not hold are not known. They are never shown as zero.
- The list adds up nothing. It gives no rate and no average, and with no real run through it there is nothing to add up.
- A record from before version 13, and a record of a repo that has not switched this on, holds no block and adds no row.

## A worked summary

The records below are made up. They are built in [`pipeline/test/usage.test.mjs`](../pipeline/test/usage.test.mjs), in a repo that does not exist, and no model was called for them. The tests there pin every line shown here.

There are eight made-up records. Seven are written as runs with models, and one as a rehearsal. The rehearsal is in its own scope, `rehearsal/undated`, with no author try and no review by a model. These are the seven others, in `practice/undated`:

| Run | Tries | Retried | Stopped | Ended at | Reason | Next | Last gate answer |
| --- | --- | --- | --- | --- | --- | --- | --- |
| example/notes#7001#1 | 1 | no | no | gate | low_risk_all_clear | merge_by_hand | would_merge (low_risk_all_clear), try 1 |
| example/notes#7002#1 | 2 | yes | no | gate | low_risk_all_clear | merge_by_hand | would_merge (low_risk_all_clear), try 2 |
| example/notes#7003#1 | 2 | yes | yes | agent | agent_run_interrupted | decide_on_pull_request | needs_person (agent_run_interrupted), try 2 |
| example/notes#7004#1 | 1 | yes | yes | not_known | second_try_left_no_answer | decide_on_pull_request | try_again (checks_failed), try 1 |
| example/notes#7005#1 | 1 | no | yes | agent | agent_run_interrupted | start_again_or_take_over | needs_person (agent_run_interrupted), try 1 |
| example/notes#7006#1 | 1 | no | yes | agent | agent_run_interrupted | start_again_or_take_over | needs_person (agent_run_interrupted), try 1 |
| example/notes#7007#1 | 1 | no | no | review | no_review | decide_on_pull_request | needs_person (no_review), try 1 |

- Runs with a final record: 7. Retried: 3. Stopped: 4. Ending not recorded: 0. Starts with no final record: 0.
- Reviewer tokens: 4700 input and 1200 output, from 3 of 4 reviews by a model. The total is partial.

Run 7004 shows why the two columns are kept apart: its second try left nothing, and its last gate answer is still the first try's. Run 7003 was retried and then stopped. Runs 7005 and 7006 stopped at the turn limit and at the spend limit, and M13 counts 2 of 7 tries with a known stop reason, out of 9 author tries. The other two tries have no stop reason: one job was cut off, and one result did not give one.

Of the nine author tries, seven reported a spend. The reader adds those seven up and marks the sum as partial.

The owner's observations name two issues. On one, the owner assessed the recommended commit and merged it. On the other, the owner assessed and merged a later commit, so that assessment is flagged and both of the run's proposals stay not assessed:

| Proposal | Commit | Gate answer | Recommended | Merged later | Commit changed | Assessed |
| --- | --- | --- | --- | --- | --- | --- |
| example/notes#7001#1#1 | a1a1a1a1a1a1 | would_merge | yes | yes | no | yes (would_merge) |
| example/notes#7002#1#1 | b1b1b1b1b1b1 | try_again | no | yes | yes | no |
| example/notes#7002#1#2 | b2b2b2b2b2b2 | would_merge | yes | yes | yes | no |
| example/notes#7003#1#1 | c1c1c1c1c1c1 | try_again | no | not observed | not observed | no |
| example/notes#7004#1#1 | d1d1d1d1d1d1 | try_again | no | not observed | not observed | no |
| example/notes#7007#1#1 | e1e1e1e1e1e1 | needs_person | no | not observed | not observed | no |

- Proposals: 6. Recommended: 2. Merged later: 3. No merge observed: 3. Commit changed: 2. Assessed: 1. Not assessed: 5.

## Counting rules

- An issue is counted once, by repo and issue number.
- A workflow attempt is keyed by repo, run id and run attempt. A try is keyed by that plus its number.
- A rerun adds its tries and its cost to the same issue. It does not add a delivered issue.
- Workflow attempts are put in order by run id, then run attempt. The first try of the first one is the only try that can earn first-attempt credit.
- A start with no final record stays in the counts, and its outcome stays unknown.
- An author try is a try where the author's model was called, or may have been. Either the record marks the agent's result as a model's, or the run is not a rehearsal and the try has no agent result that says what made it. A try that left no result may have been cut off after the model was called, so it is counted, and its spend and stop reason are not known. A try whose agent job was skipped is not counted: the job did not run.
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
