<h1 align="center">code-factory</h1>

<p align="center">
  <strong>Written rules, not a model, decide what happens to each change.</strong><br>
  A small pipeline that lets a coding agent fix one issue at a time in my own repos. It is deliberately small: one task per run, started by hand, and a gate you can read in one sitting.
</p>

<p align="center">
  <a href="https://github.com/mm-camelcase/code-factory/actions/workflows/policy.yml"><img alt="policy" src="https://github.com/mm-camelcase/code-factory/actions/workflows/policy.yml/badge.svg"></a>
  <img alt="GitHub Actions" src="https://img.shields.io/badge/GitHub_Actions-2088FF?logo=githubactions&logoColor=white">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-5FA04E?logo=nodedotjs&logoColor=white">
  <img alt="Open Policy Agent" src="https://img.shields.io/badge/Open_Policy_Agent-7D9199">
</p>

<p align="center">
  <a href="#run-it">Run it</a> ·
  <a href="#safety-rules">Safety rules</a> ·
  <a href="#what-the-gate-answers">What the gate answers</a> ·
  <a href="#status">Status</a> ·
  <a href="#limits">Limits</a> ·
  <a href="AGENTS.md">For agents</a>
</p>

**Status:** practice mode. Four runs with real models have happened. Two are public, and anyone can open them: see [Runs with real models](#runs-with-real-models). See [Limits](#limits).

**Stack:** GitHub Actions, Node.js, Rego for Open Policy Agent, a Claude model as author and an OpenAI model as reviewer.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/flow-dark.svg">
    <img src="docs/flow-light.svg" alt="Six steps in a line: task, agent run, scan and apply, checks, review, policy gate. The gate sends each change to one of three outcomes: would merge, needs a person, refused. The gate can send a run back to the agent once. The dots replay two real runs.">
  </picture>
</p>

The dots in the diagram replay the two public runs. One got "would merge" and one got "needs a person". A path with no dot is one that no real run has taken. The [status table](#status) says exactly what exists.

The interactive version is at [camelcase.club/code-factory](https://camelcase.club/code-factory/). It replays the same two runs and follows either one step by step, with links to its issue, its pull request and its record. It also keeps five example paths, marked as illustrations. The same page is `docs/index.html` in this repo.

## What it shows

- **Code decides, not a model.** The gate is written in Rego: [`policy/gate.rego`](policy/gate.rego) and [`policy/tier.rego`](policy/tier.rego). Its tests reach every line of the policy, and [CI](.github/workflows/policy.yml) fails if they stop doing so.
- **The agent cannot write to the repo.** Its job has a read-only token and file tools only. A separate job with no model in it scans the proposed change and then writes it. See [`.github/workflows/try.yml`](.github/workflows/try.yml).
- **The author never marks its own work.** A model from a different vendor reviews the change, and its verdict is tied to the exact commit it saw. See [`pipeline/lib/review.mjs`](pipeline/lib/review.mjs).
- **The diagram cannot show an answer the policy does not give.** [`scripts/build.mjs`](scripts/build.mjs) runs the real policy on the recorded facts of every real run in [`factory/runs.json`](factory/runs.json) and on every example in [`factory/cases.json`](factory/cases.json). It fails if an example disagrees, or if a real run disagrees under the policy version it recorded. A real run that a later version would answer differently shows both answers.
- **Every design choice has a public source.** They are listed in [`docs/provenance.md`](docs/provenance.md).

## Run it

You need [OPA](https://www.openpolicyagent.org/docs#running-opa) 1.20 or later and Node 20 or later.

To ask the gate a question, give it facts:

```bash
echo '{"tries": 1, "agent": {"job": "success", "hand_over_accepted": true, "finished": true}, "head_commit": "a1b2c3d", "changed_files": ["src/app.py"], "scan": {"key_found": false}, "checks": {"passed": true}, "review": {"verdict": "approve", "commit": "a1b2c3d"}, "settings": {"tiers": {"low": ["src/**"]}}}' | opa eval -d policy/ -I --format pretty data.factory.gate.decision
```

The answer is "would merge". Change `"finished": true` to `false` and it is "needs a person", with the reason `agent_run_interrupted`.

The whole pipeline runs in GitHub Actions, in a repo that has it installed. See [Install it in a repo](#install-it-in-a-repo).

## Safety rules

- **The owner starts every run.** A run starts only when the repo owner's account labels an issue. Nothing starts by itself.
- **The agent cannot write to the repo.** Its token is read-only. It proposes a change. A separate small job, with no model in it, scans that change and then writes it.
- **The agent gets file tools only.** It cannot run commands, and it has no tool that reaches the network.
- **A key in the change ends the run.** Nothing is written, and the run is not retried.
- **Work from an agent run that did not finish is never written.** It goes to a person, and the run is not retried.
- **A change too large to review whole is never written.** Its size is measured before a branch is written. It is never cut short to fit. It goes to a person, and the run is not retried.
- **Code the agent wrote runs without keys.** The factory runs the repo's check command in a job of its own, with a read-only token.
- **The author never marks its own work.** A model from a different vendor reviews the change. It advises. It does not decide.
- **Code decides, not a model.** The gate reads facts about the run and gives one of four answers.
- **Two tries, then a person.** The gate can send a run back to the agent once.
- **A missing fact is never read as good news.** When no rule matches, the answer is a person.
- **The agent cannot change its own rules.** A change to the policy, the pipeline or the files that steer the agent always goes to a person.

## What the gate answers

| Situation | Answer |
| --- | --- |
| A key is found in the change | refused |
| The agent run did not finish, or there is no proof that it did | needs a person |
| The agent's hand-over fails its check | needs a person |
| The change is over a size limit, or cannot be given whole to the reviewer | needs a person |
| The run finishes and proposes no change | needs a person |
| The repo lets the author ask for a test before anything is published, and what came of a request cannot be verified | needs a person |
| The same repo, and the test the author asked for failed, first try | try again |
| The same on the second try | needs a person |
| The repo requires an architecture check, and no pass or failure is verified for this exact commit | needs a person |
| The repo requires an architecture check, and it failed for this exact commit, first try | try again |
| The same on the second try | needs a person |
| Low risk, checks pass, the reviewer approves this exact commit, first or second try | would merge |
| Low risk, first try, checks fail or the reviewer objects | try again |
| The same on the second try | needs a person |
| The review is for an older commit | needs a person |
| Checks pass, but the reviewer gave no verdict | needs a person |
| A higher risk tier, whatever else is true | needs a person |
| The repo holds a size budget, and the change is over it or its lines cannot be counted | needs a person |
| A fact is missing, or nothing matches | needs a person |

The rules are in [`policy/gate.rego`](policy/gate.rego) and [`policy/tier.rego`](policy/tier.rego), written in Rego for Open Policy Agent. Every row above has a test, and the tests reach every line of the policy.

In this table "checks" means the factory check command: the command under `checks.run` in the target repo's settings file, which the factory runs in a job of its own. It is not the target repo's own CI. The gate does not read that CI, and no answer says anything about it.

A repo can also name an architecture check of its own, under `checks.architecture`, and say whether the gate must require it. The factory runs that command in the same job, before the check command, and reads its exit status. It does not know what the command checks. The three architecture rows apply only to a repo that requires one, and a higher risk tier still comes before them. A repo that declares none gets the answers it got before. The command's output is handled like the check command's: none of it is printed, and the end of it is screened before it is stored or given to a second try. [`docs/architecture-check.md`](docs/architecture-check.md) says what the factory checks itself and what stays with the repo. It has been through rehearsals only: twelve on 29 December 2026, in one private repo, ten of them with a check declared. No real run has gone through it.

A repo can also let the author ask for the check command to be run on its finished change before a branch or a pull request is written, with `author_tests` in its settings. It is off unless the repo switches it on. The three rows about a test the author asked for apply only to such a repo, and a higher risk tier still comes before them. A failed test publishes nothing and is sent back to the author once. A pass publishes the change and decides nothing else: the rows below still need the checks job's own result for the published commit. [`docs/author-tests.md`](docs/author-tests.md) says what the job that runs the test is given and what it is not. It has been through rehearsals only: fourteen on 29 December 2026, in one private repo, ten of them with requests switched on. A rehearsal calls no model. No real run has gone through it.

The gate's comment calls the result "Factory check command" and shows the commit its job checked out. Next to it is the pull request's head when the gate decided. A commit that cannot be established is shown as "unknown". The answer is a snapshot, with a date and a time on it. The comment links to the pull request's checks page, where the repo's own CI has to be read. The record keeps the same things for each try, under `check_evidence`.

"Would merge" is all the gate will say at first. In practice mode it labels the pull request and a person merges by hand. Automatic merge is not built.

Every rule change gets a new policy version and a line in [`policy/CHANGELOG.md`](policy/CHANGELOG.md). The version is recorded with every answer the gate gives, so a later change can be replayed against past runs.

This repo went public on 26 December 2026. Since then a rule on `main` sends every change through a pull request. The commits before that were pushed straight to `main` by the owner.

## Status

<!-- status:start -->
| Step | Status | What that means today |
| --- | --- | --- |
| 1. Task | practice mode | A label from the owner's account has started four runs with real models: two in a private practice repo and two in a public repo. The owner check has only been seen to let the owner's account in. It reads the account, not who was at the keyboard. The check for a pull request that an earlier run left open is new. It has run in rehearsals only: six runs on 28 December 2026. No real run has gone through it. |
| 2. Agent run | practice mode | Has run four times with a real model: twice in a private practice repo and twice in a public repo. Three times it wrote one test file. Once it changed eight files, among them a new filter in security code. No tool call was refused. The machine's network is not restricted yet. The screen for keys before the upload is new. It has run in rehearsals only. There it passed clean changes, stopped a made-up key and stopped a binary file. No real run has gone through it. The count of the patch's bytes before the upload is new. It has run in rehearsals only. There it kept back one patch that was over the ceiling, and the job still ended normally. The words that ask for one purpose are new. A rehearsal calls no model, so none can show what they do, and no real run has been given them. |
| 3. Scan and apply | practice mode | Has handled four real changes, two of them public. Each time the hand-over was accepted, no key was found and a pull request was opened. The scan has only caught a made-up key, in a rehearsal. Starting the scanner outside the repo folder is new. It has run in rehearsals only. The two size limits are new. They have run in rehearsals only: eight runs on 28 December 2026. There three changes over a limit were not written. No real run has gone through them. The count of lines by category, for the size budget, is new. It has run in rehearsals only, first in seven runs on 28 December 2026. A rehearsal calls no model. No real run has gone through it. The scan of the agent's summary before a pull request shows it is new. It has run only in this repo's own tests. No rehearsal and no real run has gone through it. |
| 4. Checks | practice mode | Has run on four real changes, two of them public. Each repo's real build and tests passed every time. A failing check has only been seen in a rehearsal. Noting the commit the command tested is new. It has run in rehearsals only. Keeping the command's output out of the log, and scanning the end of a failed command's output before it is stored, are new. They have run only in this repo's own tests. No rehearsal and no real run has gone through them. Running a repo's own architecture check as a second command is new. It has run only in this repo's own tests. No rehearsal and no real run has gone through it. |
| 5. Review | practice mode | The reviewer has answered three times. It approved twice, once on a public run, and asked for changes once, on the other public run. On the first private run its API refused the call, so there was no review and the change went to a person. The author is a Claude model and the reviewer is an OpenAI model. The scan of the reviewer's words before they are stored is new. It has run only in this repo's own tests. No rehearsal and no real run has gone through it. |
| 6. Policy gate | practice mode | Has answered four real runs, two of them public. "Would merge" twice, when the checks passed and the reviewer approved. "Needs a person" twice: once when there was no review, and once for a higher risk tier. It labels and comments, and does nothing else. The comment's words about the check command are new. Only rehearsals have posted them. The rule for a change that is not within its size limits is new in policy 0.7.0. It has answered in rehearsals only, three times. The rule for a held size budget is new in policy 0.8.0. It has answered in rehearsals only: twice, on 28 December 2026, each time for a change over the budget. A rehearsal calls no model. No real run has gone through it. Its other reason, for lines that could not be counted whole, was not reached in a rehearsal. The rules for a repo's own architecture check are new in policy 0.9.0. They have run only in this repo's own tests. No rehearsal and no real run has gone through them. |
| The record | practice mode | Written at the end of each run, as a file and as a comment on the issue. Four real runs have a record. Two are public: each is a comment on the issue its run started from. Record version 4 adds an entry for the factory's check command to each try. Only rehearsals have written one. Record version 11 adds a repo's own architecture check. No run and no rehearsal has written one. |
<!-- status:end -->

The table is written from `factory/stages.json` by the build. A step cannot show a status other than "not done" unless the files that build it exist.

## Runs with real models

Four. Two are public, and anyone can open them.

### Public runs

Both ran on 27 December 2026 in [`weather-bridge-mcp`](https://github.com/mm-camelcase/weather-bridge-mcp), a small public Java service. It calls the factory at one pinned commit and holds its own keys.

| Run | Task | What happened | The gate answered | What a person did |
| --- | --- | --- | --- | --- |
| [First](https://github.com/mm-camelcase/weather-bridge-mcp/issues/13) | Add unit tests for one class | One new test file. The repo's checks passed and the reviewer approved that exact commit. | would merge | The owner read [the pull request](https://github.com/mm-camelcase/weather-bridge-mcp/pull/14) and merged it by hand. |
| [Second](https://github.com/mm-camelcase/weather-bridge-mcp/issues/15) | Check the `Origin` header on incoming requests | Eight files, among them a new filter in the security code. The repo's checks passed. The reviewer asked for changes. | needs a person | Nothing yet. On 27 December 2026 [the pull request](https://github.com/mm-camelcase/weather-bridge-mcp/pull/16) was open and not merged. |

Each issue carries the run's record as a comment: the facts the gate read, its answer and the policy version. The build in this repo puts the same facts through the policy again. Under the version the run recorded, a different answer fails the build. Under a later version, the page shows both answers.

Three things the public runs showed:

- **A higher risk tier is decided before the review is read.** On the second run the reviewer asked for changes on a first try, and the run still went straight to a person, with no second try. That is the policy as written. Whether such a change should get one more try first is an open question, and no rule has changed.
- **The owner check reads the account.** The label that started the second run was added through the owner's account by a coding assistant, at the owner's instruction during set-up. The check cannot tell who was at the keyboard.
- **The target repo's own CI did not run on the pipeline's pull requests by itself.** GitHub held it both times. On the first it ran, and passed, once someone with write access started it. The factory's own check step had already run the repo's build and tests.

### Private runs

Two, both on 26 December 2026, in a private practice repo. Nobody outside can open them. Both were given the same small task: add unit tests for one class.

| Run | What happened | The gate answered |
| --- | --- | --- |
| First | The agent's change passed the repo's checks. The reviewer's API refused the call, so there was no review. | needs a person |
| Second | The agent's change passed the repo's checks. The reviewer approved that exact commit. | would merge |

The first run showed two gaps, and both are closed. The record did not say why the reviewer's API refused the call, and now it does. The gate's reason read "no rule matched", and policy 0.3.0 gives a run with no review a reason of its own. The first run's record keeps the old reason, with the policy version that gave it.

The owner merged the second run's change by hand. The first run's pull request was closed without a merge.

## Rehearsals

The pipeline can run with fixture files in place of the two models. Everything else is real: the owner check, the scan, the repo's own build and tests, the gate, the labels and the record. A rehearsal is marked as one wherever it appears, with one exception that is listed under [Limits](#limits). It is not a run.

Sixteen cases have been rehearsed in a private practice repo: six on 25 December 2026, one a day later, after policy 0.3.0, three on 27 December and six on 28 December. On that day eight went through the scan before the upload. Then all ten ran under policy 0.4.0, in a repo that listed `src/test/**` under `tiers.add_only`. Each gave the expected answer. On 28 December eight of the first ten ran again, with the factory check command named and the commit it tested shown in each comment and record. Each gave the same answer as before. Then nine ran under policy 0.5.0: those eight, and one whose agent job stopped before it handed anything over. Each gave the expected answer. Later that day the factory ran with policy 0.6.0. Three cases ran with no protected list in the settings: the small change, the failing test with its fix, and an edit to a settings file of the application. Each got "would merge". Then fourteen ran in a repo that listed three protected paths and had `src/test/**` as add-only: the same nine, and five that touch a protected path. Each gave the expected answer.

| Fixture | The gate answered |
| --- | --- |
| A small change. Checks pass and the fixture review approves. | would merge |
| A failing test, then a fix on the second try | try again, then would merge |
| A change to the build file | needs a person |
| A change to a workflow file | needs a person, and nothing was written |
| A made-up key in the change | refused, and nothing was written |
| No change at all | needs a person |
| A change that passes its checks, and no review at all | needs a person, and no second try |
| A binary file in the change | needs a person, and nothing was written |
| A new test file, on a path where only a new file is low risk | would merge |
| An edit to a test file that was already there, on that path | needs a person |
| An agent job that stops before it hands anything over | needs a person, and nothing was written |
| An edit to a file on the repo's protected list | needs a person |
| A new test in a protected folder, on an add-only path | needs a person |
| A new file that is a copy of a protected file, under a name that is not listed | needs a person |
| A protected file moved to a name that is not listed | needs a person |
| A failing test, then a second try that also edits a protected file | try again, then needs a person |

In the rehearsals of 27 December the upload for the made-up key held one short result file and no patch. The made-up key was in none of the stored files and none of the logs. In the edit case the checks passed and the fixture review approved, so the edit alone sent it to a person. In the second-try case the second try edited the file the first try had added. It still counted as new, because a try is judged on the whole change since the run began.

In the rehearsals of 28 December the commit the check command noted was the commit the apply job had pushed, in every case with a pull request. The failing check read "failed, for commit", with that commit. The four cases with no pull request read "not run" and carried no link.

In the case with the stopped agent job nothing was handed over, and no branch and no pull request were written. The gate's reason was `agent_run_interrupted`. In the binary case the agent job also ended as failed. Its answer stayed "needs a person" for the missing scan result, because that rule comes first. Every other case's comment had the row "Agent run: finished".

In the five cases that touch a protected path, the checks passed and the fixture review approved on the try that touched it, so the list alone sent each to a person. Each got a pull request with the label "needs a person", and each record named the kind `repo_list`. The same edit to the settings file had got "would merge" when the settings held no list. In the copy case Git on the runner named the file the new one was copied from. In the workflow file case the record named the kind `pipeline`.

The check before the first try was rehearsed on 28 December 2026, in six runs with no model. Three were cases from the table: the small change, the failing test with its fix, and the case with no change. Each start went on, and each gave the same answer as before. A second start on the issue of the small change was skipped. That run ended as passed, no try ran, and a comment on the issue named the first run's pull request. A second start on the issue of the case with no change went on, because the first run there had opened no pull request. A start on an issue that had a pull request opened by hand, on a branch named like the factory's, was stopped for a person. That run ended as failed, no try ran, and the comment gave the reason. In all six the lookup ran with the workflow's own token and read one page of 36 or 38 open pull requests.

The label trigger was tried once too, in a repo that holds no keys. The run started, stopped at the agent step because there was no key, and the gate sent it to a person.

## Where the agent runs

The pipeline does not depend on where the agent ran. The agent step hands over two files, a patch and a small result file. It hands over a short result file alone when a first scan for keys on its own machine finds one or gives no result, or when the patch is over the transfer ceiling. Everything after that reads only the hand-over, and trusts none of it. The contract is in [`docs/hand-over.md`](docs/hand-over.md).

So the gate is the same wherever the agent runs. What differs is who stands behind each promise about the agent's surroundings. The record names the place, so a reader can tell.

<!-- places:start -->
| Promise about the agent's surroundings | A GitHub-hosted machine (practice mode) | A sandbox (not done) | The owner's own machine (not done) |
| --- | --- | --- | --- |
| A fresh machine for each run | set by the pipeline | set by the place | reported, not checked |
| It cannot write to the repo | set by the pipeline | set by the place | reported, not checked |
| File tools only | set by the pipeline | set by the place | reported, not checked |
| Caps on spend, steps and time | set by the pipeline | set by the place | reported, not checked |
| The network is closed | no | set by the place | reported, not checked |
| Keys are out of its reach | no | set by the place | reported, not checked |
<!-- places:end -->

One place is built. The other two columns are plans, and nothing in them has been built or run. "Set by the place" means the pipeline would take the place's word. "Reported, not checked" means the pipeline could not check it at all.

The table is written from `factory/places.json` by the build.

## Install it in a repo

A target repo adds three things: a settings file, one workflow file that calls the factory at a pinned commit, and its own model keys.

<details>
<summary><strong>The settings file, the workflow file and the keys</strong></summary>

1. A settings file, `.code-factory.json`, with its low-risk paths and its check command:

   ```json
   {
     "tiers": { "low": ["src/**", "README.md"] },
     "checks": { "java": "21", "run": "mvn --batch-mode clean verify" }
   }
   ```

   `tiers` may also hold `add_only`: low-risk paths where only a new file counts.

   ```json
   "tiers": { "low": ["src/**", "README.md"], "add_only": ["src/test/**"] }
   ```

   With this, a new, ordinary text file under `src/test/` is still low risk. A change to a file that is already there, a deletion or a rename goes to a person. So does a link, a binary file or a file that can be run. The list only narrows `low`. It never makes a path low risk. It needs a pinned commit with policy 0.4.0 or later: an older one ignores the list.

   This rule tells additions from edits. It does not judge whether a new test is any good.

   `tiers` may also hold `protected`: paths that always go to a person, even when the file is new. It is for the files that decide which tests run and what they check.

   ```json
   "tiers": {
     "low": ["src/**", "README.md"],
     "add_only": ["src/test/**"],
     "protected": [
       "src/test/java/com/example/architecture/**",
       "src/test/resources/junit-platform.properties",
       "src/test/resources/archunit_ignore_patterns.txt",
       "pom.xml",
       "Makefile"
     ]
   }
   ```

   With this, a new test under `src/test/` is still low risk. The five protected entries are the architecture tests, the settings that say which tests are found, a list of exceptions to the architecture rules, and two build files. A change that adds, edits, deletes, renames or copies one of them goes to a person, even when the checks pass and the reviewer approves. So does a change to its file mode. Such a change gets no second try. On a second try the list is checked against the whole change since the run began.

   The list adds to the paths the factory protects in every repo: the `.github/` and `policy/` folders, the files that steer the agent and this settings file. It cannot take one of those away, and neither `low` nor `add_only` overrides it. A pattern names a path from the top of the repo, in the same letters and capitals: `pom.xml` is the build file at the top only, and `**/pom.xml` is every one below it. The two build files are on no low-risk path here, so they already go to a person. Listing them keeps that true if `low` grows. The list needs a pinned commit with policy 0.6.0 or later. A commit with policy 0.4.0 or 0.5.0 refuses a settings file that holds the list, and an older one ignores the list.

   To propose a change to a protected file, ask for it like any other change. A run opens its pull request as usual. The gate labels it "needs a person", and the owner reads it and decides. To change the list itself, the owner edits `.code-factory.json` on the default branch. The factory reads the settings from there and never from the change it is judging, so a change cannot remove its own protection.

   Path matching cannot catch every weakening: a change to a file that is not on the list can still switch a test off or narrow what a rule covers. The list also decides only what the gate says. Whether a person must approve before a merge is a setting of the repo itself, such as a required review from code owners.

   `checks` may also hold `architecture`: one check of the repo's own, run as a command of its own, which the gate can be told to require.

   ```json
   "checks": {
     "run": "make check",
     "architecture": { "required": true, "mode": "dedicated", "run": "make architecture" }
   }
   ```

   With this, the checks job runs `make architecture` and then `make check`, both on the commit under test. With `"required": true`, a change gets "would merge" only when that command ended with exit status 0 for the pull request's head. A failure is sent back to the agent once. A result the gate cannot verify goes to a person. With `"required": false` the result is shown and recorded, and no answer changes. The factory does not know what the command checks: the command has to fail when it ran no check, and the files it depends on belong under `protected`. The block is read from the default branch, so a change cannot relax it. It needs a pinned commit with policy 0.9.0 or later, and an older commit refuses a settings file that holds it. [`docs/architecture-check.md`](docs/architecture-check.md) has the steps to adopt it and to roll it back.

   The file may also hold `author_tests`. It is optional, and without it nothing changes.

   ```json
   "author_tests": { "enabled": true }
   ```

   With this, the author can end its summary with one fixed line to ask for the check command to be run on its finished change, on a machine of its own, before a branch or a pull request is written. The name it can ask for is `check`, and it stands for `checks.run` on the default branch. A failure publishes nothing and is sent back to the author once, with the end of the output. A pass publishes the change, and the checks job, the reviewer and the gate then judge the published commit as before. The author still cannot run a command, and the machine that runs the test has an open network. A try with a request uses more runner time: for a change that passes, the check command runs twice. To switch it off, take the block out. It needs a pinned commit with policy 0.10.0 or later, and an older commit refuses a settings file that holds it. [`docs/author-tests.md`](docs/author-tests.md) has the rest.

   The file may also hold `size_budget`. It is optional, and without it no answer changes.

   ```json
   "size_budget": {
     "mode": "enforce",
     "thresholds": { "small": 100, "standard": 200, "explain": 400, "split": 800 },
     "paths": {
       "tests": ["src/test/**"],
       "documentation": ["docs/**", "README.md"],
       "generated": ["src/generated/**"],
       "lockfiles": ["package-lock.json"]
     }
   }
   ```

   On every try the factory counts the lines added plus the lines removed since the run began, for the whole change, and the files that differ. On a second try that is both tries together. It splits the count into handwritten production code, tests, documentation, generated code and lockfiles. `paths` says which path is which. A path on no list counts as production, and so does a path on the lists of two categories. With no lists every line is production. A pattern may use `*` and `**` and no other wildcard.

   The gate's comment shows the total, the five counts and a band. Only the production lines set the band.

   | Production lines changed | Band | What the comment tells the reader |
   | --- | --- | --- |
   | 0 to 100 | `small` | Nothing more. A change only to files on the `tests` list is here. |
   | 101 to 200 | `standard` | Nothing more. |
   | 201 to 400 | `explain` | The change should say why it belongs together. |
   | 401 to 800 | `split` | It is better split, and a person should read all of it. |
   | 801 or more | `oversize` | It is more than one reviewable change. Split the task. |

   The four numbers are starting values chosen for this project. `thresholds` replaces them with four whole numbers that strictly increase. A file with anything else is refused when the run starts, before the agent does.

   `mode` is `"guidance"` unless the file says `"enforce"`. Under guidance the band is advice for the reviewer and changes no answer. With `"enforce"` the gate answers "needs a person" for a change in the `explain` band or above, and for a change whose lines cannot be counted, such as one that adds a submodule. Such a change is never sent back to the agent. It is still written to a branch and a pull request, so the person has something to read.

   A category is only for this count. Every file is still scanned for keys, held to the two hard size limits and placed in a risk tier by its path. The budget reads no risk tier and changes none, and a protected path still goes to a person for its own reason. There is no exception for one commit: the owner decides on the pull request, as for every "needs a person".

   The factory reads these settings from the default branch, so a change cannot set its own budget. The block needs a pinned commit with policy 0.8.0 or later: an older one stops on a settings file that holds it.

2. One workflow file that calls the factory at a pinned commit:

   ```yaml
   on:
     issues:
       types: [labeled]
   permissions: {}
   # One run at a time for an issue. A later start waits until the earlier run has ended.
   concurrency:
     group: factory-issue-${{ github.event.issue.number }}
     cancel-in-progress: false
   jobs:
     factory:
       if: ${{ github.event.label.name == 'factory' && github.event.sender.login == github.repository_owner }}
       permissions:
         contents: write
         issues: write
         pull-requests: write
       uses: mm-camelcase/code-factory/.github/workflows/factory.yml@<commit>
       with:
         issue_number: ${{ github.event.issue.number }}
       secrets:
         ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
         OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
   ```

3. Its own model keys, as repo secrets. `ANTHROPIC_API_KEY` is for the author and `OPENAI_API_KEY` is for the reviewer. Keys are never shared between repos.

</details>

It also needs one repo setting: allow GitHub Actions to create pull requests.

**The repo's own pull request workflows wait for an approval.** The pipeline opens its pull request with the workflow's own token, `GITHUB_TOKEN`. GitHub documents what follows. An event from that token starts no workflow run, with some exceptions. A pull request that a workflow opens or updates with it is one of them: its `pull_request` workflow runs are created "in an approval-required state". The pull request shows a banner in the merge box, and a user with write access can start the runs by selecting "Approve workflows to run". The factory keeps to that token. It does not approve the runs, and it does not read their result. The gate answers for the factory check command only, so read the repo's own CI on the pull request's checks page before you merge.

**A new start is skipped while an earlier run's pull request is open.** Before any model is called, the task step lists the open pull requests into the default branch. It looks for one that an earlier run opened for the same issue. A pull request counts only when all of this is read from the pull request itself: it is open, its branch is in this repo and not in a fork, the branch has the exact name the factory writes for that issue (`factory/issue-<issue>-run-<run>`, so issue 1 never matches issue 10), and the workflow's own account opened it. The title and the labels are not read. When there is one, no try runs. A comment on the issue names the pull request, and the run ends as passed. The factory does not close that pull request, relabel it, replace it or carry on from it. To start again, merge or close it first. When the list cannot be read, or a pull request fits in every way except who opened it, no try runs either: the comment gives the reason, the run ends as failed, and a person decides. A second try is never stopped by the pull request its own first try opened. The lookup needs read access to pull requests, which the permissions above already cover.

A rule change in the factory never changes a target repo by itself. The target moves to a new commit when its owner changes the pin.

Optional: a repo can also tell contributors where a change belongs. [`docs/architecture-section.md`](docs/architecture-section.md) has a short section to copy into the repo's own guide, with two filled-in examples. The factory does not read it, run it or enforce it, and a repo works the same without it.

## How it fits together

The diagram is drawn from the same files the pipeline reads. The build runs the real policy on the recorded facts of every real run and on every example case. If a real run no longer gets its recorded answer from the policy version it recorded, or an example claims an answer the policy does not give, the build fails, and so does CI.

<details>
<summary><strong>Where each part lives</strong></summary>

| Path | What it holds |
| --- | --- |
| `.github/workflows/factory.yml` | The pipeline: task, up to two tries, record |
| `.github/workflows/try.yml` | One try: agent, scan and apply, checks, review, gate. Two more jobs, a test and a publish, run only when a repo lets the author ask for a test before publication |
| `.github/actions/home/` | Gives each job the factory's files at the running commit |
| `pipeline/lib/` | What the jobs do, as plain functions |
| `pipeline/bin/` | Thin entry points the workflow steps call |
| `pipeline/test/` | Tests for both |
| `policy/` | The gate, the risk tiers, their tests, and a change log |
| `factory/stages.json` | The steps, what each may do, and each one's status |
| `factory/places.json` | Where the agent can run, and who stands behind each promise there |
| `factory/runs.json` | The public runs: the facts the gate read and the answer it gave, copied from each run's record |
| `factory/cases.json` | Five example runs, with the facts the gate would see |
| `scripts/build.mjs` | Runs the policy on the real runs and the examples, and writes the diagram's data |
| `docs/` | The diagram, the hand-over contract, the rule for where free text may go, the guide to the metrics reader, an architecture section a repo can copy, how a repo's own architecture check is run and required, how a test the author asks for is run before publication, and where each design choice came from |

</details>

## Limits

- Four runs are a small record. Two are public. The diagram's dots replay those two, and the five example paths are illustrations.
- The second try and the refusal have only run in rehearsals. No real run has reached them. One real run has reached the higher risk tier.
- A run's facts in `factory/runs.json` are copied by hand from its public record. The build checks that the policy gives the recorded answer. It does not fetch the record.
- The owner check has only been seen to let the owner's account in. Seeing it refuse someone else needs a second account. It reads the account, not who was at the keyboard.
- The agent runs in one place only, a GitHub-hosted machine. It is designed so the agent can run in other places. No other place is built.
- The rules for an agent run that did not finish, and for a hand-over that fails its check, are new in policy 0.5.0. One rehearsal has reached the first: its agent job stopped before it handed anything over. No rehearsal has had a hand-over that fails its check, an accepted hand-over that says the run did not finish, or a second try that stopped. Those have run only in tests on one machine, which take the workflow's own step lines and run them with stand-ins for the scanner and for GitHub. No real run has reached any of these rules.
- A rehearsal whose agent job stops before the hand-over is not marked as a rehearsal in its record or its closing comment. The mark is read from the result file, and such a run leaves none. One rehearsal showed this.
- A run counts as finished when the agent's job ended normally and its result file says so. On the one place that is built, the result file says so when the agent's command line ended without an error. Whether it reports an error when it stops at its step cap or its spending cap has not been checked.
- Facts with no `agent` block are read as written before policy 0.5.0. They get the older rules' answers, so the public runs replay as recorded. From 0.5.0 the pipeline writes the block on every run.
- A finished run whose change does not apply still gets the reason "no change". Nothing is written, but the reason is not exact.
- When a second try ends with no answer from the gate, the pull request keeps the "try again" label from the first try. The record and the closing comment on the issue say that it is not the final answer.
- Both scans for keys use the scanner's built-in rules. A repo's own scanner settings and allow comments are ignored, so a false alarm ends the run.
- The scan before the upload runs on the agent's machine, so it is not proof against the agent. It has run in rehearsals only, and so has the second scan in its new form, started outside the repo folder. No real run has gone through either. No rehearsal had the scanner fail to install, or a change that carries scanner settings.
- A change that holds a binary file is not handed over. It goes to a person, and nobody sees the change.
- The reviewer's diff and the list of files still follow what a change tells Git. A `.gitattributes` line can make the reviewer's diff leave out what is in a file. Such a change is now not written, and goes to a person. A submodule setting can still leave a submodule out of the list. The scans for keys do not follow either.
- No machine has a network firewall. The agent has no tool that reaches the network, but the machine it runs on can.
- The agent job holds one model key with a spending cap. Keeping keys out of the agent's reach comes with a later sandbox stage.
- A change has two hard size limits, and both are held before a branch is written. The patch the agent's job hands over may be at most 500,000 bytes. The whole change since the run began may be at most 60,000 characters, counted as the diff the reviewer is given. A change over either one is not written. Neither is one with a file that diff does not show, or one whose size cannot be measured. It goes to a person with the reason `change_not_reviewable_whole`, and there is no second try. A diff is never cut short to fit. It has run in rehearsals only: eight runs on 28 December 2026, in one private repo. No real run has gone through it.
- In that rehearsal three changes over a limit were not written. One was 74,289 characters. One was a patch of 560,287 bytes, which the agent's job did not hand over. One was a second try that took the whole change to 74,988 characters, and the first try's pull request kept its one commit. Each went to a person with the reason `change_not_reviewable_whole`. Four other starts went as before: a small change and a change in two tries got "would merge", a change with nothing in it got "needs a person", and a made-up key was refused.
- A change with a binary file never reached the size check in that rehearsal. The screen before the upload gives no result for a binary file, so the change went to a person for that reason first. The stop for a file the diff does not show has run only in this repo's own tests. So have a size that cannot be measured, a patch the apply job has to remove itself, a second try whose patch is over the ceiling, and a change exactly at a limit.
- The 500,000 bytes are a local choice. The reasoning and what was measured are in [`docs/hand-over.md`](docs/hand-over.md#how-the-ceiling-was-chosen). The limits count the patch and the reviewer's diff. They do not bound the result file. No setting moves them. The size budget a repo can set for itself is a separate thing, and it moves neither.
- A repo can set a size budget for a change. It is guidance unless the repo asks for it to be held, and then a change above its second band goes to a person. It is new in policy 0.8.0. It has run in rehearsals only. The rehearsal for it was seven runs on 28 December 2026, in one private repo, five of them with the budget held. A rehearsal calls no model. No real run has gone through it. In two of those runs a change above the second band went to a person. No rehearsal reached the rule's other reason, `size_budget_not_known`, for lines that could not be counted whole. That reason has run only in this repo's own tests.
- The budget counts lines as Git counts them. It does not judge whether a change has one purpose. A held budget sends every change above the second band to a person, whether the change explains itself or not: the gate does not read the agent's summary to pass a run.
- A change over a held budget is still written to a branch and a pull request, in every band. Stopping the largest band before it is written is not built. Neither is an exception from the owner for one commit: nothing in the pipeline can carry the owner's word for a commit today, so the owner decides on the pull request.
- The paths of each category are the repo's own lists, and the factory guesses none. A handwritten file that a repo lists as generated code is not counted as production. The hard limits, the scans and the risk tiers do not read the lists.
- A change with a binary file or a submodule has no line count, so it has no band. Under guidance that changes no answer. The hard limits already stop a binary file. They do not stop a submodule.
- From this version the gate's comment shows the lines changed and the band in every repo, on every try whose apply job got as far as the count, with the words "Guidance only" unless the repo holds the budget. Record version 9 keeps the count for each try. The metrics reader does not read it.
- Facts with no `size_budget` block are read as written before policy 0.8.0. They get the older rules' answers, so the public runs replay as recorded.
- The agent is now asked for one change with one purpose, the tests that prove it, and a plan to split a task that is too large. Nothing checks that it does. A rehearsal calls no model, so no rehearsal can show what these words do, and no real run has been given them.
- A patch over the 500,000 bytes is not scanned for keys. It is not uploaded, not applied and not written.
- When a second try's change is over a limit, the first try's pull request gets no new commit. The gate still labels it and comments on it, as on every try, and the comment says that the second try wrote nothing.
- Facts with no `size` block are read as written before policy 0.7.0. They get the older rules' answers, so the public runs replay as recorded. The apply job leaves its note on the size before it writes a branch. A try whose apply job stopped before that has no block either. It wrote nothing, and the older rules give its reason.
- In a rehearsal the reviewer's program is not given the diff, so it does not measure it. The apply job's measure is the same in a rehearsal as in a run. Five of the apply job's counts in the rehearsal were made again by hand, from the same diff in a full copy of the repo, and each was the same. The review job's own diff has not been measured on GitHub.
- Symbolic links and file modes in a change are checked only on add-only paths. There, a file counts as text when Git does not treat it as binary and it holds no NUL byte. Nothing else about its content is checked.
- The add-only rule has run in rehearsals only. No repo lists `tiers.add_only` yet, so no real run has gone through it.
- The protected list has run in rehearsals only: five cases on 28 December 2026, in one small repo. No repo lists `tiers.protected` yet, so no real run has gone through it. No rehearsal deleted a protected file, changed a file mode, or had a list of an odd form. Those have run only in this repo's own tests.
- Path matching cannot catch every weakening. A change to a file that is not on the protected list can still switch a test off.
- A copy of a protected file is found by Git's own measure of likeness, so that part is a best guess. A copy Git does not see as one counts as a new file under its new name. The search reads every file in the repo, which Git's documentation calls very expensive for a large project. It has only been tried on small made-up repos and, in the rehearsals, on one small real repo. There it found one exact copy. No rehearsal had a copy that was changed after it was made.
- On a second try the repo's own protected list is checked against the whole change since the run began. The paths the factory protects in every repo are checked against that try's own files, as before. The pipeline starts no second try after a first try that touched one.
- The record says which kind of protected path a change met. The gate's comment on the pull request does not show it yet.
- The check for an earlier run's open pull request is new. It has run in rehearsals only: six runs on 28 December 2026, in one private repo. No real run has gone through it. In those runs one start was skipped as a duplicate, one was stopped for a person, and four went on. No rehearsal had more than one page of open pull requests, a lookup that failed, a list that could not be read, a pull request from a fork, or a workflow run started again from GitHub. Those have run only in this repo's own tests, which use a stand-in for GitHub. The listing call was also made by hand that day, on a repo with no open pull request and on one with 35, on one page and on 18, and the new code read what it printed. All 42 pull requests the factory had opened by the end of that rehearsal name the workflow's own account as their opener.
- That check sees only a pull request the factory itself opened, on its own branch. It does not see a pull request opened by hand for the same issue, a branch with no pull request, or a run that is still going. Two starts at the same time can both find nothing. Holding a later start back until the earlier run has ended is for the calling workflow to do: the `concurrency` group in the example above does it, and the three repos that call the factory each have that group. Two starts at once for one issue have not been tried.
- A workflow run that is started again from GitHub keeps its run number. The check takes a pull request with that number as the run's own, so such a start goes on, as it did before the check.
- The check also runs in a rehearsal. An open pull request from a rehearsal stops the next start for the same issue, and an open pull request from a real run stops a rehearsal.
- A start that is skipped or stopped before its first try leaves no run record. It leaves a comment on the issue, and its decision as a file with the run's stored task files.
- The metrics reader is built, but nothing collects most of what it needs. On the two public runs it fills 1 of its 18 rows, and none of its three headline rows. A second row, the replay of the gate's answers, needs the policy files of the version that gave them.
- From record version 7 the record keeps the reviewer's token counts for each try, and the metrics reader reports each try's model usage and how each run ended. It has run only in this repo's own tests. No rehearsal and no real run has gone through it. No record written so far holds token counts. The reader shows the author's reported spend as author spend only: it has no reviewer cost, and it cannot confirm a timeout.
- From record version 10 the record keeps no free text. Of the task it keeps the issue's number and a link. Of the agent's result and the review it keeps only fields with a fixed form. The agent's summary, the reviewer's words and the end of a failed check's output are each screened for keys by their own job before they are stored, shown or given to a second try. Each is left out when the scanner finds a possible key or gives no result, and the place it would have gone says so. The check command's output is no longer printed in the job's log. The screen of the check's output runs on a machine where the change's code has run, so it is not proof against the change. The task text is not screened. See [`docs/free-text.md`](docs/free-text.md). It has run only in this repo's own tests. No rehearsal and no real run has gone through it.
- An acceptance suite, [`pipeline/test/acceptance.test.mjs`](pipeline/test/acceptance.test.mjs), puts made-up changes through the pipeline's own entry points and the real policy, with fixed stand-ins for the two models, the scanner and GitHub. It tests the harness with fixed inputs. It does not show how often a live model is right. It has run only in this repo's own tests. No rehearsal and no real run has gone through it. It names one known gap: a new test that cannot fail gets "would merge" when the check command passes and the reviewer approves.
- The pipeline's token cannot push a change to workflow files. Such a run ends without a pull request, and the gate still sends it to a person.
- Automatic merge is not built. The gate only labels.
- Installing does not set a branch protection rule. The public repo has one, set by hand: a change needs a pull request and a passing CI check.
- A pull request the pipeline opens did not get the target repo's own CI by itself. On both public runs GitHub held it, to be started by someone with write access.
- The gate does not read the target repo's own CI. Its answer covers the factory check command, at the time on the comment. A "would merge" label says nothing about that CI.
- The comment shows the commit the check command tested, and no rule reads it. The policy compares the reviewer's commit with the pull request's head, as before.
- The checks job notes its commit before the check command runs. The pass or fail result and the two times are written after the command, by the same job on the same machine.
- Naming the factory check command, showing the commit it tested and keeping `check_evidence` in the record are new. They have run in rehearsals only: eight cases on 28 December 2026. No real run has gone through them.
- A repo's own architecture check, under `checks.architecture`, is new in policy 0.9.0 and record version 11. It has been through rehearsals only: twelve on 29 December 2026, in one private repo, ten of them with a check declared. A rehearsal calls no model. No real run has gone through it.
- The factory verifies that the command a repo named ran on the commit under test, and how it ended. It does not know what the command checks, and it does not count checks. A command that checks nothing and ends with exit status 0 is recorded as a pass. Failing on an empty suite, and protecting the files the check depends on, are the repo's to do. A repo that leaves its check's own files on a low-risk path has a check a change can rewrite.
- One way to run that check is built: a command of its own. Accepting a result for a named suite inside the check command is not built. That command runs code from the change, so a report it leaves could be written by the change. A repo whose check command already includes the suite runs it twice, or takes it out of the check command.
- The architecture command's exit status is written by the same job that runs it. The gate takes it from the step's own output and holds the result file against it. That a later step cannot change an earlier step's output was not checked on GitHub for this step. The reviewer still reads a change whose required architecture check failed, when the check command passed.
- From record version 12 the gate's comment, the closing comment and the record say where a repo's architecture check stands on each try: unconfigured, configured with no result, inconclusive, stale, failed or verified passed. A repo that declares no check gets one more row and one more sentence in each comment, and no answer changes. The metrics reader counts the states, and keeps how many repos declare a check apart from how often a check that ran gave a good result. It has been through rehearsals only: eight on 29 December 2026, in one private repo, six of them with a check declared. A rehearsal calls no model. No real run has gone through it. No rehearsal reached a stale result or a checks job that reported nothing. Those have run only in this repo's own tests. A record from before version 12 reads as unknown. See [`docs/architecture-check.md`](docs/architecture-check.md#where-the-check-stands).
- A test the author asks for before publication, under `author_tests`, is new in policy 0.10.0 and record version 13. It has been through rehearsals only: fourteen on 29 December 2026, in one private repo, ten of them with requests switched on. A rehearsal calls no model. No real run has gone through it. No rehearsal reached a test machine that never ran, a test job that did not end normally, a time limit that was hit, or a candidate that differs between jobs. Those have run only in this repo's own tests. It is off unless a repo switches it on. The job that runs it gets a read-only token and no key. Its network is open, like every job's here, and a fixed command name limits no connection. A pass publishes the change and proves nothing: the code under test ran on the machine that wrote the result. The author still has file tools only. A shell for the author, and a test service it can call while it works, are not built. The diagram and the status table do not show the two jobs.
- The rule on this repo's own `main` branch forces a pull request and nothing more. It does not ask for an approval or a passing check, and the owner merges their own pull requests.
- The issue text goes to the agent as its task, and nothing checks it for instructions aimed at the agent. On a public repo anyone can open an issue. A run starts only when the owner labels one, so the owner reads it first.
- Whether the agent can read files outside the repo folder on its machine has not been tested.
- It has been installed in two repos, one private and one public. Both belong to the owner. Nobody else has installed it.
- Nobody outside has tested the security.

## Work on it

```bash
opa test policy/ -v
node --test pipeline/test/*.test.mjs
node scripts/build.mjs --check
```

These run the policy tests, the pipeline's own tests, and a check that the diagram and the two generated tables on this page still match the policy and the data files. CI runs the same three on every pull request, and also checks the policy's form, its format and that the tests reach every line.

Coding agents: read [`AGENTS.md`](AGENTS.md) first. It is a short map of the repo, with the commands and the rules.

## Related

- [`docs/provenance.md`](docs/provenance.md): every design choice, listed with its public source. "Code factory" is a common name for this kind of system.
- [`docs/hand-over.md`](docs/hand-over.md): the contract between the agent step and everything after it.
- [`docs/free-text.md`](docs/free-text.md): where the task text, the agent's summary, the reviewer's words, the check command's output and the architecture check command's output may go, and what the record keeps.
- [`docs/architecture-section.md`](docs/architecture-section.md): a short section a repo can copy into its own guide, to say where a change belongs and which rules a check runs.
- [`docs/architecture-check.md`](docs/architecture-check.md): how a repo names its own architecture check, what the factory checks about it and what stays with the repo, and how to adopt it and roll it back.
- [`docs/author-tests.md`](docs/author-tests.md): how a repo lets the author ask for the check command to be run before anything is published, what the job that runs it is given, and how to switch it off.
- [`docs/metrics.md`](docs/metrics.md): metrics version 1. An offline reader that turns run records into a scorecard, with each try's model usage and how each run ended, and what it cannot show yet.
- [`policy/CHANGELOG.md`](policy/CHANGELOG.md): every rule change, with the policy version.

## Licence

[MIT](LICENSE)
