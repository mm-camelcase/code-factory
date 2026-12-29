# A repo's own architecture check

A target repo can name one check of its own as its architecture check, and say whether the gate must require it. The factory runs the command the repo named and reads how it ended. It does not know any repo's layer rules, and it does not learn them: which dependencies are allowed, and how a break is found, stay with the repo.

This page keeps two things apart in every section:

- **Declared**: what the repo's settings file on the default branch asks for.
- **Observed**: what the factory's checks job reported about one run of the command.

Twelve rehearsals went through it on 29 December 2026, on GitHub's machines, ten of them with a check declared. A rehearsal calls no model. No real run has gone through it.

## What a repo declares

The block is optional. It goes under `checks` in `.code-factory.json`:

```json
{
  "tiers": {
    "low": ["src/**"],
    "protected": ["tools/architecture/**", "Makefile"]
  },
  "checks": {
    "run": "make check",
    "architecture": {
      "required": true,
      "mode": "dedicated",
      "run": "make architecture"
    }
  }
}
```

The names in this example are made up. It is not the settings file of any repo.

| Key | What it says |
| --- | --- |
| `required` | `true`: the gate requires the check. `false`: the check is advisory. It has to be one of the two. |
| `mode` | How the command is run. One mode is built: `"dedicated"`, a command of its own. |
| `run` | The command, 1 to 500 characters. It must not be the same command as `checks.run`. |

- **No block means nothing is declared.** A repo without the block gets the same facts and the same answers as before the block existed. Its comments and its record say that no check is declared: see [Where the check stands](#where-the-check-stands). `checks.run`, `checks.java` and `checks.node` work as they did.
- **A block has to say all three things.** A missing key, an unknown key, a `required` that is not `true` or `false`, a mode other than `"dedicated"`, or a command that is the same as `checks.run` is refused. The run stops when the settings are read, before the author starts, and that step's log lists every problem.
- **The settings are read from the default branch.** The task job reads them once, at the commit the run starts from, and hands the command to the checks job. Nothing reads the settings file of the commit under test. So a change that edits the block, removes it or swaps the command changes nothing about its own run.
- **A change to the settings file goes to a person.** The file is on the list of paths the factory protects in every repo. Whatever the check reports, such a change gets "needs a person".

## What happens on a try

The checks job is the job that already runs the check command. It has a read-only token, no keys and a limit of 20 minutes. Declaring a check adds one step to it and changes none of that.

1. The job checks out the commit under test and notes its id, before any command runs.
2. It installs Java or Node when `checks.java` or `checks.node` ask for one.
3. It runs the architecture command, and writes down how it ended in two places: as the step's own output, and in a result file beside the check command's result. The command's output goes to a file on the job's machine. None of it is printed in the job's log: the log shows the exit status and how many bytes the command printed.
4. It runs the check command, as before.
5. If the architecture command did not end with exit status 0, the job screens the end of its output with the pinned secret scanner, and writes what became of it into the result file: kept, left out and why, or none. The end of the output is stored only when the scanner found nothing in it.

Step 5 is the rule for free text in [`free-text.md`](free-text.md), which the check command's output follows too.

The gate job then compares the two accounts of step 3. The step's output is taken when the step ends, before the check command starts. The result file sits on the job's disk while the check command runs, and that command runs code from the change. So the file is never taken alone.

| What was observed | Recorded result | Fixed reason |
| --- | --- | --- |
| Neither account is there, and GitHub says the checks job was skipped | `not_run` | `checks_job_skipped` |
| Neither account is there | `no_result` | `nothing_reported` |
| The checks job did not end with success | `inconclusive` | `checks_job_did_not_succeed` |
| One account is there and the other is not | `conflicting` | `one_account_missing` |
| An exit status that cannot be read | `inconclusive` | `exit_status_not_readable` |
| The job noted no commit | `inconclusive` | `tested_commit_not_known` |
| The two accounts differ, in the exit status or in the commit | `conflicting` | `accounts_differ` |
| Both accounts say exit status 0, for the commit the job noted | `passed` | `exit_status_zero` |
| Both say an exit status from 1 to 125 | `failed` | `exit_status_not_zero` |
| Both say an exit status from 126 to 255 | `inconclusive` | `command_did_not_end_normally` |

The rows are read from the top, and the first one that fits gives the result. So a pass or a failure is recorded only when the checks job succeeded and its two accounts agree.

The shell uses an exit status above 125 for a command that was not found, could not be started or was stopped by a signal. A repo's own command may also end with one, to say that it could not reach an answer.

The result goes into the gate's facts as `architecture_check`, with the check's name, its mode, its source, the commit that was tested, the result and the reason. What the settings declare goes in separately, as `settings.checks.architecture`: the flag and the mode, never the command. The record keeps both, and one more entry under `check_evidence`, beside the entry for the check command. For a try whose checks job left a result file for the command, the record also keeps a block named `architecture`: what became of the command's output. The block does not repeat the exit status in that file. The file is one of the job's two accounts, and code from the change can rewrite it, so how the command ended is recorded once, as the result above. No text from the command's output goes into the facts, the record or the gate's comment.

## What the gate does with it

| Declared | Observed | Answer |
| --- | --- | --- |
| Nothing | Anything | As before. No rule reads it. |
| Advisory | Anything | As before. No rule reads it. The comment and the record show it. |
| Required | `passed`, for the commit that is the pull request's head now | The other rules decide, as before. "Would merge" still needs the check command to pass and the reviewer to approve this commit. |
| Required | `failed`, for that commit, first try | "try again", with the reason `architecture_check_failed`. The agent is given the check's name and its exit status, and the end of the command's output when the checks job's screen found nothing in it. |
| Required | `failed`, for that commit, second try | "needs a person", with the reason `two_tries_used` |
| Required | Anything else, or a result for another commit | "needs a person", with the reason `architecture_check_not_verified`. It is never sent back to the agent. |

Three more things hold for a required check:

- **The rules that came first still come first.** A key in the change is refused. A missing scan result, an agent run that did not finish, a change over a size limit, a run with no change and a higher risk tier each go to a person with their own reason, whatever the check reported.
- **A pass is never enough alone.** A passing architecture check does not turn a failing check command, a reviewer's objection or a missing review into "would merge".
- **Only `required: false`, exactly, is advisory.** If the gate ever meets a declaration in a form it cannot read, it holds the check as required.

The rules are in [`policy/gate.rego`](../policy/gate.rego), from policy 0.9.0. [`policy/CHANGELOG.md`](../policy/CHANGELOG.md) says where they sit in the order and why.

## Where the check stands

A passing check command and a repo with no architecture check can sit side by side. So can a declared check and a checks job that never ran it. From record version 12 every answer of the gate says which case it is, for a repo that declares a check and for a repo that declares none. It adds no rule and changes no answer.

The gate works out one state from the two things above: what the settings declare, and what the checks job reported. It uses the tests the rules use, so the state says "verified passed" or "failed" only where a rule would count the report.

| State | In the comments | When |
| --- | --- | --- |
| `unconfigured` | unconfigured | The settings were read and hold no `checks.architecture` block. |
| `missing` | configured, no result | A check is declared and there is no result for it: the checks job was skipped, or it reported nothing. |
| `inconclusive` | inconclusive | Something was reported and it gives no answer: the two accounts differ, the command did not end normally, the tested commit is not known, or there is no pull request head to hold the result against. |
| `stale` | stale | The command passed or failed for a commit that is not the pull request's head now. |
| `failed` | failed | The command failed for the commit that is the pull request's head. |
| `verified_passed` | verified passed | The command passed for the commit that is the pull request's head. |
| `unknown` | unknown | The evidence does not say. A record from before version 12 reads this way, and so does a gate that was given no settings. |

Three things follow from how the state is worked out:

- **A pass is never taken from anything else.** The result of the check command is not read for it, and neither is the repo's guide or the declaration.
- **A changed head makes an earlier result stale.** A pass on the first try says nothing about the second try's commit. Each try has its own state.
- **The state says what is known, not what is required.** An advisory check that failed reads `failed`, and the gate's answer is still the other rules'.

### In the comments

The gate's comment has one row for it, named "Architecture check", after the row for the factory check command. The closing comment on the issue has the same words in one line. Every part has a label of its own, so the row still reads as plain text. This one is from a made-up repo:

```text
verified passed, for the pull request head. Requirement: required. Check: architecture. Tested commit: `1a2b3c4`. Pull request head: `1a2b3c4`. Evidence: [this run of the factory](https://github.com/example/service/actions/runs/4711)
```

- **Requirement** is `required`, `advisory`, or `held as required` for a declaration that does not say true or false.
- **Tested commit** is shown only with a pass or a failure, as in the row below it.
- **Evidence** is a link to the page of the factory's own run, where the checks job and its log are. It is built from the server, the repo and the run number the runner itself gives, and from nothing in the change, the issue or a command's output. It is not the pull request's checks page: the repo's own CI is still named apart, in the sentence under the facts.

For a repo that declares nothing, the row reads "unconfigured: this repo's settings declare no architecture check. Requirement: none declared". One sentence under the facts says that the result of the check command says nothing about an architecture check, and links to [the section a repo can copy into its guide](architecture-section.md). That link is fixed.

The two rows that came with policy 0.9.0 are still there for a repo that declares a check: what the settings declare, and what the checks job reported.

### In the record

Each try that reached the gate keeps the same fields under `check_evidence.architecture_status`:

| Field | Holds |
| --- | --- |
| `requirement` | `required`, `advisory`, `held_as_required`, `none` or `unknown` |
| `check` | `architecture`, or `null` when none is declared |
| `state` | One of the seven states above |
| `reason` | One fixed code. Each state has its own reasons. |
| `tested_commit` | The commit the command tested, for a pass or a failure. Otherwise `null`. |
| `head_commit` | The pull request's head when the gate decided, or `null` |
| `evidence_link` | The page of the run, or `null` |

The block holds fixed words, two commit ids and one link. It holds no text from the command and no times.

When a record is read back, the status is never taken alone. A status that says a pass, a failure or a stale result is kept only when the check's own entry in the same evidence says so too, for the same commits. Otherwise it reads as `unknown`.

A record from before version 12 holds no such block. It reads as `unknown`, and nothing is worked out for it from its older fields. The metrics reader counts these states: see [Architecture checks](metrics.md#architecture-checks).

## What the factory checks, and what stays with the repo

The factory checks these itself:

- The command is the one in the settings on the default branch, and so is the flag that says whether it is required.
- The command ran in the checks job, on the commit that job noted before any command ran.
- The exit status is the one the job's own step reported, and the result file agrees with it.
- For a required check, the commit that was tested is the pull request's head when the gate decides.

These stay with the repo. The factory cannot check any of them:

- **What the command checks.** The factory reads an exit status. It does not know what a layer is, and it does not count checks. A command that checks nothing and ends with exit status 0 is recorded as `passed`.
- **An empty suite must not pass.** The command has to end with a status other than 0 when it ran no check at all: when a test filter matched nothing, or when the folder it reads is empty. A test runner may not do that by itself. Tried with Node 24 on 28 December 2026: `node --test` in a folder with no test file ended with exit status 0.
- **The command must not run code a change can add without a person seeing it.** The command runs on the commit under test, so it runs that commit's copy of every file it starts. A check that only reads source files as text runs none of the change. A check that builds or loads the code does run some of it, and then the paths that decide what is built and loaded belong on the protected list too.
- **The files the check depends on must be protected.** See the next section.
- **Nothing left running.** The command should start nothing that outlives it. A process still running in the job after the step has ended is outside what the factory's two accounts can vouch for.

## What to put on the protected list

A change to a path under `tiers.protected` always goes to a person. See [Install it in a repo](../README.md#install-it-in-a-repo) for how the list works. For a declared check, list:

- **The check's own files**: the test, script or rule file that holds the dependency rules.
- **Its settings**: any file that lists exceptions, ignore patterns or a baseline of known breaks.
- **What selects the tests**: the runner's settings, and any file that decides which suites are found or skipped.
- **The build files the command goes through**: the `Makefile`, build script or package file that turns the command into what really runs.

`.code-factory.json` and everything under `.github/` are already protected in every repo, and no list can take them away.

Without the list, a change can rewrite the check and pass it. The fixture in [`pipeline/test/fixtures/architecture/`](../pipeline/test/fixtures/architecture/README.md) shows both: with the check's folder protected the change goes to a person, and with it left on a low-risk path the change gets "would merge". The factory cannot tell which files a command depends on, so it cannot make this list for a repo.

Path matching cannot catch every weakening. A change to a file that is not on the list can still narrow what the check covers.

## One mode is built

`"dedicated"` is the only mode. A second mode was asked for: when the architecture suite is already part of the check command, accept a result for that named suite from the same run, and do not run it twice. It is not built, and a settings file that asks for another mode is refused.

The reason is what such a result could prove. The check command is one command, and it runs code from the change. A report it leaves behind is written on a machine where that code was running, and a new test file on an add-only path can write the report, or rewrite it, in whatever format the factory would read. Nothing in one command marks where the named suite ends and the change's code begins. So no reader of that report would be sound, in any language.

It would need one of these, and neither is built:

- a boundary the change's code cannot cross, such as the named suite in a job of its own, which is what the dedicated mode already is; or
- a result signed by something the change's code cannot reach.

What a repo can do today, so the suite runs once: take the architecture suite out of the check command and name it as the dedicated command. Or leave it in both and accept that it runs twice.

## Adopting it

No repo that keeps a check has followed these steps. For the twelve rehearsals of 29 December 2026 a private practice repo moved its pin and declared a check, first required and then advisory, and was put back afterwards. The steps follow from how the factory reads its settings, and each one can be undone.

1. **Move the pin first.** Point the calling workflow at a factory commit with policy 0.9.0 or later. With no block in the settings file, that commit gives the answers the old one did.
2. **Write the command, and try it by hand.** Run it on a clean checkout. Break a rule on purpose and see it end with a status from 1 to 125. Point it at nothing and see that it does not end with 0.
3. **Protect the files** the check depends on, under `tiers.protected`, on the default branch.
4. **Declare the check as advisory**: add the block with `"required": false`. The command now runs on every try. The gate's comment shows what it reported, and no answer changes.
5. **Read a few runs.** Look at the architecture rows in the gate's comment, and at how long the checks job took. The two commands share its 20 minutes.
6. **Require it**: set `"required": true` on the default branch.

Each change to the settings file is the owner's to make on the default branch. A factory run cannot make it: a change to that file always goes to a person.

An older factory commit refuses a settings file that holds the block, as it refuses any key it does not know. So the pin moves before the block is added, never after.

## Rolling back

Two steps, in this order:

1. **Restore the previous settings.** Remove the `checks.architecture` block from `.code-factory.json` on the default branch, or set `"required": false` to keep the result on show. The next run reads the new settings. With the block gone, the repo is back to one check command.
2. **Then move the pin back,** if the factory commit itself has to go: point the calling workflow at the commit it used before.

The order matters. A pin moved back while the block is still there stops every run at the settings step, because the older commit refuses the block. Nothing is written by such a run, and removing the block puts it right.

A record written by the newer commit is version 11 or later. The metrics reader of an older commit counts it as skipped.

## Limits

- **No real run has gone through it.** Twelve rehearsals have, on GitHub's machines, in one private repo: two with nothing declared, eight with a required check and two with an advisory one. They showed a pass, a failure that was sent back once, a failure on both tries, both commands failing, an output with a made-up key-shaped value that was left out, and a result file rewritten by code from the change, which went to a person. The rehearsals did not reach a checks job that is skipped or does not end normally, a run with one of the two accounts missing, or a scanner that cannot be fetched or that fails. Those are in this repo's own tests, which take the workflow's own step lines and run them on one machine, with stand-ins for GitHub and for the secret scanner.
- The design rests on one thing about GitHub Actions: a step's output is read when the step ends, and a later step in the job cannot change it. That is how the workflow's other outputs are already used. GitHub's page on variables says each step has an output file of its own. It does not say when the runner reads that file. In the rehearsals the step's output reached the gate as the command had ended, and in one of them it still did after a test rewrote the result file. No rehearsal tried to write to the step's own output file from a later step, so that has not been watched on GitHub.
- The exit status is written by the same job that runs the command, on the same machine. Hiding the output file from the command, as the workflow does, is not proof against a process that goes looking for it. The second account, and the rule that both must agree, are there for that reason. A process the command leaves running is not covered.
- The reviewer still reads a change whose required check failed, when the check command passed. The gate then sends it back, or to a person. Skipping the review in that case is not built.
- When both commands fail, the reason names the architecture check. The agent is told that the check command failed as well, and is given the end of both outputs, each from its own screened block and in half the room. One that was left out is named, with the reason.
- The command's output is free text, and it follows the rule in [`free-text.md`](free-text.md). None of it is printed in the job's log. The end of it is screened for keys before it is stored, and it is given to the second try only when the scanner found nothing in it. A scanner finds what its rules describe, so this is a screen and not proof. When the output is left out, the second try has the reason, the check's name and its exit status, and nothing of the output.
- That screen runs after the check command, which runs code from the change while the architecture command's output file is on the job's disk. The screen cannot tell whether the text it reads is still the command's own.
- One check can be declared, and its name in the record is always `architecture`.
- The gate's comment does not show the command. The settings file on the default branch does.
- The state of the check, in the comments and in the record, is new in record version 12. It has been through rehearsals only: eight on 29 December 2026, in one private repo, six of them with a check declared. A rehearsal calls no model. No real run has gone through it. No rehearsal reached a stale result, a checks job that reported nothing, or a caller that hands on no architecture command. Those have run only in this repo's own tests.
- The state is worked out by the gate's job from the same two accounts the rules read. It is not a second check. If those accounts are wrong, the state is wrong in the same way.
- The evidence link goes to the page of the whole run, not to the step that ran the command. A reader still opens the checks job there. A link to the step is not built.
- The link for a repo that declares nothing is fixed, to this project's public repo on its `main` branch. A copy of the factory under another name still points there.
- A comment now has three architecture rows for a repo that declares a check. Folding them into one is not done.

## Where this comes from

The public source for this choice is in [`provenance.md`](provenance.md#a-repo-can-require-its-own-architecture-check).
