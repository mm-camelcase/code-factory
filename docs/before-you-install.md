# Before you install it

This page says what the factory decides, and what stays with the repo and its owner. Read it with the [README](../README.md#install-it-in-a-repo), which has the settings file and the workflow file.

## Starting a run

- **The owner check reads the account.** A run starts when the repo owner's account labels an issue. The check reads which account added the label, not who was at the keyboard. Anything that acts through that account can start a run.
- **Read the issue before you label it.** The issue text goes to the agent as its task, as written. On a public repo anyone can open an issue, and a run starts only when the owner labels one.
- **Keep the `concurrency` group from the example workflow.** It holds a later start for the same issue until the earlier run has ended.
- **A new start is skipped while an earlier run's pull request is open.** The check sees a pull request the factory itself opened, on its own branch. A pull request opened by hand for the same issue, or a branch with no pull request, is yours to notice. To start again, merge or close the earlier pull request first.
- **A workflow run started again from GitHub keeps its run number.** The check takes a pull request with that number as the run's own, so such a start goes on.
- **A start that is skipped or stopped before its first try leaves a comment on the issue.** It also leaves its decision as a file with the run's stored task files. These stand in place of a run record.

## What the gate's answer covers

- **Read the repo's own CI before you merge.** The gate answers for the factory check command, at the time on its comment. It does not read the repo's own CI. GitHub holds that CI on a pull request the pipeline opens until someone with write access starts it.
- **"Would merge" is a label.** The gate labels and comments. A person merges by hand.
- **Set the branch rule yourself.** Installing sets none. Whether a person must approve before a merge is a setting of the repo itself, such as a required review from code owners.
- **The policy compares the reviewer's commit with the pull request's head.** The comment also shows the commit the check command tested. The checks job notes that commit before the command runs, and writes the result and the two times after it, on the same machine.
- **Read the record for the final answer of a second try.** When a second try ends with no answer from the gate, the pull request keeps the "try again" label from the first try. The record and the closing comment on the issue say that it is not the final answer.
- **A run counts as finished when the agent's job ended normally and its result file says so.** On a GitHub-hosted machine the result file says so when the agent's command line ended without an error.
- **A finished run whose change does not apply gets the reason "no change".** Nothing is written.
- **A change to workflow files ends without a pull request.** The pipeline's token cannot push one, and the gate sends the run to a person.
- **Past runs replay under the rules of their day.** Facts with no `agent`, `size` or `size_budget` block are read as written before the policy version that added the block. They get the older rules' answers.
- **A new test is judged by the reviewer and by you.** The gate tells an added test from an edited one. It does not judge whether a test can fail: a new test that cannot fail gets "would merge" when the check command passes and the reviewer approves.

## Keys and scans

- **The agent job holds one model key, with a spending cap.** The agent has no tool that reaches the network. The machine it runs on has an open network.
- **Both scans for keys use the scanner's built-in rules.** A repo's own scanner settings and allow comments are ignored, so a false alarm ends the run.
- **The apply job scans again.** The first scan runs on the agent's machine, so the apply job trusts none of it.
- **A change that holds a binary file is not handed over.** It goes to a person, and nothing is written.
- **A patch over 500,000 bytes is not scanned.** It is not uploaded, not applied and not written.
- **The reviewer's diff and the list of files follow what a change tells Git.** A change whose `.gitattributes` line would make the diff leave out what is in a file is not written, and goes to a person. A submodule setting can leave a submodule out of the list, and the scans for keys do not follow one, so read a change that touches submodules yourself.
- **The record keeps no free text.** The agent's summary, the reviewer's words and the end of a failed check's output are each screened for keys before they are stored, shown or given to a second try. The task text is not screened. The screen of a check's output runs on the machine where the change's code ran. [`free-text.md`](free-text.md) has the whole rule.

## Size

- **A change has two hard size limits, held before a branch is written.** The patch the agent's job hands over may be at most 500,000 bytes. The whole change since the run began may be at most 60,000 characters, counted as the diff the reviewer is given. A change over either one is not written, and neither is one with a file that diff does not show or one whose size cannot be measured. It goes to a person with the reason `change_not_reviewable_whole`, with no second try. A diff is never cut short to fit.
- **No setting moves the hard limits.** They count the patch and the reviewer's diff, not the result file. [`hand-over.md`](hand-over.md#how-the-ceiling-was-chosen) has the reasoning for the 500,000 bytes.
- **When a second try's change is over a limit, the first try's pull request gets no new commit.** The gate still labels it and comments on it, and the comment says that the second try wrote nothing.
- **A size budget is guidance unless the repo holds it.** Held, it sends a change above its second band to a person, whether the change explains itself or not. Such a change is still written to a branch and a pull request, in every band, so the owner decides on the pull request.
- **The budget counts lines as Git counts them.** It does not judge whether a change has one purpose. A change with a binary file or a submodule has no line count, so it has no band.
- **The paths of each category are the repo's own lists.** The factory guesses none. A handwritten file that a repo lists as generated code is not counted as production. The hard limits, the scans and the risk tiers do not read the lists.
- **The gate's comment shows the lines changed and the band in every repo**, with the words "Guidance only" unless the repo holds the budget. The record keeps the count for each try.
- **The agent is asked for one change with one purpose**, the tests that prove it, and a plan to split a task that is too large. Those are instructions to a model. Reading a change for them stays with the reviewer and the owner.

## Paths

- **Put the files that decide which tests run on the `protected` list.** Path matching cannot catch every weakening: a change to a file that is not on the list can still switch a test off.
- **A copy of a protected file is found by Git's own measure of likeness.** A copy Git does not see as one counts as a new file under its new name. The search reads every file in the repo, which Git's documentation calls very expensive for a large project.
- **On a second try the repo's protected list is checked against the whole change since the run began.** The paths the factory protects in every repo are checked against that try's own files. The pipeline starts no second try after a first try that touched one.
- **The record says which kind of protected path a change met.**
- **Symbolic links and file modes are checked on add-only paths.** There, a file counts as text when Git does not treat it as binary and it holds no NUL byte.

## A repo's own architecture check, and tests the author asks for

- **Make the architecture command fail when it ran no check.** The factory verifies that the command a repo named ran on the commit under test, and how it ended. It does not know what the command checks. A command that checks nothing and ends with exit status 0 is recorded as a pass.
- **Put the files the check depends on under `protected`.** A check whose own files sit on a low-risk path is one a change can rewrite.
- **The check runs as a command of its own.** A repo whose check command already includes the suite runs it twice, or takes it out of the check command.
- **The reviewer still reads a change whose required architecture check failed**, when the check command passed. The gate then sends it back, or to a person.
- **A test the author asks for is off unless the repo switches it on.** The job that runs it gets a read-only token and no key, and its network is open. A pass publishes the change and decides nothing else: the checks job tests the published commit again. The author still has file tools only.

[`architecture-check.md`](architecture-check.md) and [`author-tests.md`](author-tests.md) have the rest.

## The record and the metrics reader

- **A run's facts in `factory/runs.json` are copied from its public record.** The build checks that the policy gives the recorded answer.
- **The metrics reader works offline, from run records the owner gives it.** It reports each try's model usage and how each run ended. It shows the author's reported spend as author spend. [`metrics.md`](metrics.md) has the rest.
- **The acceptance suite tests the harness.** [`pipeline/test/acceptance.test.mjs`](../pipeline/test/acceptance.test.mjs) puts made-up changes through the pipeline's own entry points and the real policy, with fixed stand-ins for the two models, the scanner and GitHub. How often a live model is right is a question for real runs.

## Rehearsals

- **A rehearsal is marked as one in its record and its comments.** The mark is read from the result file. A rehearsal whose agent job stops before the hand-over leaves no result file, so its record and its closing comment carry no mark.
- **In a rehearsal the reviewer's program is not given the diff.** The apply job's measure of the diff is the same in a rehearsal as in a run.
- **The check for an open pull request also runs in a rehearsal.** An open pull request from a rehearsal stops the next start for the same issue, and an open pull request from a real run stops a rehearsal.

## This repo

- **A change to `main` here needs a pull request and a passing check.** The check is the one job in [`.github/workflows/policy.yml`](../.github/workflows/policy.yml). The owner merges their own pull requests.
