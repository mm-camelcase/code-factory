# Policy changes

Every rule change gets a new version and a line here. The version is recorded with every decision the gate makes.

Each entry says what changed and what caused it. Once real runs exist, the cause is a link to the run.

## 0.5.0

- A target repo's settings may hold a new, optional list, `tiers.protected`: paths that always go to a person. A change that touches a name on the list is high risk, whatever `tiers.low` and `tiers.add_only` say. That covers a new file, an edit, a deletion, a rename from the name or to it, a copy from it or onto it, and a changed file mode or type.
- The list adds to the built-in protected paths: the `.github/` and `policy/` folders, the files that steer the agent and the settings file. It cannot take one of them away.
- The answer is the one a higher risk tier already had: "needs a person", with the reason `higher_risk_tier`. So a protected change never gets "would merge" and is never sent back to the agent. A key in the change is still refused first. There is no new answer and no new reason.
- On a second try the list is checked against the whole change since the run began, read from `changes_from_base`, and against that try's own files. With a list, a change is low risk only when that fact is a sound account of the whole change. A missing one makes the change high risk. So do two entries for one path, an entry with no path, and a name that could point outside the place it appears to be in. A list the gate cannot read makes nothing low risk.
- An entry in `changes_from_base` may now say which file a new file was copied from, as `copy_of`. That name is checked against the list too. Git finds a copy by likeness, so this part is a best guess. The pipeline asks Git for copies in a second listing, so on an add-only path a copy still counts as an added file, as under 0.4.0.
- Every answer now carries `protections`: the kinds of protected path the change met. The kinds are `pipeline`, `policy`, `factory_settings` and `agent_instructions` for the built-in paths, and `repo_list` for the repo's own list. It names kinds only, never a path, a pattern or what is in a file. It is for the record, and no rule reads it.
- The built-in paths are checked as before, against each try's own files. The pipeline starts no second try after a first try that touched one.
- A settings file without the list gets the same answers as under 0.4.0.
- Cause: a review of this repo on 27 December 2026 ([issue 15](https://github.com/mm-camelcase/code-factory/issues/15)). Under 0.4.0 a new file on an add-only path is low risk. A new file there can also change which tests are found, or add an exception to an architecture rule. No run has gone through this rule.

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
