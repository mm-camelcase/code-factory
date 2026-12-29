# Where free text may go

Five kinds of free text travel through a run. This page says where each may go, what the run record keeps, and what a second try is told.

Seven rehearsals went through it on 29 December 2026, on GitHub's machines, and twelve more the same day, ten of them with an architecture check declared. A rehearsal calls no model. No real run has gone through it.

## The five kinds of text

| Kind | Who wrote it |
| --- | --- |
| The task text | Whoever opened the issue: its title and its description. |
| The agent's summary | The author model, at the end of its run. |
| The reviewer's words | The reviewer model: a summary and a list of problems. |
| The output of the check command | The target repo's own code and tools, run with the change applied. It is the same kind of text when the command runs on a candidate before anything is published, for a test the author asked for. See [`author-tests.md`](author-tests.md). |
| The output of the architecture check command | The same, for a repo whose settings declare such a command. See [`architecture-check.md`](architecture-check.md). |

None of them is written by the pipeline. Any of them can hold something that should not be copied around: a key printed by a failing test, a line pasted into an issue, a sentence a model made up.

## The rule

1. **Facts before words.** Where a name, an exit code, an id or a link says enough, the text is not kept.
2. **Text is screened on the machine that holds it.** The secret scanner reads it before it is stored, shown or passed on.
3. **No result is never a clean result.** If the scanner cannot be fetched, fails, or leaves a report that cannot be read, the text is left out.
4. **Left out and cut are always said.** A reader is told that something was left out, and why. Text that was cut carries a line that says how much is gone.
5. **A later job takes text only from a block that says `kept`.** No block, a block in another form, or text with no block beside it is read as text that was not screened.
6. **The record holds no free text.** It keeps numbers, yes or no, fixed words, ids and one link.

## Where each kind went, and where it goes now

"Before" is the pipeline up to record version 8, as its workflow files and code had it. It ran no architecture check command, so those rows have no "before". It ran no test before publication either. That is new in record version 13, for a repo that switches it on.

| Text | Place | Before | Now |
| --- | --- | --- | --- |
| Task text | A job's log | Not printed. The task job prints the issue's number. | The same. |
| Task text | Stored file | `task.json` in `factory-task`: the title, the description, the link and the account that opened the issue. | The same. The agent's job and the review job read it from there. |
| Task text | A model request | The author's prompt on both tries, and the reviewer's request. | The same. It is the task. |
| Task text | Pull request and commit | The title, on one line, in the pull request's title, its description and the commit message. | The same. |
| Task text | Run record | The title. | The issue's number and a link to it. The title is named as left out. |
| Agent's summary | A job's log | Not printed. | The same. |
| Agent's summary | Stored file | The result file, in `factory-change-1` or `-2` and copied into `factory-try-1` or `-2`, after the early screen. | The same. |
| Agent's summary | Pull request | The first try's summary was shown in the description, after the early screen only. | The first try's summary is shown only when the apply job's own screen found nothing in it. If not, one line says it is not shown, and why. A second try's summary is not shown, as before. |
| Agent's summary | A model request or the second try | Never. | Never. |
| Agent's summary | Run record | Whole, with the rest of the result file. | Not kept. It is named as left out. |
| Reviewer's words | A job's log | Not printed. | The same. |
| Reviewer's words | Stored file | `review.json` in `factory-review-1` or `-2` and in `factory-try-1` or `-2`. Not screened. | In the file only when the review job's screen found nothing in them. If not, they are taken out and the file says why. |
| Reviewer's words | Comment on the pull request | Shown whole in the gate's comment. | Shown only from a `kept` block. If not, one line says they are not shown, and why. |
| Reviewer's words | The second try | In `feedback.json`, stored as `factory-feedback-1`, then in the second try's prompt. | Only from a `kept` block. If not, the prompt says the details are left out, and why. |
| Reviewer's words | Run record | The summary. | Not kept. The record says whether the words were passed on, and how long they were. |
| Check output | A job's log | The last 80 lines were printed. | Nothing is printed. The log shows the exit code and how many bytes the command printed. |
| Check output | Stored file | The last 6,000 bytes, in `checks.json` in `factory-checks-1` or `-2` and in `factory-try-1` or `-2`. Not screened. | After a failed command only: the last 5,900 bytes, and only when the checks job's screen found nothing in them. After a pass, nothing. |
| Check output | Comment | Never. | Never. |
| Check output | The second try | The last 6,000 bytes, in `feedback.json` and then in the second try's prompt. Not screened. | The check's name and exit code, always. The end of the output only from a `kept` block. |
| Check output | Run record | Pass or fail, and the exit code. | The same, and what became of the output: passed on, left out or none. Never the output. |
| Architecture output | A job's log | No such command was run. | Nothing is printed. The log shows the exit status and how many bytes the command printed. |
| Architecture output | Stored file | No such command was run. | After a command that did not end with exit status 0 only: the last 5,900 bytes, in `architecture.json` in `factory-checks-1` or `-2` and in `factory-try-1` or `-2`, and only when the checks job's screen found nothing in them. After a pass, nothing. |
| Architecture output | Comment | No such command was run. | Never. |
| Architecture output | The second try | No such command was run. | Only when the gate sent the run back for this check: the check's name and exit status, always. The end of the output only from a `kept` block. |
| Architecture output | Run record | No such command was run. | What became of the output: passed on, left out or none. Never the output. How the command ended is in the check evidence, as the result the gate read. |
| Requested test output | A job's log | No such test was run. | Nothing is printed. The log shows the exit code, the seconds and how many bytes the command printed. |
| Requested test output | Stored file | No such test was run. | After a failed command only: the last 5,900 bytes, in `result.json` in `factory-author-test-1` or `-2` and in `factory-try-1` or `-2`, and only when the test job's screen found nothing in them. After a pass, nothing. |
| Requested test output | Comment | No such test was run. | Never. |
| Requested test output | The second try | No such test was run. | Only when the gate sent the run back for this test: the name `requested_check` and the exit code, always. The end of the output only from a `kept` block. |
| Requested test output | Run record | No such test was run. | What became of the output: passed on, left out or none. Never the output. |

## The five screens

Each screen runs the pinned scanner the way the early screen does: in an empty folder, with an empty environment, with the scanner's built-in rules, and with allow comments ignored. See [`hand-over.md`](hand-over.md#the-early-screen).

| Text | Job | When | What it writes |
| --- | --- | --- | --- |
| The agent's summary | apply | After the change is scanned, before the pull request is written. | A note on its own machine. The note is not uploaded. |
| The end of the check output | checks | Only after the command failed, before the result file is stored. | A `diagnostic` block in `checks.json`. |
| The end of the architecture output | checks | Only after that command did not end with exit status 0. After the check command has run, before the result file is stored. | A `diagnostic` block in `architecture.json`. |
| The end of a requested test's output | pretest | Only after the command failed, before the result file is stored. Only for a repo that has switched such tests on. | A `diagnostic` block in `result.json`. |
| The reviewer's words | review | After the verdict is written, before the review file is stored. | A `words` block in `review.json`. |

The block has one of three forms.

| Block | Meaning |
| --- | --- |
| `{ "state": "kept", ... }` | The scanner found nothing. The text is passed on. |
| `{ "state": "left_out", "reason": "..." }` | The text is not passed on. |
| `{ "state": "none" }` | There was no text. |

There are three reasons, and each has one fixed sentence.

| Reason | What a person or the second try is told |
| --- | --- |
| `possible_key` | The secret scanner found a possible key in this text. |
| `no_screen_result` | The secret scanner gave no result for this text, and no result is never read as a clean one. |
| `not_screened` | Nothing on record shows that this text was screened. |

Colour codes and other control characters are taken out before the scanner reads a text, so the scanner reads what is kept.

The checks job runs code from the change and holds none of the factory's files. So each of its two screens is a few lines of the workflow itself, not a program of the factory's. The tests run those lines as they are written. The two are the same lines, each on its own command's output, and a test holds them together.

The job that runs a test the author asked for is the same kind of job: it runs code from the change and holds none of the factory's files. Its screen is the checks job's own lines, on its own files, and a test holds those together too.

The architecture check command runs before the check command. Its output file and its result file are on the job's disk while the check command runs code from the change. So its screen runs after both commands, and the first thing it does is take out any block that is already in the result file. A block the step did not write is never read as its own.

When a screen's own step fails, nothing says `kept`. The summary is then not shown, the check output or the architecture output is read as not screened, and the review file is not stored at all, so the gate reads a try with no review.

## What a second try is told

After a failed check, the second try's prompt holds:

- the reason, `checks failed`;
- the check's exit code, and that the command is the one under `checks` in `.code-factory.json`;
- the end of the output, when its screen found nothing in it;
- or one sentence that the details are left out, and why.

An ordinary compile error or a failing test prints its message at the end, and the end is what is kept. When the output is longer than 5,900 bytes, a first line says how many bytes of earlier output are not there.

After a failed architecture check that the repo requires, the prompt holds the same things for that command:

- the reason, `architecture check failed`;
- the command's exit code, and that it is the one under `checks.architecture` in `.code-factory.json`;
- the end of its output, when its screen found nothing in it;
- or one sentence that the details are left out, and why.

When the check command failed as well, the gate still names only the architecture check, and the second try is the last. So the prompt also says that the check command failed, with its exit code. Each output is read from its own block and gets half the room: its last 2,800 characters, with the line that says how much is gone. One that is left out is named in a sentence of its own, with the reason, while the other is still passed on.

After a failed test that the author asked for, nothing was published. The prompt holds:

- the reason, `author test failed`;
- that the check command was run before anything was published, and its exit code;
- that the working copy holds the first try's change as it was tested;
- the end of the output, when its screen found nothing in it;
- or one sentence that the details are left out, and why.

After a reviewer's objection, the prompt holds the reviewer's summary and list of problems, or the same sentence that they are left out.

When the details are left out, the second try still has the reason, the exit code, the task and the code. It may not be enough to repair the failure. A person can read the run to see why.

## What the record keeps

The run record is stored as `factory-record` and posted as a comment on the issue. From record version 10 it is built through one function, `allow`, in [`pipeline/lib/allowlist.mjs`](../pipeline/lib/allowlist.mjs). A word is copied only when it fits a fixed shape. The shapes are the metrics reader's own, so the record and the reader follow one rule: a commit id, a version, a plain code and a model id. A code or a model id in any other form is written as `other`.

| Of | The record keeps | Left out |
| --- | --- | --- |
| The task | The issue's number, and a link to that issue. | The title, the description and the account that opened it. |
| The agent's result file | The fields of the [hand-over](hand-over.md#the-result-file) that are numbers, yes or no, fixed words or ids: the place, the base commit, the mode, whether it finished, the exit code, the models, the turns, the reported spend, the stop reason, the count of denied tool calls and the limits. | The summary, the note and what a request line held (`test_request`). A field under any other name. |
| The check command | Pass or fail, the exit code, and what became of the output. | The output. |
| The architecture check command | What became of the output. From record version 11, and only for a try whose checks job left a result file. | The output. The exit status in that file: the file is one of two accounts and code from the change can rewrite it, so the record keeps only the result the gate read, in the check evidence. |
| A test the author asked for | From record version 13, and only for a repo that has switched such tests on: what was asked, as a fixed word, whether the command ran, how it ended, the exit code, the seconds, the time limit, the commits and trees, and what became of the output. | The output. What the request line held. |
| The review | The verdict, the commit, the mode, the model, the token counts, and what became of the reviewer's words. A note only when it is one of the review step's own fixed notes. | The summary, the list of problems, and any other note. |

Each of these blocks ends with `left_out`: the names of the fields that held something and were not kept. A field under a name the rule does not know is listed as `other`, because a name is text too.

A shape limits the form of a word. It does not check what the word is. One made-up word of letters and dashes has the form of a model id, and is kept as one.

The architecture block holds what one file said. The result the gate read for that check, after it compared the job's two accounts, is in the check evidence and in the facts.

Not changed: what the apply job found, the check evidence, and the facts the gate read with every answer it gave. They are kept whole, as before. The facts are what a replay needs. They hold the paths of the changed files and the patterns from the settings file. Those are names the change and the repo chose, and no screen on this page reads them.

### Replaying an earlier decision

`node scripts/build.mjs --check` still runs the policy on the facts of the two public runs and gets the recorded answers. A test builds each of the two public records again through the allowlist and checks that the facts are the same, and that the policy gives the recorded result, reason and tier for them.

The metrics reader reads version 10 and 11 records as it reads version 2 to 9. It takes the same fields as before.

### A record inside a comment

The closing comment on the issue shows the record whole, or not at all. Before, a record over 50,000 characters was cut, and JSON that is cut short cannot be read back.

- A record that fits is shown with its line breaks.
- One too long for that is shown on one line. The comment says it is whole.
- One too long for that is not shown. The comment says so, and says the whole record is the file `record.json`, stored as `factory-record`.

The stored `record.json` is always the whole record.

## What is stored, where and for how long

This is what the workflow files say. Nothing here was changed by this page's rule except what the files hold.

| Stored file | What it holds of the five kinds | For how long |
| --- | --- | --- |
| `factory-task` | The task text. | The workflow sets no time, so the repo's own setting applies. GitHub's default is 90 days. |
| `factory-change-1`, `-2` | The agent's summary, inside the result file, after the early screen. With requests switched on, also what a request line held, cut to 64 characters, in the same file. | One day. The workflow sets `retention-days: 1`. |
| `factory-apply-1`, `-2` | None. | No time set. |
| `factory-checks-1`, `-2` | The end of a failed command's output, when it was kept: the check command's, and the architecture check command's. | No time set. |
| `factory-author-test-1`, `-2` | The end of a failed requested test's output, when it was kept. | No time set. |
| `factory-review-1`, `-2` | The reviewer's words, when they were kept. | No time set. |
| `factory-feedback-1` | What the second try is told: the same kept text, or none. | No time set. |
| `factory-try-1`, `-2` | Copies of the result file, the test job's file, the checks job's files, the review file, and the gate's files: the facts, the answer, the comment and the notes for the next try. | No time set. |
| `factory-record` | None. | No time set. |
| The gate's comment on the pull request | The reviewer's words, when they were kept. | Until someone deletes it. |
| The pull request's description | The task's title, and the agent's summary when it was kept. | Until someone edits it. |
| The closing comment on the issue | None. | Until someone deletes it. |

Who can read a stored file or a log is set by GitHub and by the repo's settings, not by this pipeline. See the source on stored files in [`provenance.md`](provenance.md#the-agents-output-is-scanned-before-anything-is-written). This change sets no retention time and no permission.

## For a later kind of text

The author asking for tests before a pull request is opened is not built. When it is, its results are a sixth kind of text. They go through the same two things, as the architecture output did when it was added:

- a rule in `allow` for what the record keeps of them, so that a kind with no rule is an error and never a copy;
- the block form above, written by a screen on the machine that ran the tests, and read by `readDiagnostic` or a reader like it.

## What it does not do

- **It cannot show that a text holds no secret.** A scanner finds what its rules describe. A secret in a form no rule describes, or one that is encoded or split up, passes.
- **The screen of the check output is not proof against the change.** Code from the change has run on that machine before the screen does. It is a screen against a key that got into the output by accident.
- **The same holds for the architecture output, and it cannot tell whose text it reads.** That command's output file is on the job's disk while the check command runs code from the change, and that code can rewrite it. The screen keeps only what the scanner found nothing in. It cannot tell whether the text is still the command's own.
- **It does not screen the task text.** The task text goes to both models, into `factory-task` and, as a title, into the pull request. It comes from the issue, and whoever can read the repo can read the issue.
- **It does not take the summary out of the stored result file.** A summary the apply job's screen leaves out of the pull request is still in the hand-over and in the try's stored files, after the early screen. The gate's answer does not change.
- **It does not read file paths or the settings' patterns.** They are in the gate's facts and so in the record.
- **It shows a plan to split a task nowhere.** For a task that is too large the agent is asked to change nothing and give a plan to split it. The plan is part of its summary. With no change there is no pull request to show a summary, and from record version 10 the record does not keep one. The plan is in the stored result file, in `factory-change-1` and `factory-try-1`, and a person has to open it there.
- **It prints nothing of the check output or the architecture output.** A person who wants to see why a check failed has the stored file, when the end was kept, or has to run the command.
- **No real run has gone through it.** Seven rehearsals have, on GitHub's machines, with the pinned scanner. The checks job's step kept the end of a failed check's output in one and left it out in another, where a test printed a made-up value with the shape of a key. The reviewer's screen kept clean words and left out words that held such a value. Three things have run only in this repo's own tests: a summary with words in it, because a rehearsal's result has none; the notes as a second try's prompt shows them, because a rehearsal calls no model; and a scanner that cannot be fetched, that fails or that leaves no usable report.
- **No real run has gone through the architecture command's screen.** The seven rehearsals above were of a repo that declares no architecture check. Twelve more followed the same day, ten of them with an architecture check declared. In those the screen ran seven times, on GitHub's machines, with the pinned scanner. It kept the end of the output six times and left it out once, where the output held a made-up value with the shape of a key. A scanner that cannot be fetched or that fails has run only in this repo's own tests, and by hand on one machine.
