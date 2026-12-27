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

## What the pipeline does with it

- **It trusts none of it.** The change is applied to a clean copy of the base commit, scanned for keys, built, tested, reviewed and put to the gate. That is the same whatever the place.
- **A change cannot switch the scan off.** The apply job starts the scanner in an empty folder with an empty environment, and the scanner ignores allow comments. A settings file, an ignore file or an allow comment that a change brings with it has no effect. Before this, the scanner started in the repo folder after the change was applied. Tried with the pinned scanner, each of the three hid a made-up key from it. A `.gitattributes` line in a change could also tell Git to leave a file's lines out, so the lines for the scan are now collected with `--text`.
- **It checks the result file first.** The apply job checks the required fields before it reads the change. It compares `base_commit` with the commit it checked out for itself. It accepts only a place that is built.
- **A hand-over that fails the check is not applied.** The check's result is kept in the record, under `apply.hand_over`.
- **A short result file is never taken for an empty change.** The apply job reads what the early screen answered. The scan fact the gate reads then says a key was found, or is missing.
- **The gate never reads the result file.** The gate reads facts the pipeline found for itself: the files touched, the scan, the checks, the verdict and its commit.
- **The record keeps the result file as reported.** The record names the place, so a reader can tell what stood behind each promise. See the table in the README.

## What it does not cover

- **The agent's surroundings.** A fresh machine, a read-only token, file tools only, the caps: those belong to the place. The hand-over only names the place.
- **Proof.** Nothing in the result file is signed. On the one place that is built, the pipeline's own job writes it. A later place would report it, and the record would say "reported, not checked".

## Not done

- A failed check has no gate reason of its own. Today the change is not applied, so the gate answers "needs a person" with the reason "no change". A reason of its own belongs with the second place.
- An agent job that ends before the early screen uploads nothing. The apply job then finds no hand-over, and the gate answers "needs a person" with the reason "no change", as it did before.
- The apply job does not scan the result file. Only the early screen reads the agent's summary.
- A change that holds a binary file is not handed over. It goes to a person, and nobody sees the change.
- Both scans use the scanner's built-in rules only. A repo's own scanner settings are ignored, so a false alarm ends the run and cannot be excused from inside the repo.
- Neither the early screen nor the apply job's scan in its new form has run on GitHub yet.
- No second place is built. No way to hand in from outside GitHub Actions is built.
- The gate treats every place the same. Whether a place that cannot be checked should count as higher risk is not decided.

## Changing it

A change to the required fields is a new version. The check accepts one version at a time. The code is in [`pipeline/lib/handover.mjs`](../pipeline/lib/handover.mjs). The early screen is in [`pipeline/lib/early-screen.mjs`](../pipeline/lib/early-screen.mjs).
