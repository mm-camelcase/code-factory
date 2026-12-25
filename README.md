# code-factory

A small pipeline that lets a coding agent fix one issue at a time in my own repos, with written rules, not a model, deciding what happens to each change.

"Code factory" is a common name for this kind of system. This one is deliberately small: one task per run, started by hand, and a gate you can read in one sitting.

**Nothing has run yet.** The policy gate and its tests are built. The pipeline around them is not. The status table below says exactly what exists.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/flow-dark.svg">
  <img src="docs/flow-light.svg" alt="Six steps in a line: task, agent run, scan and apply, checks, review, policy gate. The gate sends each change to one of three outcomes: would merge, needs a person, refused. The gate can send a run back to the agent once. The dots are illustrations.">
</picture>

The interactive version is `docs/index.html`. Open it in a browser to follow one run step by step. It will be published as a page when this repo goes public.

## The safety rules, in plain words

- **A person starts every run.** Only the repo owner can start one, by labelling an issue. Nothing starts by itself.
- **The agent cannot write to the repo.** It proposes a change. A separate small job, with no model in it, scans that change and then writes it.
- **A key in the change ends the run.** Nothing is written, and the run is not retried.
- **The author never marks its own work.** A model from a different vendor reviews the change. It advises. It does not decide.
- **Code decides, not a model.** The gate reads facts about the run and gives one of four answers.
- **Two tries, then a person.** The gate can send a run back to the agent once.
- **A missing fact is never read as good news.** When no rule matches, the answer is a person.
- **The rules change only by pull request.** Changes to the policy or the pipeline always go to a person.

## Status

<!-- status:start -->
| Step | Status | What that means today |
| --- | --- | --- |
| 1. Task | not done | The label trigger is not built. |
| 2. Agent run | not done | No agent job exists yet. |
| 3. Scan and apply | not done | No scan or apply job exists yet. |
| 4. Checks | not done | Not wired to a target repo yet. |
| 5. Review | not done | No review job exists yet. The vendors are not chosen. |
| 6. Policy gate | built but off | The rules and their tests are in policy/. Nothing calls them yet, because the pipeline around them is not built. |
| The record | not done | Nothing writes a record yet. |
<!-- status:end -->

The table is written from `factory/stages.json` by the build. A step cannot show a status other than "not done" unless the files that build it exist.

## What the gate answers

| Situation | Answer |
| --- | --- |
| A key is found in the change | refused |
| Low risk, checks pass, the reviewer approves this exact commit, first or second try | would merge |
| Low risk, first try, checks fail or the reviewer objects | try again |
| The same on the second try | needs a person |
| The review is for an older commit | needs a person |
| A higher risk tier, whatever else is true | needs a person |
| A fact is missing, or nothing matches | needs a person |

The rules are in [`policy/gate.rego`](policy/gate.rego) and [`policy/tier.rego`](policy/tier.rego), written in Rego for Open Policy Agent. Every row above has a test, and the tests reach every line of the policy.

"Would merge" is all the gate will say at first. In practice mode a person merges by hand. Automatic merge is not built.

## What is not done

- No run has happened. Every dot in the diagram is an illustration.
- The pipeline is not built: no trigger, no agent job, no scan, no review job, no record.
- The gate is not wired to anything. It has only been run on example inputs.
- The scan and the size limit on a change are not written.
- The vendors for the author and the reviewer are not chosen.
- The agent job will hold one model key with a low cap. Keeping keys out of the agent's reach comes with a later sandbox stage.
- It is designed to be installed in other repos. It has not been installed in any.
- No licence is chosen yet.

## How it fits together

```
factory/stages.json   the steps, what each may do, and each one's status
factory/cases.json    five example runs, with the facts the gate would see
policy/               the gate, the risk tiers, their tests, and a change log
scripts/build.mjs     runs the policy on the examples and writes the diagram's data
docs/                 the diagram, and where each design choice came from
```

The diagram is drawn from the same files the pipeline will read. The build runs the real policy on every example case. If an example claims an answer the policy does not give, the build fails, and so does CI.

## Run it yourself

You need [OPA](https://www.openpolicyagent.org/docs#running-opa) 1.20 or later and Node 20 or later.

```bash
opa test policy/ -v
```

```bash
node scripts/build.mjs --check
```

To ask the gate a question, give it facts:

```bash
echo '{"tries": 1, "head_commit": "a1b2c3d", "changed_files": ["src/app.py"], "scan": {"key_found": false}, "checks": {"passed": true}, "review": {"verdict": "approve", "commit": "a1b2c3d"}, "settings": {"tiers": {"low": ["src/**"]}}}' | opa eval -d policy/ -I --format pretty data.factory.gate.decision
```

## Where the design comes from

Every design choice is listed with its public source in [`docs/provenance.md`](docs/provenance.md).

## Changing the rules

Every rule change gets a new policy version and a line in [`policy/CHANGELOG.md`](policy/CHANGELOG.md). The version is recorded with every answer the gate gives, so a later change can be replayed against past runs.
