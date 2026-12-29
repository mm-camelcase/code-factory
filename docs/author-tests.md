# A test the author asks for, before anything is published

It has been through rehearsals only: fourteen on 29 December 2026, in one private repo, ten of them with requests switched on. A rehearsal calls no model. No real run has gone through it.

A try publishes first and checks afterwards. The apply job writes a branch and a pull request, and then the checks job runs the repo's check command on that commit. So an author's slip is first seen in a pull request.

A repo can switch on one more step. The author can then ask for the check command to be run on its finished change before anything is written. If the command fails, nothing is published, and the author gets the end of the output and the next try, if one is left. If it passes, the change is published, and then checked, reviewed and judged as before.

This is feedback between tries. The author still has file tools only. It cannot run a command, and nothing answers it while it works. A shell for the author, and a test service it can call during its run, are not built.

- [Switching it on](#switching-it-on)
- [How the author asks](#how-the-author-asks)
- [What happens on a try](#what-happens-on-a-try)
- [What the test job is given](#what-the-test-job-is-given)
- [What a pass means](#what-a-pass-means)
- [After a failure](#after-a-failure)
- [What the gate does with it](#what-the-gate-does-with-it)
- [In the comments and the record](#in-the-comments-and-the-record)
- [Runner time](#runner-time)
- [Rolling back](#rolling-back)
- [Rehearsing it](#rehearsing-it)
- [Limits](#limits)
- [Where this comes from](#where-this-comes-from)

## Switching it on

It is off unless a repo's settings file says otherwise.

```json
{
  "tiers": { "low": ["src/**", "test/**"] },
  "checks": { "run": "npm test" },
  "author_tests": { "enabled": true }
}
```

- `author_tests` holds one key, `enabled`, which is `true` or `false`. A file that sets it in any other form is refused by the task job, before the agent starts.
- The factory reads the settings from the default branch, once, in the task job. Every later job is given that reading. No job reads this setting from the change. A change that edits the settings file switches nothing on and changes no command. The settings file is also a protected path, so such a change goes to a person.
- `"enabled": false` and no `author_tests` at all are the same thing. With it off no request is read, no note is written, the two new jobs do not run, and the facts, the answers, the comments and the record's blocks are what they were. Two numbers differ for every repo: the record is version 13 and the policy is 0.10.0.
- There is no workflow input for it and no secret. The workflow file that calls the factory stays as it is.

## How the author asks

With the setting on, the author's prompt says how. The author ends its summary with one line, by itself:

```
Factory-Test-Request: check
```

`check` is the only name. It stands for `checks.run` in the settings file on the default branch. The author cannot give a command, an argument or an option.

| What the line holds | What the factory makes of it |
| --- | --- |
| `check` | Asked. |
| Another plain name, such as `lint` | Refused: `unknown_name`. |
| Anything else: a space, an option, a path, a symbol, a capital letter, or nothing | Refused: `not_a_name`. |
| Two request lines or more | Refused: `not_one_name`. |
| No such line | Nothing was asked. |

A refused request is never run. The change takes the usual path, as if nothing had been asked, and the record says that a request was refused, with one of the three fixed words. What the line held is not copied into any note, fact, comment or record. It stays where the author wrote it: in the result file of the hand-over, which is screened and stored as before.

The agent job's own program reads the line, and only when the setting is on. It puts the value in the result file as `test_request`. See [`hand-over.md`](hand-over.md). The apply job decides what the value means.

## What happens on a try

1. **The agent job** runs as before and hands over a patch and a result file. The result file may hold `test_request`.
2. **The apply job** does what it did before: it checks the hand-over, applies the patch to its own copy, holds the change to the size limits and scans the added lines for keys. Then it decides whether a test is due. A test is due when the setting is on, the request is `check`, and every one of those checks passed, so that this job would otherwise have written the branch. The job then writes nothing. It leaves a note with the commit the run started from, that commit's tree, the commit this try started from, and the tree of the candidate it measured. It also passes on the sha256 digests of the task file and of the agent's result file, as it read them.
3. **The test job** runs only when a test is due. On a new machine it checks out the commit this try started from, applies the same patch and makes one local commit that is never pushed. If the tree is not the one the apply job measured, the command is not run. If it is, the job runs the check command on it, with a time limit.
4. **The publish job** runs only when two things hold: GitHub says the test job ended normally, and that job's own step said the command ended with exit code 0. On a new machine it fetches the task and the hand-over again. Its first step of its own holds the task file and the result file to the two digests from the apply job. A difference, or a digest that is not there in full, stops the job before anything reads those files. Then it builds the candidate once more. It writes the branch and the pull request only when its tree is the tree the apply job measured and the tree the test ran on. The step that writes is the apply job's own step, word for word.
5. **The checks job, the review job and the gate** then run as before, on the published commit. The checks job runs the check command again, on that commit.

When the test failed, was not run or left no result, the publish job does not run. Neither does it when the test job failed, was cancelled or was cut off, whatever that job's step output says. No branch is written and no pull request is opened. On a second try, the pull request from the first try is left as it is: nothing is pushed to it and nothing is said on it by the apply or publish job.

The publish job reads three files it fetched: the patch, the task and the result file. It fetches them after code from the change has run on the test machine, so each is held to what the apply job had. The patch is held by the tree it builds. The task, whose title goes into the pull request, and the result file, whose words go into the commit message and the pull request, are held by their digests. The job reads no other fetched file, and a test holds it to that.

The risk tier is not known before the test. The gate works it out, after the jobs. So a change to a path that is not low risk is tested like any other when it asks. What follows is not the same: see [What the gate does with it](#what-the-gate-does-with-it).

## What the test job is given

The command runs code the agent wrote. The test job is given what the checks job is given, and no more.

| | The test job |
| --- | --- |
| Token | `contents: read` and nothing else. The step that runs the command is not given the token. |
| Checkout credentials | Not kept: `persist-credentials: false`. |
| Model keys and repo secrets | None. The job names no secret. |
| Cache | None. No step restores or saves one. |
| The factory's own files | None. The job does not fetch them. |
| The command | `checks.run` from the default branch, as the task job read it. The job does not read the settings file in its checkout. |
| The runner's own files | The five variables that name the files a step uses to pass values to the runner are taken out of the command's environment, as in the checks job. |
| Time | The command is ended after 900 seconds, and killed 30 seconds later if it is still there. The job has a limit of 20 minutes. |
| Output | Not printed in the log. Not put in the result file. After a failure the last 5,900 bytes are screened for keys by the pinned scanner on that machine, and kept only when the scanner ran and found nothing. |
| Machine | A GitHub-hosted runner, new for this job. See [`author-isolation.md`](author-isolation.md) for what GitHub's pages say about these machines. |
| Network | Open. Nothing in this job limits what the command can connect to. |

The last row matters. A fixed command name is not a network limit. The command runs the repo's tests with the change applied, so code from the change runs on a machine that can reach the internet. This job keeps that code away from the model keys and from the token that can write. It does not keep it away from the network, and it does not keep it away from the contents of the repo, which are in the checkout.

The output has no size limit of its own on the test machine. The time limit bounds how long the command writes. What leaves the machine is bounded: at most 5,900 bytes, after the screen.

The job stores one file, `result.json`. The folder that file is in is not stored: code from the change ran on that machine and can write there.

## What a pass means

A pass decides one thing: the publish job publishes this candidate.

It is not evidence. The command ran code from the change, on the machine that wrote the result, so that code could have written the result itself. No rule reads a pass as a passing check. The checks job still runs the check command on the published commit, on its own machine, and the gate still needs that result, the reviewer's verdict for the head commit, and everything else it needed before.

A change that weakens a test to make the command pass gets its candidate published, and no more than that. The gate then judges the published change by the rules that were there before.

## After a failure

An ordinary failure is a command that ran to its end with an exit code other than 0, on the tree the apply job measured.

- On the first try the gate answers "try again", with the reason `author_test_failed`.
- The notes for the second try hold the name `requested_check`, the exit code, the tree that was tested, and the end of the output when the screen kept it. When the screen left it out, the notes say why, and the prompt says the details are left out.
- The second try starts from the commit the run started from, because nothing was published. The agent job puts the first try's change back from the first try's own hand-over, and goes on only when the tree it gets is the tree that was tested. So the author works on its first try as it was tested, and the patch it hands over is the whole change. The apply job measures that whole change against the commit the run started from, as it does for every second try.
- The second try can ask again, or not. If it publishes, that is the first publication of the run: one branch and one pull request.
- After the failed first try there is no pull request, so the gate's label, "factory: try again", is on the issue. When the second try opens the pull request, the gate labels the pull request and takes that label off the issue. It does that only then: on a second try that was given no pull request and has one now. The pipeline's own output `pull_request` names the pull request whichever try opened it.
- A run has two tries in all. A failed test uses one, like a failed check or a review that asks for changes. A second failure ends the run with "needs a person" and the reason `two_tries_used`. There is no third try.

These are not ordinary failures, and none is sent back to the author:

| What happened | Execution | Reason | The gate's answer |
| --- | --- | --- | --- |
| The test job did not run, failed or was cancelled, whatever its step output says | `interrupted` | `no_result` | needs a person |
| The job ended and left no result that can be used | `interrupted` | `no_result` | needs a person |
| The command was ended at the time limit (exit code 124 or 137) | `interrupted` | `time_limit` | needs a person |
| The job's output and its file differ on how the command ended | `interrupted` | `conflicting` | needs a person |
| The test machine built another tree than the apply job measured | `skipped` | `candidate_differs` | needs a person |
| The command passed and nothing was published | `ran`, `passed` | | needs a person |

Exit codes 124 and 137 are read as the time limit whatever caused them. A command that ends with one of them for a reason of its own goes to a person, and is not sent back.

## What the gate does with it

The gate is given a block of facts, `author_test`, only when the setting is on. Policy 0.10.0 adds three rules that read it. They sit after the size budget rule and before the rules for a repo's own architecture check.

| Rule | Answer | Reason |
| --- | --- | --- |
| The block is there, and it is neither settled nor a failure | needs a person | `author_test_not_verified` |
| The test failed, and a try is left | try again | `author_test_failed` |
| The test failed, and no try is left | needs a person | `two_tries_used` |

Settled means one of two things. Nothing was asked, or the request was refused, and nothing ran. Or `check` was asked, ran, passed and this try's change was published. A settled block changes no answer: the rules below go on as before.

The rules compare the whole block with the blocks the pipeline writes. There are five settled blocks and one for a failure, and the policy file lists them. A block with a fact missing, with one more fact, or with a value in another form is neither settled nor a failure, so it goes to a person. A block that says nothing was asked and also holds a result is one of those.

Every rule above the three keeps its place. A key in the change, a missing scan result, an agent run that did not finish, a hand-over that is not complete, the size limits, no change, a higher risk tier, a number of tries that is not valid and a held size budget each give their own answer first. So a change on a path that is not low risk goes to a person when its requested test fails. It is not sent back.

Facts with no such block get the answers they got under 0.9.0.

## In the comments and the record

With the setting on, the gate's comment has one more row, `Test the author asked for`, above the row for the check command. It says what was asked, whether the command ran, how it ended, how long it took and on which tree, in fixed words. It never holds output. The closing comment on the issue has one line for the try that gave the answer.

From record version 13, a try of a repo with the setting on has a block `author_test`. It is apart from `checks` and `check_evidence`, which are about the published commit.

| Field | Meaning |
| --- | --- |
| `try` | The try, 1 or 2. |
| `request` | `none`, `check`, `refused` or `not_known`. |
| `refused_because` | Only for a refused request: one of the three fixed words. |
| `execution` | `none`, `skipped`, `interrupted` or `ran`. |
| `result` | `passed` or `failed` for a command that ran. If not, `null`. |
| `reason` | A fixed word for anything that is not a plain pass or failure. |
| `published` | Whether this try wrote a commit. |
| `exit_code`, `seconds`, `time_limit_seconds` | How the command ended, how long it took, and the limit it ran under. |
| `base_commit`, `base_tree` | The commit the run started from, and its tree. |
| `start_commit` | The commit this try started from. |
| `candidate_tree`, `tested_tree` | The tree the apply job measured, and the tree the test job built. |
| `output` | What became of the end of the output: passed on, left out or none. Never the output. |
| `left_out` | The names of fields that held something and were not kept. |

The record's stages gain `author_test`: a run that ended on one of the two new reasons, or on a second failed test, names that stage.

The metrics reader lists these blocks for each scope, with the try number and the seconds. See [`metrics.md`](metrics.md#tests-the-author-asked-for). A record with no such block adds nothing to the list.

## Runner time

A try with a request that runs uses more runner time than a try without one.

- The test job is one more job. It installs the same tools as the checks job and runs the check command once.
- When the command passes, the publish job is one more short job, and the checks job then runs the check command again on the published commit. So a change that passes runs the check command twice.
- When the command fails, the publish, checks and review jobs do not run on that try, and the reviewer model is not called.

A try with no request, or with a refused one, uses the jobs it used before.

## Rolling back

Take `author_tests` out of the settings file on the default branch, or set `"enabled": false`. The next run reads no request and runs neither new job. Nothing else has to change, and a run that is under way keeps the settings it started with.

The setting needs a pinned factory commit with policy 0.10.0 or later. An older commit refuses a settings file that holds `author_tests`, in any form. So to go back to an older pin, take the block out first.

## Rehearsing it

A rehearsal uses fixture files in place of the models. A fixture can carry a request: beside `try-1.patch` and `try-2.patch`, a file `request-1.txt` or `request-2.txt` in the same folder holds the request line for that try. It is read only when the setting is on.

Fourteen rehearsals ran on 29 December 2026, in one private repo: ten with requests switched on and four with the setting absent. They went through the cases below, and others. Each case below gave what is written here, with three differences. The refused request was a command, and another name was not tried. The notes for the second try were read, and not its prompt, which is not stored. With the setting off, only the passing change was run.

| Fixture | Expected |
| --- | --- |
| A failing test with a request, then a fix with a request | Try 1: no branch, no pull request, "try again" with `author_test_failed`. Try 2: one branch and one pull request, checks pass on that commit, then the usual answer. |
| A failing test with a request on both tries | "needs a person" with `two_tries_used`. No branch and no pull request at any point. Two tries. |
| A passing change with a request | Published by the publish job. The usual answer. The check command ran twice. |
| A request for another name, or a command | The test job and the publish job are skipped. The apply job publishes. The record says `refused`. |
| A failing test with a request, in a change that also edits a path that is not low risk | "needs a person" with `higher_risk_tier`. Nothing published, and no second try. |
| A failing test that prints a made-up marker the scanner finds. The test has to put the marker together when it runs: one written out in the patch is a key in the change, and that run is refused before any test. | Try 2's prompt says the details are left out. The marker is in no log and no stored file. |
| The same fixtures with the setting off | The answers and comments the fixtures gave before. Neither new job runs. |

What a rehearsal cannot reach:

- A test machine that never starts, a job that is cancelled, and a time limit that is hit. These need a fault on GitHub's side, or a fixture that runs for a quarter of an hour.
- A candidate that differs between the apply job and the test job, or between the test job and the publish job. All three build it from one stored hand-over, so in a rehearsal they agree.
- Anything about a model: whether an author asks, asks in the right form, or uses the output well.

This repo's own tests cover those cases on one machine, with the workflow's own step lines, a local stand-in for GitHub and a made-up author. See `pipeline/test/author-tests.test.mjs`.

## Limits

- It has been through rehearsals only: fourteen on 29 December 2026, in one private repo. A rehearsal calls no model. No real run has gone through it. Every statement here about what GitHub does is from GitHub's public pages or from the workflow file. The rehearsals agreed with the ones they reached: a job that needs a skipped job still ran when its condition uses `!cancelled()`, and the jobs went on as they would if a skipped job's outputs were empty. The others were not checked on a run.
- The test job's network is open. See [What the test job is given](#what-the-test-job-is-given).
- A pass is not evidence, and a failure is taken on the same job's word. Code from the change could write either result. A made-up failure uses up one of the run's two tries. A made-up pass gets the candidate published, which is what would have happened with no request.
- What code from the change can reach of the runner's own state on the test machine was not tested. The checks job has the same limit.
- The screen of the output is a screen against a key that got there by accident. It is not proof against code that sets out to get past it.
- The risk tier is decided at the gate, after the test. A change on a path that is not low risk is still run on the test machine when it asks.
- The author is not told that a request was refused. The record says so.
- When the publish job fails after a pass, nothing is retried. The gate answers "needs a person" with `author_test_not_verified`. That covers a task file or a result file that is not the one the apply job read, and a candidate that is not the tree that was tested.
- The two digests hold the publish job's files to the ones the apply job read. They say nothing about what the apply job itself was given. On a first try that job fetches the task and the hand-over before any code from the change has run. On a second try it fetches them after the first try's test job and checks job ran such code, as a second try's apply job did before this change.
- The write step is in the workflow twice, in the apply job and in the publish job. A test holds the two copies to the same lines.
- A second try after a failed test starts from the commit the run started from. If the default branch moved in between, the second try does not see that, as before.

## Where this comes from

The public sources, and the choices that have none, are in [`provenance.md`](provenance.md#a-test-the-author-asks-for-runs-on-its-own-machine-before-anything-is-published).
