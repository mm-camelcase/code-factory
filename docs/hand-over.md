# The hand-over

What the agent step gives the rest of the pipeline. Version 1.

The pipeline does not depend on where the agent ran. It depends only on this hand-over. Anything that can produce it could be a place for the agent to run. One place is built today: a GitHub-hosted machine. The others in [`factory/places.json`](../factory/places.json) are plans.

## What it is

Two files in one folder.

| File | What it holds |
| --- | --- |
| `change.patch` | The proposed change, as `git diff --cached --binary --full-index` writes it, against the base commit. It may be empty. |
| `agent.json` | The result file: a few facts about the agent run. |

Nothing else in the folder is read.

## The result file

These fields are required.

| Field | Meaning |
| --- | --- |
| `hand_over_version` | `1` |
| `base_commit` | The full id of the commit the change was made against. |
| `place` | Where the agent ran. One of the ids in `factory/places.json`. |
| `mode` | `"model"` or `"rehearsal"`. A rehearsal calls no model. |
| `finished` | `true` or `false`: whether the agent run ended normally. |

These fields are optional. They are what the place says about the run.

| Field | Meaning |
| --- | --- |
| `models` | The model names used. |
| `turns` | The number of steps the agent took. |
| `spent_usd` | Spend, as the place measured it. |
| `stopped_because` | Why the run ended. |
| `tool_calls_denied` | How many tool calls were refused. |
| `limits` | The caps that were set. |
| `summary` | The agent's own summary, as text. |
| `note` | A short note from the place. |

## What the pipeline does with it

- **It trusts none of it.** The change is applied to a clean copy of the base commit, scanned for keys, built, tested, reviewed and put to the gate. That is the same whatever the place.
- **It checks the result file first.** The apply job checks the required fields before it reads the change. It compares `base_commit` with the commit it checked out for itself. It accepts only a place that is built.
- **A hand-over that fails the check is not applied.** The check's result is kept in the record, under `apply.hand_over`.
- **The gate never reads the result file.** The gate reads facts the pipeline found for itself: the files touched, the scan, the checks, the verdict and its commit.
- **The record keeps the result file as reported.** The record names the place, so a reader can tell what stood behind each promise. See the table in the README.

## What it does not cover

- **The agent's surroundings.** A fresh machine, a read-only token, file tools only, the caps: those belong to the place. The hand-over only names the place.
- **Proof.** Nothing in the result file is signed. On the one place that is built, the pipeline's own job writes it. A later place would report it, and the record would say "reported, not checked".

## Not done

- A failed check has no gate reason of its own. Today the change is not applied, so the gate answers "needs a person" with the reason "no change". A reason of its own belongs with the second place.
- No second place is built. No way to hand in from outside GitHub Actions is built.
- The gate treats every place the same. Whether a place that cannot be checked should count as higher risk is not decided.

## Changing it

A change to the required fields is a new version. The check accepts one version at a time. The code is in [`pipeline/lib/handover.mjs`](../pipeline/lib/handover.mjs).
