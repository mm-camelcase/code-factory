# Policy changes

Every rule change gets a new version and a line here. The version is recorded with every decision the gate makes.

Each entry says what changed and what caused it. Once real runs exist, the cause is a link to the run.

## 0.4.0

- A target repo's settings may hold a new, optional list, `tiers.add_only`. On a path in that list, only a newly added, ordinary text file is low risk. A change to a file that is already there, a deletion, a rename either way, a changed file mode, a link, a submodule or a binary file is high risk, and goes to a person. So does a file the gate has no proof about.
- The list only narrows the low-risk paths. It cannot make a path low risk, and the protected paths still come first. A list the gate cannot read makes nothing low risk.
- The gate reads one new fact for this, `changes_from_base`: what happened to each file, measured against the commit the run started from. On a second try that is the whole change so far, not only the second try's part, so a file the first try added and the second try repairs still counts as new. On a path in the list, a second try that removes or renames a file the first try added goes to a person. The scan and the "no change" rule still look at each try by itself.
- In that fact a file is binary when Git treats it as binary, or when its content holds a NUL byte anywhere. Two entries for one path, or an entry with no path, make the whole fact prove nothing.
- A settings file without the list gets the same answers as under 0.3.0.
- Cause: a review of the first two public runs, both on 27 December 2026 ([first](https://github.com/mm-camelcase/weather-bridge-mcp/issues/13), [second](https://github.com/mm-camelcase/weather-bridge-mcp/issues/15)). The target repo listed `src/test/**` as low risk. One broad pattern like that treats an edit to an existing test the same as a new test. Neither run's answer changes.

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
