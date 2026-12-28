# The hand-over

What the agent step gives the rest of the pipeline. Version 1.

The pipeline does not depend on where the agent ran. It depends only on this hand-over. Anything that can produce it could be a place for the agent to run. One place is built today: a GitHub-hosted machine. The others in [`factory/places.json`](../factory/places.json) are plans.

## What it is

Two files in one folder.

| File | What it holds |
| --- | --- |
| `change.patch` | The proposed change, as `git diff --cached --binary --full-index` writes it, against the base commit. It may be empty. |
| `agent.json` | The result file: a few facts about the agent run. |

Nothing else in the folder is read.

There is one other shape. When the early screen finds a key, or cannot give a result, the folder holds one file only: a short `agent.json`, and no patch. See [The early screen](#the-early-screen).

## The result file

These fields are required.

| Field | Meaning |
| --- | --- |
| `hand_over_version` | `1` |
| `base_commit` | The full id of the commit the change was made against. |
| `place` | Where the agent ran. One of the ids in `factory/places.json`. |
| `mode` | `"model"` or `"rehearsal"`. A rehearsal calls no model. |
| `finished` | `true` or `false`: whether the agent run ended normally. |

A result file can pass the check and still say `finished: false`. The check asks whether the hand-over is well formed. Whether the run finished is a separate fact. See [Accepted is not finished](#accepted-is-not-finished).

These fields are optional. They are what the place says about the run.

| Field | Meaning |
| --- | --- |
| `models` | The model names used. |
| `turns` | The number of steps the agent took. |
| `spent_usd` | Spend, as the place measured it. |
| `stopped_because` | Why the run ended. |
| `tool_calls_denied` | How many tool calls were refused. |
| `limits` | The caps that were set. |
| `summary` | The agent's own summary, as text. |
| `note` | A short note from the place. |
| `early_screen` | Only in the short result file. What the early screen answered. See [The early screen](#the-early-screen). |

## The early screen

An upload is stored on GitHub, where other people can read it: anyone who is signed in and can read the repo can download it. On a public repo that is anyone with an account. So the agent job looks for keys before it uploads anything, and the apply job looks again afterwards.

The agent job uses the same scanner as the apply job, at the same version and checksum, fetched after the agent has ended. The scanner reads three things:

- `change.patch`, exactly as it would be uploaded.
- `agent.json`, exactly as it would be uploaded. The agent's own summary is in it.
- The text inside `agent.json`, with its line breaks put back. In the file a line break is written as `\n`, and the scanner misses a key that starts right after one.

The scanner runs in an empty folder, with an empty environment, and it does not honour "allow" comments. So it uses its built-in rules and nothing else. It reads no settings file and no ignore file from the repo, because the agent could have written one.

There are three outcomes.

| Outcome | What is uploaded | What happens next |
| --- | --- | --- |
| Nothing found | Both files, unchanged. | The apply job checks the hand-over and scans the change again, as before. |
| A possible key found | One short `agent.json`. | The apply job applies nothing and records that a key was found. The gate answers "refused", with the reason `key_in_change`. No branch is written and there is no second try. |
| No result | One short `agent.json`. | The agent job stops with an error. The apply job applies nothing, writes no scan result and stops too. The gate answers "needs a person", with the reason `scan_result_missing`. No branch is written and there is no second try. |

"No result" means one of two things. The scanner failed: it could not be fetched or run, or it left no report that could be read. Or the scanner could not read into the hand-over: a file is missing, the result file is not readable, or the patch holds a binary file. Git packs a binary file, and a key inside one cannot be seen.

The short `agent.json` holds the five required fields, each one only if it has its fixed form, and this:

| Field | Meaning |
| --- | --- |
| `early_screen.result` | `"key_found"` or `"unknown"`. |
| `early_screen.reason` | Only with `"unknown"`: `"scanner_failed"` or `"not_inspectable"`. |

It holds no patch, no summary, no note and nothing from the scanner's report.

The apply job believes the early screen in one direction only. An answer of `"key_found"` or `"unknown"` makes the result stricter, and any other value is read as `"unknown"`. A hand-over that says nothing about the early screen gets no credit for it: the apply job checks it and scans its change all the same.

### What the early screen does not do

- **It cannot show that an upload holds no secret.** It lowers the chance that something that looks like a key is stored in an upload. A scanner finds what its rules describe. A secret in a form no rule describes, or one that is encoded or split up, passes.
- **It is not proof against the agent.** It runs on the agent's machine, after the agent has ended. Whether the agent can change files outside the repo folder on that machine has not been tested. If it can, it could change the screen. That is why the apply job trusts none of it.
- **It reads the whole patch.** A key-like string in a line the change removes, or in a line next to one it changes, also ends the run. The apply job's scan reads only the lines a change adds.
- **It is the only scan of the agent's summary.** The apply job's scan reads the change, not the result file.
- **It has run in rehearsals only.** Eight rehearsals went through it on 27 December 2026. No real run has.

### What is kept, and for how long

| What | Where | For how long |
| --- | --- | --- |
| The hand-over as uploaded | The artifact `factory-change-1`, and `factory-change-2` on a second try | One day. The workflow sets `retention-days: 1`, the shortest time GitHub allows. The apply job and the gate read it within minutes. |
| The result file, without the patch | Copied into the try's artifact, `factory-try-1` or `factory-try-2`, and into the record, `factory-record` | The workflow sets no time for these, so the repo's own setting applies. GitHub's default is 90 days. |
| The result file, inside the record | A comment on the issue | Until someone deletes it. |
| The agent's summary | The pull request's description, when one is opened | Until someone edits it. |
| The scanner's reports, and the lines a change adds | The machine of the job that made them | Never uploaded. The machine is thrown away when the job ends. |

The patch is in one upload only. The gate job downloads the hand-over, deletes the patch at once, and keeps the result file.

The early screen's lines in the job log say which outcome it was, whether a key was in the patch or the result file, and the name of the scanner rule. They do not repeat the text that was found.

## Accepted is not finished

The pipeline keeps three facts about the agent step apart. One never stands in for another.

| Fact | Where it comes from |
| --- | --- |
| `job` | GitHub: how the agent's job ended. `success`, `failure`, `cancelled` or `skipped`. |
| `hand_over_accepted` | The apply job's check of the result file. |
| `finished` | The result file's own `finished`. It is read only from a file that passed the check. |

The apply job and the gate job are each told how the agent's job ended. The gate uses what it was told itself, and only when the apply job's note says the same. If the two differ, the fact is left out.

The apply job writes them to `completion.json`, with one more value, `complete`. Work is complete only when the job ended with `success`, the hand-over was accepted and it says `finished: true`. The result file's own word is not enough. A fact that is not known is left out, and is never read as good news.

| What happened | What the apply job does | What the gate answers |
| --- | --- | --- |
| Complete, with a change | Applies it, scans it, and writes the branch and the pull request. | Whatever the later rules say. |
| Complete, with no change | Nothing to write. | "needs a person", with the reason `no_change` |
| Accepted, but the job did not end normally, or the file says `finished: false` | Applies it on its own machine and scans it. Writes nothing. | "needs a person", with the reason `agent_run_interrupted` |
| Not accepted, or no hand-over at all | Applies nothing. Writes nothing. | "needs a person", with the reason `hand_over_not_accepted`. When the agent's job did not end normally, the reason is `agent_run_interrupted`. |

Two older rules still come first. A key found by either scan gets "refused", with the reason `key_in_change`. A missing scan result gets "needs a person", with the reason `scan_result_missing`. Neither new reason is sent back to the agent, on the first try or the second.

On a second try the pull request is already there. Work that is not complete adds nothing to it. The gate's comment and the record name the pull request and the last commit that was published to it.

The record keeps all of this. `apply.completion` holds the three facts for each try. `terminal` says where the run ended: the try, the stage, the reason and what a person does next, all as fixed words. `last_decision` is the last answer any try's gate gave. `outcome` is the gate's answer on the run's last try, and it is `null` when that try left none. So a first try's "try again" is never shown as the outcome of a run whose second try stopped.

## What the pipeline does with it

- **It trusts none of it.** The change is applied to a clean copy of the base commit, scanned for keys, built, tested, reviewed and put to the gate. That is the same whatever the place.
- **A change cannot switch the scan off.** The apply job starts the scanner in an empty folder with an empty environment, and the scanner ignores allow comments. A settings file, an ignore file or an allow comment that a change brings with it has no effect. Before this, the scanner started in the repo folder after the change was applied. Tried with the pinned scanner, each of the three hid a made-up key from it. A `.gitattributes` line in a change could also tell Git to leave a file's lines out, so the lines for the scan are now collected with `--text`.
- **It checks the result file first.** The apply job checks the required fields before it reads the change. It compares `base_commit` with the commit it checked out for itself. It accepts only a place that is built.
- **A hand-over that fails the check is not applied.** The check's result is kept in the record, under `apply.hand_over`. The gate answers "needs a person", with the reason `hand_over_not_accepted`.
- **Work that is not complete is never written.** An accepted hand-over from a run that did not finish is applied on the apply job's machine and scanned, so a key in it is still found. No branch and no pull request are written from it.
- **A short result file is never taken for an empty change.** The apply job reads what the early screen answered. The scan fact the gate reads then says a key was found, or is missing.
- **The gate reads one thing from the result file, and only to stop a run.** That is `finished`, taken from a file that passed the check. It cannot pass a run by itself: the agent's job must also have ended normally, as GitHub reports it. Every other fact is one the pipeline found for itself: the files touched, the scan, the checks, the verdict and its commit.
- **The record keeps the result file as reported.** The record names the place, so a reader can tell what stood behind each promise. See the table in the README.

## What it does not cover

- **The agent's surroundings.** A fresh machine, a read-only token, file tools only, the caps: those belong to the place. The hand-over only names the place.
- **Proof.** Nothing in the result file is signed. On the one place that is built, the pipeline's own job writes it. A later place would report it, and the record would say "reported, not checked".

## Not done

- Of the rules in [Accepted is not finished](#accepted-is-not-finished), one case has run on GitHub, in a rehearsal on 28 December 2026: an agent job that stopped before it handed anything over. The gate answered "needs a person", with the reason `agent_run_interrupted`, and nothing was written. The other cases have run only in tests on one machine, where the workflow's own step lines are run with stand-ins for the scanner and for GitHub.
- A rehearsal whose agent job stops before the hand-over leaves no result file, so its record does not say that it was a rehearsal.
- A complete hand-over whose change does not apply still gets the reason `no_change`. Nothing is written and there is no second try, but the reason is not exact.
- What `finished` means is the place's own word. On the one place that is built it is `true` when the agent's command line ended with exit code 0 and reported no error. Whether it reports an error when it stops at its step cap or its spending cap has not been checked.
- When a second try's gate job gives no answer, the pull request keeps the "try again" label from the first try. The record and the closing comment on the issue say that it is not the final answer.
- The hand-over check's problems are kept as sentences. They have no codes of their own.
- The apply job does not scan the result file. Only the early screen reads the agent's summary.
- A change that holds a binary file is not handed over. It goes to a person, and nobody sees the change.
- Both scans use the scanner's built-in rules only. A repo's own scanner settings are ignored, so a false alarm ends the run and cannot be excused from inside the repo.
- Neither the early screen nor the apply job's scan in its new form has run on GitHub yet.
- No second place is built. No way to hand in from outside GitHub Actions is built.
- The gate treats every place the same. Whether a place that cannot be checked should count as higher risk is not decided.

## Changing it

A change to the required fields is a new version. The check accepts one version at a time. The code is in [`pipeline/lib/handover.mjs`](../pipeline/lib/handover.mjs). The early screen is in [`pipeline/lib/early-screen.mjs`](../pipeline/lib/early-screen.mjs).
