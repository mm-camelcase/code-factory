# Policy changes

Every rule change gets a new version and a line here. The version is recorded with every decision the gate makes.

Each entry says what changed and what caused it. Once real runs exist, the cause is a link to the run.

## 0.3.0

- A change that passed its checks but got no review now gets "needs a person" with the reason `no_review`. Before, it got the same answer with the reason `no_rule_matched`, which said nothing about the cause.
- It is not sent back to the agent. A reviewer that does not answer is not the author's fault, and a second try would spend more without fixing it.
- Cause: the first run with real models, on 26 December 2026 in a private practice repo. The reviewer's API refused the call, so there was no verdict. The run is not public.

## 0.2.0

- A run that proposes no change now gets "needs a person" with the reason `no_change`. Before, it got the same answer with the reason `higher_risk_tier`, which was misleading.
- Files that steer the coding agent are now always high risk: the `.claude/` folder, and `AGENTS.md` and `CLAUDE.md` at any depth.
- Cause: building the pipeline. An agent run can end with nothing to apply. A second try starts from the first try's files, so a change to these files could alter how the next agent run behaves. No run has happened yet.

## 0.1.0

- First policy. Seven situations, each with a test. See the table in the README.
- Cause: the design brief. No run has happened yet.
