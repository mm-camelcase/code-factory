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
  <a href="#scope">Scope</a> ·
  <a href="AGENTS.md">For agents</a>
</p>

**Status:** practice mode. Four runs with real models have happened. Two are public, and anyone can open them: see [Runs with real models](#runs-with-real-models).

**Stack:** GitHub Actions, Node.js, Rego for Open Policy Agent, a Claude model as author and an OpenAI model as reviewer.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/flow-dark.svg">
    <img src="docs/flow-light.svg" alt="Six steps in a line: task, agent run, scan and apply, checks, review, policy gate. The gate sends each change to one of three outcomes: would merge, needs a person, refused. The gate can send a run back to the agent once. The dots replay two real runs.">
  </picture>
</p>

The dots in the diagram replay the two public runs. One got "would merge" and one got "needs a person". The [status table](#status) says what each step has done.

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

A repo can also name an architecture check of its own, under `checks.architecture`, and say whether the gate must require it. The factory runs that command in the same job, before the check command, and reads its exit status. It does not know what the command checks. The three architecture rows apply only to a repo that requires one, and a higher risk tier still comes before them. A repo that declares none gets the answers it got before. The command's output is handled like the check command's: none of it is printed, and the end of it is screened before it is stored or given to a second try. [`docs/architecture-check.md`](docs/architecture-check.md) says what the factory checks itself and what stays with the repo. Twelve rehearsals went through it on 29 December 2026, in one private repo, ten of them with a check declared.

A repo can also let the author ask for the check command to be run on its finished change before a branch or a pull request is written, with `author_tests` in its settings. It is off unless the repo switches it on. The three rows about a test the author asked for apply only to such a repo, and a higher risk tier still comes before them. A failed test publishes nothing and is sent back to the author once. A pass publishes the change and decides nothing else: the rows below still need the checks job's own result for the published commit. [`docs/author-tests.md`](docs/author-tests.md) says what the job that runs the test is given and what it is not. Fourteen rehearsals went through it on 29 December 2026, in one private repo, ten of them with requests switched on.

The gate's comment calls the result "Factory check command" and shows the commit its job checked out. Next to it is the pull request's head when the gate decided. A commit that cannot be established is shown as "unknown". The answer is a snapshot, with a date and a time on it. The comment links to the pull request's checks page, where the repo's own CI has to be read. The record keeps the same things for each try, under `check_evidence`.

"Would merge" is a label. In practice mode the gate labels the pull request and a person merges by hand.

Every rule change gets a new policy version and a line in [`policy/CHANGELOG.md`](policy/CHANGELOG.md). The version is recorded with every answer the gate gives, so a later change can be replayed against past runs.

This repo went public on 26 December 2026. Since then a rule on `main` sends every change through a pull request. The commits before that were pushed straight to `main` by the owner.

## Status

<!-- status:start -->
| Step | Status | What that means today |
| --- | --- | --- |
| 1. Task | practice mode | A label from the owner's account has started four runs with real models: two in a private practice repo and two in a public repo. The owner check reads the account that added the label. The check for a pull request that an earlier run left open was rehearsed in six runs on 28 December 2026: one start was skipped as a duplicate, one was stopped for a person and four went on. |
| 2. Agent run | practice mode | Has run four times with a real model: twice in a private practice repo and twice in a public repo. Three times it wrote one test file. Once it changed eight files, among them a new filter in security code. No tool call was refused. In rehearsals the screen for keys before the upload passed clean changes, stopped a made-up key and stopped a binary file. The count of the patch's bytes kept back one patch that was over the ceiling, and the job still ended normally. The agent is asked for one change with one purpose. |
| 3. Scan and apply | practice mode | Has handled four real changes, two of them public. Each time the hand-over was accepted, no key was found and a pull request was opened. In a rehearsal the scan caught a made-up key. The scanner is started outside the repo folder. The two size limits were rehearsed in eight runs on 28 December 2026: three changes over a limit were not written. The count of lines by category, for the size budget, was rehearsed in seven runs the same day. The agent's summary is scanned before a pull request shows it, and this repo's tests cover that scan. |
| 4. Checks | practice mode | Has run on four real changes, two of them public. Each repo's real build and tests passed every time. Rehearsals have shown a failing check sent back for a second try, and the commit the command tested noted in each comment and record. The command's output is kept out of the log, and the end of a failed command's output is scanned before it is stored. A repo's own architecture check runs as a second command. It was rehearsed twelve times on 29 December 2026, ten of them with a check declared. |
| 5. Review | practice mode | The reviewer has answered three times. It approved twice, once on a public run, and asked for changes once, on the other public run. On the first private run its API refused the call, so there was no review and the change went to a person. The author is a Claude model and the reviewer is an OpenAI model. The reviewer's words are scanned before they are stored, and this repo's tests cover that scan. |
| 6. Policy gate | practice mode | Has answered four real runs, two of them public. "Would merge" twice, when the checks passed and the reviewer approved. "Needs a person" twice: once when there was no review, and once for a higher risk tier. It labels and comments, and does nothing else. In rehearsals it has also answered for a change over a size limit, three times, and for a change over a held size budget, twice. Under policy 0.9.0 the rehearsals of a repo's own architecture check showed a pass, a failure sent back once and a failure on both tries. |
| The record | practice mode | Written at the end of each run, as a file and as a comment on the issue. Four real runs have a record. Two are public: each is a comment on the issue its run started from. From record version 4 each try carries an entry for the factory's check command. From record version 11 it carries a repo's own architecture check. Rehearsals have written both. |
<!-- status:end -->

The table is written from `factory/stages.json` by the build. A step cannot show a status other than "not done" unless the files that build it exist.

## Runs with real models

Four. Two are public, and anyone can open them.

### Public runs

Both ran on 27 December 2026 in [`weather-bridge-mcp`](https://github.com/mm-camelcase/weather-bridge-mcp), a small public Java service. It calls the factory at one pinned commit and holds its own keys.

| Run | Task | What happened | The gate answered | What a person did |
| --- | --- | --- | --- | --- |
| [First](https://github.com/mm-camelcase/weather-bridge-mcp/issues/13) | Add unit tests for one class | One new test file. The repo's checks passed and the reviewer approved that exact commit. | would merge | The owner read [the pull request](https://github.com/mm-camelcase/weather-bridge-mcp/pull/14) and merged it by hand. |
| [Second](https://github.com/mm-camelcase/weather-bridge-mcp/issues/15) | Check the `Origin` header on incoming requests | Eight files, among them a new filter in the security code. The repo's checks passed. The reviewer asked for changes. | needs a person | It went to the owner. [The pull request](https://github.com/mm-camelcase/weather-bridge-mcp/pull/16) is open for their decision. |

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

The pipeline can run with fixture files in place of the two models. Everything else is real: the owner check, the scan, the repo's own build and tests, the gate, the labels and the record. A rehearsal is marked as one wherever it appears, with one exception that [the install notes](docs/before-you-install.md#rehearsals) describe. It is not a run.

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

The two size limits were rehearsed on 28 December 2026, in eight runs. Three changes over a limit were not written. One was 74,289 characters. One was a patch of 560,287 bytes, which the agent's job did not hand over. One was a second try that took the whole change to 74,988 characters, and the first try's pull request kept its one commit. Each went to a person with the reason `change_not_reviewable_whole`. Four other starts went as before: a small change and a change in two tries got "would merge", a change with nothing in it got "needs a person", and a made-up key was refused.

The size budget was rehearsed the same day, in seven runs, five of them with the budget held. In two of those a change above the second band went to a person.

A repo's own architecture check was rehearsed on 29 December 2026, in twelve runs, ten of them with a check declared. They showed a pass, a failure that was sent back once and a failure on both tries. Eight more runs that day, six with a check declared, showed where the check stands in each comment and record. A test the author asks for before publication was rehearsed the same day, in fourteen runs, ten of them with requests switched on.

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

The first column is the place that is built. The other two show how the same promises would be kept in a sandbox and on the owner's own machine. "Set by the place" means the pipeline would take the place's word. "Reported, not checked" means the pipeline would record the place's report as given.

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
| `docs/` | The diagram, the hand-over contract, the install notes, the rule for where free text may go, the guide to the metrics reader, an architecture section a repo can copy, how a repo's own architecture check is run and required, how a test the author asks for is run before publication, and where each design choice came from |

</details>

## Scope

- **One issue at a time, started by the owner.** A run starts when the repo owner's account labels an issue. It takes one task and gets at most two tries.
- **Practice mode.** The gate labels the pull request and comments on it. A person reads the change and merges by hand.
- **The gate answers for the facts of the run.** It reads the scan, the size, the risk tier of every path, the factory check command's result and the reviewer's verdict for the exact commit. The repo's own CI is read by a person, on the pull request's checks page.
- **One place for the agent to run: a GitHub-hosted machine.** The [hand-over contract](docs/hand-over.md) is the same wherever the agent runs, so another place changes nothing after the agent step.
- **Installed in two of the owner's repos, one private and one public.** Four runs with real models stand behind it, two of them public. The rest of the evidence is rehearsals and this repo's own tests, and each is named as what it is.
- **Installing it yourself:** [`docs/before-you-install.md`](docs/before-you-install.md) says what the factory decides and what stays with the repo and its owner. [`docs/SECURITY.md`](docs/SECURITY.md) says what to protect and where the trust boundaries are.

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
- [`docs/before-you-install.md`](docs/before-you-install.md): what the factory decides, and what stays with the repo and its owner.
- [`docs/hand-over.md`](docs/hand-over.md): the contract between the agent step and everything after it.
- [`docs/free-text.md`](docs/free-text.md): where the task text, the agent's summary, the reviewer's words, the check command's output and the architecture check command's output may go, and what the record keeps.
- [`docs/architecture-section.md`](docs/architecture-section.md): a short section a repo can copy into its own guide, to say where a change belongs and which rules a check runs.
- [`docs/architecture-check.md`](docs/architecture-check.md): how a repo names its own architecture check, what the factory checks about it and what stays with the repo, and how to adopt it and roll it back.
- [`docs/author-tests.md`](docs/author-tests.md): how a repo lets the author ask for the check command to be run before anything is published, what the job that runs it is given, and how to switch it off.
- [`docs/metrics.md`](docs/metrics.md): metrics version 1. An offline reader that turns run records into a scorecard, with each try's model usage and how each run ended, and what it cannot show yet.
- [`policy/CHANGELOG.md`](policy/CHANGELOG.md): every rule change, with the policy version.

## Licence

[MIT](LICENSE)
