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

**Status:** practice mode. Two runs with real models have happened, both in a private practice repo. Nobody outside can open them yet. See [Limits](#limits).

**Stack:** GitHub Actions, Node.js, Rego for Open Policy Agent, a Claude model as author and an OpenAI model as reviewer.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/flow-dark.svg">
    <img src="docs/flow-light.svg" alt="Six steps in a line: task, agent run, scan and apply, checks, review, policy gate. The gate sends each change to one of three outcomes: would merge, needs a person, refused. The gate can send a run back to the agent once. The dots are illustrations.">
  </picture>
</p>

The dots in the diagram are illustrations, not a replay of the two runs. The [status table](#status) says exactly what exists.

The interactive version is at [camelcase.club/code-factory](https://camelcase.club/code-factory/). It follows one run step by step. The same page is `docs/index.html` in this repo.

## What it shows

- **Code decides, not a model.** The gate is written in Rego: [`policy/gate.rego`](policy/gate.rego) and [`policy/tier.rego`](policy/tier.rego). Its tests reach every line of the policy, and [CI](.github/workflows/policy.yml) fails if they stop doing so.
- **The agent cannot write to the repo.** Its job has a read-only token and file tools only. A separate job with no model in it scans the proposed change and then writes it. See [`.github/workflows/try.yml`](.github/workflows/try.yml).
- **The author never marks its own work.** A model from a different vendor reviews the change, and its verdict is tied to the exact commit it saw. See [`pipeline/lib/review.mjs`](pipeline/lib/review.mjs).
- **The diagram cannot show an answer the policy does not give.** [`scripts/build.mjs`](scripts/build.mjs) runs the real policy on every example in [`factory/cases.json`](factory/cases.json), and fails if they disagree.
- **Every design choice has a public source.** They are listed in [`docs/provenance.md`](docs/provenance.md).

## Run it

You need [OPA](https://www.openpolicyagent.org/docs#running-opa) 1.20 or later and Node 20 or later.

To ask the gate a question, give it facts:

```bash
echo '{"tries": 1, "head_commit": "a1b2c3d", "changed_files": ["src/app.py"], "scan": {"key_found": false}, "checks": {"passed": true}, "review": {"verdict": "approve", "commit": "a1b2c3d"}, "settings": {"tiers": {"low": ["src/**"]}}}' | opa eval -d policy/ -I --format pretty data.factory.gate.decision
```

The whole pipeline runs in GitHub Actions, in a repo that has it installed. See [Install it in a repo](#install-it-in-a-repo).

## Safety rules

- **A person starts every run.** Only the repo owner can start one, by labelling an issue. Nothing starts by itself.
- **The agent cannot write to the repo.** Its token is read-only. It proposes a change. A separate small job, with no model in it, scans that change and then writes it.
- **The agent gets file tools only.** It cannot run commands, and it has no tool that reaches the network.
- **A key in the change ends the run.** Nothing is written, and the run is not retried.
- **Code the agent wrote runs without keys.** The repo's checks run in their own job, with a read-only token.
- **The author never marks its own work.** A model from a different vendor reviews the change. It advises. It does not decide.
- **Code decides, not a model.** The gate reads facts about the run and gives one of four answers.
- **Two tries, then a person.** The gate can send a run back to the agent once.
- **A missing fact is never read as good news.** When no rule matches, the answer is a person.
- **The agent cannot change its own rules.** A change to the policy, the pipeline or the files that steer the agent always goes to a person.

## What the gate answers

| Situation | Answer |
| --- | --- |
| A key is found in the change | refused |
| The run proposes no change | needs a person |
| Low risk, checks pass, the reviewer approves this exact commit, first or second try | would merge |
| Low risk, first try, checks fail or the reviewer objects | try again |
| The same on the second try | needs a person |
| The review is for an older commit | needs a person |
| Checks pass, but the reviewer gave no verdict | needs a person |
| A higher risk tier, whatever else is true | needs a person |
| A fact is missing, or nothing matches | needs a person |

The rules are in [`policy/gate.rego`](policy/gate.rego) and [`policy/tier.rego`](policy/tier.rego), written in Rego for Open Policy Agent. Every row above has a test, and the tests reach every line of the policy.

"Would merge" is all the gate will say at first. In practice mode it labels the pull request and a person merges by hand. Automatic merge is not built.

Every rule change gets a new policy version and a line in [`policy/CHANGELOG.md`](policy/CHANGELOG.md). The version is recorded with every answer the gate gives, so a later change can be replayed against past runs.

This repo went public on 26 December 2026. Since then a rule on `main` sends every change through a pull request. The commits before that were pushed straight to `main` by the owner.

## Status

<!-- status:start -->
| Step | Status | What that means today |
| --- | --- | --- |
| 1. Task | practice mode | The owner's label has started two runs with real models, in a private practice repo. The owner check has only been seen to let the owner in. |
| 2. Agent run | practice mode | Has run twice with a real model, in a private practice repo. Each time it wrote one test file, and no tool call was refused. The machine's network is not restricted yet. |
| 3. Scan and apply | practice mode | Has handled two real changes, in a private practice repo: the hand-over was accepted, no key was found and a pull request was opened. The scan has only caught a made-up key, in a rehearsal. |
| 4. Checks | practice mode | Has run on two real changes, in a private practice repo. The practice repo's real build and tests passed both times. |
| 5. Review | practice mode | The reviewer has answered once, in a private practice repo, and approved. On the run before, its API refused the call, so there was no review and the change went to a person. The author is a Claude model and the reviewer is an OpenAI model. |
| 6. Policy gate | practice mode | Has answered two real runs, in a private practice repo: "needs a person" when there was no review, and "would merge" when the checks passed and the reviewer approved. It labels and comments, and does nothing else. |
| The record | practice mode | Written at the end of each run, as a file and as a comment on the issue. Two real runs have a record, in a private practice repo. Nobody outside can open them yet. |
<!-- status:end -->

The table is written from `factory/stages.json` by the build. A step cannot show a status other than "not done" unless the files that build it exist.

## Runs with real models

Two, both on 26 December 2026, in a private practice repo. Nobody outside can open them yet. Both were given the same small task: add unit tests for one class.

| Run | What happened | The gate answered |
| --- | --- | --- |
| First | The agent's change passed the repo's checks. The reviewer's API refused the call, so there was no review. | needs a person |
| Second | The agent's change passed the repo's checks. The reviewer approved that exact commit. | would merge |

The first run showed two gaps, and both are closed. The record did not say why the reviewer's API refused the call, and now it does. The gate's reason read "no rule matched", and policy 0.3.0 gives a run with no review a reason of its own. The first run's record keeps the old reason, with the policy version that gave it.

Neither change has been merged.

## Rehearsals

The pipeline can run with fixture files in place of the two models. Everything else is real: the owner check, the scan, the repo's own build and tests, the gate, the labels and the record. A rehearsal is marked as one wherever it appears. It is not a run.

Seven cases have been rehearsed in a private practice repo: six on 25 December 2026, and the last a day later, after policy 0.3.0. Each gave the expected answer.

| Fixture | The gate answered |
| --- | --- |
| A small change. Checks pass and the fixture review approves. | would merge |
| A failing test, then a fix on the second try | try again, then would merge |
| A change to the build file | needs a person |
| A change to a workflow file | needs a person, and nothing was written |
| A made-up key in the change | refused, and nothing was written |
| No change at all | needs a person |
| A change that passes its checks, and no review at all | needs a person, and no second try |

The label trigger was tried once too, in a repo that holds no keys. The run started, stopped at the agent step because there was no key, and the gate sent it to a person.

## Where the agent runs

The pipeline does not depend on where the agent ran. The agent step hands over two files: a patch, and a small result file. Everything after that reads only the hand-over, and trusts none of it. The contract is in [`docs/hand-over.md`](docs/hand-over.md).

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

2. One workflow file that calls the factory at a pinned commit:

   ```yaml
   on:
     issues:
       types: [labeled]
   permissions: {}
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

A rule change in the factory never changes a target repo by itself. The target moves to a new commit when its owner changes the pin.

## How it fits together

The diagram is drawn from the same files the pipeline reads. The build runs the real policy on every example case. If an example claims an answer the policy does not give, the build fails, and so does CI.

<details>
<summary><strong>Where each part lives</strong></summary>

| Path | What it holds |
| --- | --- |
| `.github/workflows/factory.yml` | The pipeline: task, up to two tries, record |
| `.github/workflows/try.yml` | One try: agent, scan and apply, checks, review, gate |
| `.github/actions/home/` | Gives each job the factory's files at the running commit |
| `pipeline/lib/` | What the jobs do, as plain functions |
| `pipeline/bin/` | Thin entry points the workflow steps call |
| `pipeline/test/` | Tests for both |
| `policy/` | The gate, the risk tiers, their tests, and a change log |
| `factory/stages.json` | The steps, what each may do, and each one's status |
| `factory/places.json` | Where the agent can run, and who stands behind each promise there |
| `factory/cases.json` | Five example runs, with the facts the gate would see |
| `scripts/build.mjs` | Runs the policy on the examples and writes the diagram's data |
| `docs/` | The diagram, the hand-over contract, and where each design choice came from |

</details>

## Limits

- No run is public. The two runs with real models are in a private practice repo. Every dot in the diagram is an illustration.
- The second try, the refusal and the higher risk tier have only run in rehearsals. No real run has reached them.
- The owner check has only been seen to let the owner in. Seeing it refuse someone else needs a second account.
- The agent runs in one place only, a GitHub-hosted machine. It is designed so the agent can run in other places. No other place is built.
- A hand-over that fails its check has no gate reason of its own. It is not applied, and the gate answers "needs a person" with the reason "no change".
- No machine has a network firewall. The agent has no tool that reaches the network, but the machine it runs on can.
- The agent job holds one model key with a spending cap. Keeping keys out of the agent's reach comes with a later sandbox stage.
- There is no size limit on a change. One over 60,000 characters is not reviewed, so it can never get the answer "would merge".
- Symbolic links and file modes in a change are not checked.
- The pipeline's token cannot push a change to workflow files. Such a run ends without a pull request, and the gate still sends it to a person.
- Automatic merge is not built. The gate only labels.
- Installing does not set a branch protection rule.
- The rule on this repo's own `main` branch forces a pull request and nothing more. It does not ask for an approval or a passing check, and the owner merges their own pull requests.
- The issue text goes to the agent as its task, and nothing checks it for instructions aimed at the agent. On a public repo anyone can open an issue. A run starts only when the owner labels one, so the owner reads it first.
- Whether the agent can read files outside the repo folder on its machine has not been tested.
- It is designed to be installed in other repos. It has been installed in one private practice repo.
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
- [`policy/CHANGELOG.md`](policy/CHANGELOG.md): every rule change, with the policy version.

## Licence

[MIT](LICENSE)
