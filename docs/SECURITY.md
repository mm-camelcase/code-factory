# Security notes

One page. It tells an agent and a reviewer what matters in this repo, so care goes where it is needed and not everywhere.

The factory is in practice mode: the gate labels a pull request and a person merges. Some of the protections below have run only in rehearsals or in this repo's own tests. The README says which, under [Status](https://github.com/mm-camelcase/code-factory#status) and [Limits](https://github.com/mm-camelcase/code-factory#limits). Nobody outside has tested the security.

## What is worth protecting

- **Write access to a target repo.** The pipeline runs in the repo that calls it. A run can push a branch and open a pull request there.
- **The two model keys.** They are secrets of the target repo: one for the author's model, one for the reviewer's.
- **The rules.** The policy, the pipeline, the workflows, and in a target repo the settings file and the files that steer the agent.
- **The record.** It has to say what happened, so that an answer can be replayed.

## Who might attack, and how

- **Someone who opens an issue.** On a public repo anyone can. The issue text goes to the agent as its task.
- **The agent, misled or wrong.** It can propose any change, including one that weakens a test or holds a key.
- **Code in the change.** The check command runs it.
- **A poisoned download.** Actions are pinned to commits and the secret scanner to a checksum. The agent's command line and OPA are fixed by version only.
- **A stranger's pull request to this repo.** The CI job here has a read-only token and is given no secret.

## What must never happen

- A run that the owner's account did not start.
- A job that calls a model and holds a token that can write to the repo.
- A change written to a branch before it is scanned, or after a scan found a key or gave no result.
- Work from an agent run that did not finish, or a change over a size limit, written to a branch.
- A model key given to the job that runs the change's code.
- A missing fact read as good news.
- "Would merge" for a change to the policy, the workflows, the settings file or the files that steer the agent.
- A key, or any free text, in the run record.

## Where the trust boundaries are

- **Issue to run.** The task job checks that the owner's account started the run. It reads the account, not who was at the keyboard.
- **Agent job to apply job.** Nothing the agent's machine hands over is trusted. The apply job checks it against the [hand-over contract](hand-over.md), measures it and scans it again before it writes.
- **Change to checks job.** The change's code runs in a job of its own, with a read-only token and no model key.
- **Models to gate.** The reviewer advises. The gate is code, and it reads only facts about the run.
- **Free text to anywhere else.** The agent's summary, the reviewer's words and the end of a failed command's output are screened for keys first. The task text is not. See [where free text may go](free-text.md).
- **Settings.** They are read from the target repo's default branch, never from the change being judged.

## Known gaps

The full list is in the README, under [Limits](https://github.com/mm-camelcase/code-factory#limits). These matter most here:

- Nothing checks the issue text for instructions aimed at the agent. A run starts only when the owner labels an issue, so the owner reads it first.
- The author's key is within the agent's reach, and no machine has a network firewall. The agent has no tool that reaches the network, and its spending has a cap. See [the notes on isolation](author-isolation.md).
- Whether the agent can read files outside the repo folder on its machine has not been tested.
- Path matching cannot catch every weakening. A change to a file that is not on a protected list can still switch a test off.
- The rule on this repo's `main` branch asks for a pull request, not for a passing check. See [issue 7](https://github.com/mm-camelcase/code-factory/issues/7).
