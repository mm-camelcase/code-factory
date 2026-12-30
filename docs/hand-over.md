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

There is one other shape. The folder then holds one file only: a short `agent.json`, and no patch. That happens when the early screen finds a key or cannot give a result, and when the patch is over the transfer ceiling. See [The early screen](#the-early-screen) and [The size limits](#the-size-limits).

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
| `test_request` | Only for a repo whose settings switch on a test before publication. What the agent's request line held: one value of at most 64 characters, or a list of at most four when there were several lines. The agent job copies it and does not judge it. See [`author-tests.md`](author-tests.md). |
| `early_screen` | Only in the short result file. What the early screen answered. See [The early screen](#the-early-screen). |
| `transfer` | Only in the short result file for a patch over the transfer ceiling. See [The size limits](#the-size-limits). |

## The early screen

An upload is stored on GitHub, where other people can read it: anyone who is signed in and can read the repo can download it. On a public repo that is anyone with an account. So the agent job looks for keys before it uploads anything, and the apply job looks again afterwards.

The agent job uses the same scanner as the apply job, at the same version and checksum, fetched after the agent has ended. The scanner reads three things:

- `change.patch`, exactly as it would be uploaded.
- `agent.json`, exactly as it would be uploaded. The agent's own summary is in it.
- The text inside `agent.json`, with its line breaks put back. In the file a line break is written as `\n`, and the scanner misses a key that starts right after one.

The scanner runs in an empty folder, with an empty environment, and it does not honour "allow" comments. So it uses its built-in rules and nothing else. It reads no settings file and no ignore file from the repo, because the agent could have written one.

The agent job counts the patch's bytes before any of this. A patch over the transfer ceiling is not scanned and not uploaded. See [The size limits](#the-size-limits).

For a patch within the ceiling there are three outcomes.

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
- **It is the only scan of the stored result file.** The apply job's scan reads the change, not the result file. The apply job screens the agent's summary once more before a pull request shows it, and that screen decides only what the pull request shows. See [`free-text.md`](free-text.md).
- **It has run in rehearsals only.** Eight rehearsals went through it on 27 December 2026. No real run has.

### What is kept, and for how long

| What | Where | For how long |
| --- | --- | --- |
| The hand-over as uploaded | The artifact `factory-change-1`, and `factory-change-2` on a second try | One day. The workflow sets `retention-days: 1`, the shortest time GitHub allows. The apply job and the gate read it within minutes. |
| The result file, without the patch | Copied into the try's artifact, `factory-try-1` or `factory-try-2`. From record version 10 the record, `factory-record`, keeps only its fields with a fixed form: not the summary and not the note. | The workflow sets no time for these, so the repo's own setting applies. GitHub's default is 90 days. |
| Those fields of the result file, inside the record | A comment on the issue | Until someone deletes it. |
| The agent's summary | The pull request's description, when one is opened and the apply job's own screen found nothing in the summary | Until someone edits it. |
| The scanner's reports, and the lines a change adds | The machine of the job that made them | Never uploaded. The machine is thrown away when the job ends. |

The patch is in one upload only. The gate job downloads the hand-over, deletes the patch at once, and keeps the result file.

The early screen's lines in the job log say which outcome it was, whether a key was in the patch or the result file, and the name of the scanner rule. They do not repeat the text that was found.

## The size limits

A change has two hard limits. Both are held before a branch is written. A change over either is never cut short to fit: it is not written, and it goes to a person.

| Limit | What it counts | The number |
| --- | --- | --- |
| The transfer ceiling | The bytes of `change.patch`, as the file is stored | 500,000 bytes |
| The review limit | The characters of the whole change, as the reviewer is given it | 60,000 characters |

The two count different things. A patch is a file, and its size is in bytes. The reviewer is given text, and its program counts the length of that text. Text outside plain English takes more bytes than characters: "é" is two bytes and one character, and an emoji is four bytes and two. So neither number stands in for the other, and each limit reads its own count.

**The review limit** is measured on one diff: `git diff --no-color --no-ext-diff --full-index`, against the commit the run started from. The review job asks Git for the same diff with the same options, so the apply job measures the text the reviewer would be given. On a second try that is the whole change so far, not the second try's part. `--full-index` is there so that both jobs get the same text. Without it Git shortens the ids on each `index` line to a length that depends on how much history a copy holds, and the two jobs hold different amounts.

A diff can also name a file without showing what is in it. Git writes one line for such a file, "Binary files ... differ". It does that for a binary file, and for a text file that a `.gitattributes` line in the change tells it not to show. A change with such a file cannot be given whole to the reviewer, so it is not written either, however small it is.

**The transfer ceiling** is held twice.

- On the agent's machine, before the upload. A patch over the ceiling is not scanned and not uploaded. The folder to upload gets one short `agent.json`: the five required fields, each only if it has its fixed form, and `transfer`, which holds `"result": "refused"`, the patch's bytes and the ceiling. The agent job still ends normally, so the short file is uploaded and the gate can say why nothing was written.
- In the apply job, before the patch is applied. The agent's machine is not trusted to have kept to the ceiling, so the apply job counts the bytes of the file it downloaded, without reading it. A patch over the ceiling is removed from that machine before anything reads it. The apply job believes the agent's machine in one direction only: anything a result file says under `transfer` is read as a refusal.

Then the apply job applies the patch on its own machine, measures the whole change for the reviewer, and writes a branch only when both limits hold. A size it cannot work out is never read as a small one.

| What happened | What the apply job does | What the gate answers |
| --- | --- | --- |
| Within both limits | Applies it, scans it, and writes the branch and the pull request. | Whatever the later rules say. |
| The agent's job did not hand the patch over, or the apply job counts it over the ceiling | Applies nothing. Writes nothing. | "needs a person", with the reason `change_not_reviewable_whole` |
| Over the review limit, or a file the diff does not show | Applies it on its own machine and scans it. Writes nothing. | The same. A key found by the scan is still refused first. |
| The size could not be measured | Writes nothing. | The same. |

The reason is never sent back to the agent, on the first try or the second. Nothing was written for a second try to start from, and a person has to make the task smaller. On a second try the pull request from the first try stays as it is: the apply job pushes nothing and comments nothing. The gate job labels the pull request and comments on it, as it does on every try, and its comment says that the second try wrote nothing.

The apply job writes what it measured to `size.json`. The gate reads it as the `size` block of its facts, and the record keeps it for each try under `apply.size`.

| Field | Meaning |
| --- | --- |
| `within_limits` | `true` only when both limits hold. It is worked out again from the numbers wherever the note is read. |
| `stopped_by` | Only when it is not: `transfer_refused_by_agent_job`, `transfer_over_ceiling`, `not_measured`, `file_not_shown` or `review_over_limit`. |
| `base_commit` | The commit the run started from. Every cumulative number is measured against it. |
| `candidate` | What was measured: the id of the tree that was staged, and the commit it would be added to. |
| `transfer` | The patch's bytes, as the apply job counted them, and the ceiling. `agent_job` is there when the agent's job said it refused, with that job's own count. |
| `review` | The whole change since the run began: its characters, its bytes, the limit, and the number of files the diff does not show. |
| `cumulative` | Files that differ and lines added and removed since the run began, as Git counts them. |

It holds sizes, limits, ids and fixed words. It never holds a path or a line of the change. No setting moves either limit, and a repo's settings file needs nothing new. The numbers in `base_commit`, `candidate` and `cumulative` are what [the size budget](#the-size-budget) builds on. That budget moves neither hard limit.

### How the ceiling was chosen

The ceiling is a local choice. No outside source gives the number.

The reasoning is this. A change the reviewer can be given is at most 60,000 characters. A character counted that way is at most 3 bytes, so its text is at most 180,000 bytes. A second try can take out what the first try wrote and write as much again, so its patch can be twice that: 360,000 bytes. The ceiling is set above that. By this reckoning a patch of text that is over the ceiling could not have been reviewed whole anyway.

What could be measured in this repo, on 28 December 2026:

- The ordinary made-up change in this repo's tests, one added line, is 225 bytes as a patch.
- The sixteen pull requests merged into this repo were measured as patches. They are not factory runs: a person wrote them with coding assistants, and most are far larger than one factory task. They run from 3,590 to 175,772 bytes. Half are under 22,000. The largest is about a third of the ceiling. Seven of the sixteen are over 60,000 characters as the reviewer's diff, so the review limit would have stopped them, not the ceiling.
- For all sixteen the patch and the reviewer's diff are the same number of bytes, because none holds a binary file. The characters are at most 36 fewer than the bytes.
- The two public runs changed 39 lines in one file, and 220 lines in eight files. Their patches are not kept in this repo, so their bytes are not known here. Each got a verdict from the reviewer, so each was within 60,000 characters.

### What the size limits do not do

- **They have run in rehearsals only.** Eight runs on 28 December 2026, in one private repo. A change over the review limit, a patch over the ceiling and a second try that grew past the limit were each not written. No real run has gone through them. A file the diff does not show, a size that cannot be measured and a patch the apply job removes itself have run only in this repo's own tests.
- **They do not bound the result file.** The ceiling counts `change.patch` only.
- **A patch over the ceiling is not scanned for keys.** It is not uploaded, not applied and not written, so there is nothing to scan it for. The scan result the gate reads for such a try says only that nothing applied on the apply job's machine held a key.
- **They do not judge a change.** A change within both limits can still be too much for one review. [The size budget](#the-size-budget) is a separate thing: advice by default, and held only when a repo asks.
- **In a rehearsal the reviewer's program is not given the diff.** The fixture gives the verdict. The apply job's measure is the same in a rehearsal as in a run.

## The size budget

The two limits above are hard, and no setting moves them. The size budget is a softer thing beside them. It tells the reviewer early how much handwritten code there is to understand. A repo may ask for it to be held. It stops nothing from being written.

**What is counted.** Lines added plus lines removed, from the commit the run started from to the whole change, and the files that differ. On a second try that is both tries together, so a change cannot be made to look smaller by making it in two parts. A renamed file counts in full: its lines are removed under the old name and added under the new one. The total is the size note's own `cumulative`. The apply job does not measure a second time. It lists the same change path by path, and the split has to add up to that total, for the same tree.

**The categories.** Handwritten production code, tests, documentation, generated code and lockfiles. Which path is which comes from `size_budget.paths` in the target repo's settings. The task job reads them from the default branch, and nothing reads them from the change. A path on no list counts as production. So does a path on the lists of two categories. With no lists every line is production. A category is only for this count: every file is still scanned for keys, held to the two hard limits and placed in a risk tier by its path.

**The bands.** Only the production lines place a change in a band.

| Production lines changed | Band |
| --- | --- |
| 0 to 100 | `small` |
| 101 to 200 | `standard` |
| 201 to 400 | `explain` |
| 401 to 800 | `split` |
| 801 or more | `oversize` |

The four numbers are starting values chosen for this project. No outside source gives them. A repo may set its own in `size_budget.thresholds`: four whole numbers that strictly increase. The task job refuses a settings file with anything else, before the agent starts.

**What cannot be counted.** Git gives no line count for a binary file, or for a file the change tells it not to show. A submodule is one line whatever it brings. A change with any of these has no count and no band. The same holds when the split does not add up to the total, when it is of another tree, and when the settings cannot be read. A count that is not known is never read as a small one.

The apply job writes the count to `size-budget.json`, in the folder it uploads.

| Field | Meaning |
| --- | --- |
| `counted` | `true` only when every file has a line count and the split adds up to the total. It is worked out again wherever the note is read. |
| `why` | Only when it is not: `settings_not_usable`, `size_not_measured`, `not_listed`, `file_without_line_count` or `listing_differs`. |
| `base_commit` | The commit the run started from. |
| `candidate` | The id of the tree that was counted. |
| `files`, `lines` | The whole change: files that differ, and lines added and removed. |
| `by_category` | The same, split: for each of the five categories its files, and its lines added and removed. |
| `paths_set` | The categories this repo's settings list paths for. |

It holds counts, ids and fixed words. It never holds a path or a line of the change.

**What the gate reads.** The gate job reads the note, and reads the settings for itself. It writes the `size_budget` block of its facts: the note, the mode and the thresholds in force, the production lines and the band. The band is worked out there, from the counts and the settings, so a note cannot claim one. The record keeps the note for each try under `apply.size_budget`, and the block with the gate's facts. So an answer can be traced to the mode and thresholds in force and to the tree that was counted. The path lists themselves are not copied into the record: they are the ones in the settings file at `base_commit`.

| Mode | Band | What the gate answers |
| --- | --- | --- |
| `guidance`, which is the default | Any band, or none | Whatever the other rules say. The comment shows the numbers. |
| `enforce` | `small` or `standard` | Whatever the other rules say. |
| `enforce` | `explain`, `split` or `oversize` | "needs a person", with the reason `over_size_budget` |
| `enforce` | None | "needs a person", with the reason `size_budget_not_known` |

Every older rule that sends a change to a person answers first: a key, a missing scan result, the agent step, the two hard limits, no change, the risk tier and the try count. So a protected path keeps its own referral, whatever the size. Neither new reason is sent back to the agent. The risk tier does not read the size.

### What the size budget does not do

- **It has run in rehearsals only.** The rehearsal for it was seven runs on 28 December 2026, in one private repo, five of them with the budget held. A rehearsal calls no model. No real run has gone through it. No rehearsal reached the reason `size_budget_not_known`, for lines that could not be counted whole. That reason has run only in this repo's own tests.
- **It does not judge whether a change has one purpose.** It counts lines. The agent is asked for one purpose, and nothing checks that it kept to it.
- **It does not check an explanation.** The `explain` band asks why a change belongs together. A held budget sends every change in that band to a person, explained or not. The gate reads one thing from the result file, and only to stop a run, so the agent's summary cannot pass one.
- **It does not stop a change from being written.** In every band the change is on a branch, with a pull request, when the gate answers.
- **It has no exception for one commit.** Nothing in the pipeline can carry the owner's word for a commit today. The owner decides on the pull request, as for every "needs a person".
- **It trusts the repo's own path lists.** A handwritten file on the list of generated code is not counted as production. The hard limits, the scans and the risk tiers do not read the lists.
- **No rehearsal can show what the new words to the agent do.** A rehearsal calls no model.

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
| Complete, with a change within the [size limits](#the-size-limits) | Applies it, scans it, and writes the branch and the pull request. | Whatever the later rules say. |
| Complete, with a change that is not within them | Scans what it applied. Writes nothing. | "needs a person", with the reason `change_not_reviewable_whole` |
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
- **A short result file is never taken for an empty change.** The apply job reads what the early screen answered. The scan fact the gate reads then says a key was found, or is missing. A short result file for a patch over the transfer ceiling gets a reason of its own, not `no_change`.
- **A change is measured before it is written.** The apply job counts the patch's bytes before it applies it, and measures the whole change since the run began as the reviewer would be given it. It writes a branch only when both are within their limits. See [The size limits](#the-size-limits).
- **Its lines are counted by category of file.** After it measures, the apply job splits the lines changed since the run began, for the size budget. That count stops nothing from being written. See [The size budget](#the-size-budget).
- **The gate reads one thing from the result file, and only to stop a run.** That is `finished`, taken from a file that passed the check. It cannot pass a run by itself: the agent's job must also have ended normally, as GitHub reports it. Every other fact is one the pipeline found for itself: the files touched, the scan, the checks, the verdict and its commit.
- **The record keeps the result file's facts as reported.** From record version 10 it keeps the fields that are numbers, yes or no, fixed words or ids. It does not keep the summary or the note. See [`free-text.md`](free-text.md#what-the-record-keeps). The record names the place, so a reader can tell what stood behind each promise. See the table in the README.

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
- The apply job does not scan the whole result file. It screens the agent's summary before a pull request shows it. If that screen finds a possible key the early screen let through, the summary is not shown. The stored result file still holds it, and the gate's answer does not change.
- A change that holds a binary file is not handed over. It goes to a person, and nobody sees the change.
- The size limits have run in rehearsals only. No real run has gone through them.
- The size budget has run in rehearsals only. The rehearsal for it was seven runs on 28 December 2026, in one private repo, five of them with the budget held. A rehearsal calls no model. No real run has gone through it. No rehearsal reached the reason `size_budget_not_known`, for lines that could not be counted whole. That reason has run only in this repo's own tests.
- Both scans use the scanner's built-in rules only. A repo's own scanner settings are ignored, so a false alarm ends the run and cannot be excused from inside the repo.
- Neither the early screen nor the apply job's scan in its new form has run on GitHub yet.
- No second place is built. No way to hand in from outside GitHub Actions is built.
- The gate treats every place the same. Whether a place that cannot be checked should count as higher risk is not decided.

## Changing it

A change to the required fields is a new version. The check accepts one version at a time. The code is in [`pipeline/lib/handover.mjs`](../pipeline/lib/handover.mjs). The early screen is in [`pipeline/lib/early-screen.mjs`](../pipeline/lib/early-screen.mjs). The size limits are in [`pipeline/lib/size.mjs`](../pipeline/lib/size.mjs).
