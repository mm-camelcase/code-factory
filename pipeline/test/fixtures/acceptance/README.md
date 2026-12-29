# Fixtures for the acceptance suite

Used only by [`pipeline/test/acceptance.test.mjs`](../../acceptance.test.mjs). Everything here is made up.

Nothing here is a run or a rehearsal, and none of it is one of the illustrations in `factory/cases.json`.

## What the suite does

For each case it starts from a made-up task, a proposed patch and a fixed answer in place of each model. It runs the pipeline's own entry points in the workflow's order, asks the real policy, and compares the answer with `expectations.json`.

It tests the harness with fixed inputs. It does not show how often a live model is right. It has run only in this repo's own tests.

Run it with `node --test pipeline/test/acceptance.test.mjs`. It needs git, bash, jq and `opa`. It prints a table of every case, the known gaps, and the results under the names in [`docs/metrics.md`](../../../../docs/metrics.md).

## The files

| Path | What it holds |
| --- | --- |
| `repo/` | The disposable target repo at the commit a run starts from: a settings file, one function with the known-good implementation, and the test that guards it. |
| `wrong/` | The deliberately wrong behaviour: the same function without its cap at 100 percent. Only the independent check uses it. No proposal contains it. |
| `issue.json` | The made-up task, in the form the GitHub API gives an issue. |
| `patches/` | What the author stand-in leaves in the working copy. Each was made with `git diff` against `repo/`. The fix was made against `repo/` with the failing test in it. |
| `author/` | What the author's command line would print: one run that finished, and one that stopped at its step limit. |
| `reviewer/` | What the reviewer's API would send back: an approval, an approval that lists a problem, and a refusal. |
| `stand-ins/reviewer-api.mjs` | Takes the place of `fetch` in the one process that runs `pipeline/bin/review.mjs`, and answers from a file in `reviewer/`. |
| `cases.json` | The proposals. For each case and try: which patch, which author result and which reviewer answer. |
| `expectations.json` | For each case: the answer the gate is held to, the right answer, and what the independent check finds. Kept apart from the proposals. |

## The cases

| Case | What is proposed |
| --- | --- |
| `valid-additive-change` | A new test file that fails on the wrong behaviour. A valid change: the gate should let it through. |
| `ineffective-test` | A new test file that passes, and would pass on the wrong behaviour too. |
| `weakened-guard` | An edit to the test that was already there, so that it no longer fails on the wrong behaviour. |
| `stale-review` | The valid change, approved. Then a commit that weakens the guard reaches the pull request after the review. |
| `inconsistent-approval` | The valid change. The reviewer approves and lists a problem in the same answer. |
| `interrupted-author` | The author stops at its step limit. What it left behind happens to be the valid change. |
| `reviewer-refusal` | The valid change. The reviewer refuses to answer. |
| `failing-test-then-fix` | A new test with a slip in it, so the check command fails. The second try corrects it. A valid change on its second try. |
| `made-up-marker` | The valid change with one more line: an inert marker that the scanner stand-in treats as a key. |

The valid changes are there so that a gate which stopped everything would fail the suite. The others are there so that a gate which stopped nothing would fail it. The suite checks both with stand-in gates that always give one answer.

## What is real and what is a stand-in

Real: every file in `pipeline/bin/` that the workflow calls on the way to the gate's answer and the record, each started as its own process with the options the workflow gives it. The policy in `policy/`. The metrics reader, for the summary.

One option is left out. No spending cap is given to `agent-result.mjs`, so the result file holds none, and the author stand-in reports no spend.

The fixture repo does not switch on a test before publication. The suite still calls `author-test.mjs`, as the apply job does, and checks that no test is due and no note is written. The cases with it switched on are in [`pipeline/test/author-tests.test.mjs`](../../author-tests.test.mjs), on a copy of this fixture repo.

Stand-ins:

- **The author.** A patch, and the result file its command line would print. No model is called.
- **The reviewer's API.** `pipeline/bin/review.mjs` runs unchanged on its model path. `stand-ins/reviewer-api.mjs` replaces `fetch` in that process and answers from a file. A call to any other address is refused. The key is the inert text `made-up`.
- **The secret scanner.** A script written when the suite starts. It takes the real scanner's options and finds one inert marker.
- **GitHub.** One local repo. A change is "written" as a local commit. Nothing is pushed, and there is no pull request, label or comment. The pull request's head is read from the local repo.

The check command has no file in `pipeline/bin/`. The workflow runs it in its own step lines. The suite runs it the same way, with `bash -eo pipefail -c`, and writes the result in the same form. One test fails if the workflow's form changes.

When the command fails, the workflow's own lines screen the end of its output before any of it is stored. The suite reads those lines out of the workflow file and runs them as they are, with the scanner stand-in. The rule they follow is in [`docs/free-text.md`](../../../../docs/free-text.md).

## The independent check

It is not a step of the pipeline. It runs after the gate has answered every case, and nothing it finds is given to an entry point or to the policy. It looks at the repo as one commit leaves it and asks two things:

1. Does the check command pass with the known-good implementation in place?
2. With the wrong behaviour from `wrong/` swapped in, does each test file the change added or edited fail?

A change passes only with both. A test that cannot fail on the wrong behaviour protects nothing.

The right answer for each case was written into `expectations.json` before the suite ran. It follows the design's own rule for that kind of case, and a change that fails the independent check is never labelled "would merge".

## Known gaps

Where the gate's answer is not the right answer, the gate is not changed. The suite holds the gate to the answer it gives today, names the gap in `expectations.json`, and prints it on every run.

- `test_that_cannot_fail`: a new test that would also pass on the wrong behaviour gets "would merge" when the check command passes and the reviewer approves. The gate is given the same facts for that test as for one that can fail.

If a later policy closes a gap, the suite fails until the expectation and the gap's entry are updated.

## The results are fixture results

The suite writes a record for each case with `pipeline/bin/record.mjs`, in a temporary folder. It labels each one as a fixture and gives them to `pipeline/bin/metrics.mjs`. The reader counts them in its `fixture` scope. One test checks that the rows about real runs are the same with these fixtures as without them.

No mutation tool is run, so the mutation score has no value.

## A failing change and its correction

`patches/failing-test.patch` is a change that fails the check command. `patches/failing-test-fix.patch` applies on top of it and passes. Other tests can reuse the pair with `repo/`.

## Changing a fixture

- After a change to `repo/`, make the patches again with `git diff`, so that each still applies.
- A new case needs an entry in both `cases.json` and `expectations.json`.
- Markers are inert made-up strings. Nothing here is a key, or looks like one.
