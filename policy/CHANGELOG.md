# Policy changes

Every rule change gets a new version and a line here. The version is recorded with every decision the gate makes.

Each entry says what changed and what caused it. Once real runs exist, the cause is a link to the run.

## 0.9.0

- A target repo's settings may hold a new, optional block, `checks.architecture`: a check of the repo's own that the factory runs as a command of its own and the gate can be told to require. The policy does not know what the check checks. It reads two things and keeps them apart: what the settings on the default branch declare, in `settings.checks.architecture` (`required` and `mode`), and what the checks job reported, in a new block of facts, `architecture_check` (`name`, `mode`, `source`, `tested_commit`, `result` and a fixed `reason`).
- Three new rules, for a declaration that is required. They sit together, after the size budget rule of 0.8.0 and before `would_merge`.
- The first gives "needs a person" with a new reason, `architecture_check_not_verified`. The gate gives it when the report is not a pass and not a failure for the commit that is the pull request's head now. That covers no report at all, a report for another commit, a head that could not be read, a result such as `not_run`, `no_result`, `inconclusive` or `conflicting`, and a report under another name, source or mode. It is never sent back to the agent, on the first try or the second: none of these is a failure the agent can fix.
- The second gives "try again" with a new reason, `architecture_check_failed`, when the report is a failure for the head and a try is left. The third gives "needs a person" with the reason `two_tries_used` when no try is left. This is the path a failed check command already takes. When both commands failed, the reason names this check.
- So for a required check the answer "would merge" needs a pass of this check for the head, as well as everything it needed before. A pass of this check is never enough alone: the rules below these three still have to be met, and they are unchanged.
- The order. Every rule above the new ones refuses a change or sends it to a person whatever its checks say, and each keeps its place and its reason: a key in the change, a missing scan result, the agent step, the two hard size limits, no change, a higher risk tier, a number of tries that is not valid and a held size budget. So a change over a held size budget goes to a person for that reason, whatever this check reported, and is not sent back to the agent for it. A change to the settings file, or to a path on the repo's protected list, is a higher risk tier, so it goes to a person before these rules are reached. The new rules come before `would_merge`, so no pass of the check command and no approval is enough alone. They come before the two retry rules, so evidence that is missing, stale, inconclusive or conflicting goes to a person and is not retried.
- The report counts only when it is the one that was asked for: the name `architecture`, the declared mode, that mode's own source, and a `tested_commit` equal to `head_commit`. The policy knows one mode, `dedicated`, and one source for it, `factory_checks_job`. A declaration in any other mode is never met.
- A declaration is required unless it says `required: false`, exactly. A declaration that says so is advisory: no rule reads the result, so it changes no answer in either direction. A failing advisory check does not stop a change, and a passing one never turns a failing check command into a pass.
- A missing fact is not read as good news. Once the declaration is there, in any form, the check is held as required unless it says otherwise exactly, and the report has to be present and exactly right.
- Facts with no declaration come from a repo that declares nothing, or were written before 0.9.0. Nothing is read into them: the three rules are skipped, and they get the same answers as under 0.8.0. A report with no declaration is read by no rule.
- There is no new answer. A settings file without the block gets the same answers as under 0.8.0.
- Cause: a review of the pipeline on 27 December 2026 ([issue 23](https://github.com/mm-camelcase/code-factory/issues/23)). No run caused this. Neither public run's answer changes. These rules have run only in this repo's own tests. No rehearsal and no real run has gone through them.

## 0.8.0

- The gate reads one new block of facts, `size_budget`. The apply job counts the lines added and removed since the run began, for the whole change, and splits them into handwritten production code, tests, documentation, generated code and lockfiles. Which path is which comes from the target repo's settings on its default branch. A path on no list counts as production. The pipeline then reads a band from the production lines: `small` up to 100, `standard` up to 200, `explain` up to 400, `split` up to 800, and `oversize` above that. A repo may set its own four thresholds. The band is worked out when the facts are gathered, from the counts and the settings, so a note cannot claim one.
- By default the block says `mode: "guidance"`. The numbers are shown to the reviewer, and no rule reads them. No answer changes.
- A repo may opt in with `"size_budget": { "mode": "enforce" }` in its settings. Two new reasons then exist, both with the answer "needs a person". `over_size_budget`: the band is `explain`, `split` or `oversize`. `size_budget_not_known`: the band is not one of the five, because the lines could not be counted whole. A count that is not known is never read as a small one. The bands `small` and `standard` go on to the rules below, unchanged.
- The order. The new rule comes after every older rule that sends a change to a person, and all of those are unchanged: a key, a missing scan result, the agent step, the two hard size limits, no change, the risk tier and the try count all answer first. So the budget waives none of them. A protected path still gets `higher_risk_tier`, whatever the size. The new rule comes before "would merge" and before "try again".
- It is never sent back to the agent, on the first try or the second. On a second try the count is of both tries together, so a second try can only add to it or take its own lines out again. A person reads the pull request and decides.
- The budget stops nothing from being written. The change is on a branch, with a pull request, when the gate answers. The two hard limits of 0.7.0 are separate and unchanged, and no setting moves them.
- The risk tier does not read the size. A small change to a protected path is still high risk, and a large change inside the low-risk paths is still low risk.
- A missing fact is not read as good news. Once the block is there, it is held to the budget unless it says `mode: "guidance"`, exactly. A block that cannot be read is not guidance.
- Facts with no `size_budget` block at all were written before 0.8.0. They say nothing about a budget, so the new rule is skipped, and they get the same answers as under 0.7.0. A settings file without the new block gets the same answers as under 0.7.0.
- There is no new answer. There is no way to grant an exception for one commit: nothing in the pipeline can carry the owner's word for a commit today, so none was built.
- Cause: a review of the pipeline on 27 December 2026 ([issue 17](https://github.com/mm-camelcase/code-factory/issues/17)). No run caused this. Neither public run's answer changes. No run and no rehearsal has gone through this rule.

## 0.7.0

- The gate reads one new block of facts, `size`, about how large the change is. The apply job writes it before it writes a branch. It measures two things. One is the bytes of the patch the agent's job handed over, against a transfer ceiling of 500,000 bytes. The other is the whole change since the run began, as the reviewer would be given it, against the reviewer's limit of 60,000 characters. On a second try that is the first try's change and the second try's together.
- One new reason, with the answer "needs a person": `change_not_reviewable_whole`. The gate gives it when the block does not say `within_limits: true`. That covers a patch over the ceiling, on the agent job's count or on the apply job's own; a change over the review limit; a change with a file the reviewer's diff names and does not show, such as a binary file; and a size that could not be measured. The block's `stopped_by` says which, as a fixed word. It is for the record, and no rule reads it.
- Before, a change over the review limit was written to a branch and its checks ran. Only then did the reviewer decline it, and the reason was `no_review`. Nothing bounded the patch one job hands to the next.
- The order. The new rule comes after the three rules above it, which are unchanged: a key in the change is still refused first, a missing scan result still goes to a person first, and so does the agent step. Interrupted work is interrupted whatever its size, and a hand-over that failed its check was never measured. The new rule comes before `no_change`, because a patch that was not handed over leaves no changed files, and that is not a run that changed nothing. It comes before `higher_risk_tier`, because nothing was written and there is no pull request for a person to read.
- It is never sent back to the agent, on the first try or the second. Nothing was written, so a second try has no commit to start from. Nothing the agent could be told makes the task smaller. A person splits the task or does it by hand.
- The apply job writes a branch only for a change it measured and found within both limits. So a change that gets this reason was not written. On a second try the pull request from the first try keeps the commit it had.
- A missing fact is not read as good news. Once the block is there, in any form, it has to say `within_limits: true` exactly. The pipeline works that value out again from the sizes when it gathers the facts, so a note cannot claim it.
- Facts with no `size` block at all were written before 0.7.0. They say nothing about size, so nothing is read into them: the new rule is skipped, and they get the same answers as under 0.6.0. A block that says the change is within the limits changes no answer either.
- There is no new answer and no new setting. A settings file gets the same answers as under 0.6.0.
- Cause: a review of the pipeline on 27 December 2026 ([issue 16](https://github.com/mm-camelcase/code-factory/issues/16)). No run caused this. Neither public run's answer changes. No run has gone through this rule. It answered three times in a rehearsal on 28 December 2026.

## 0.6.0

- A target repo's settings may hold a new, optional list, `tiers.protected`: paths that always go to a person. A change that touches a name on the list is high risk, whatever `tiers.low` and `tiers.add_only` say. That covers a new file, an edit, a deletion, a rename from the name or to it, a copy from it or onto it, and a changed file mode or type.
- The list adds to the built-in protected paths: the `.github/` and `policy/` folders, the files that steer the agent and the settings file. It cannot take one of them away.
- The answer is the one a higher risk tier already had: "needs a person", with the reason `higher_risk_tier`. So a protected change never gets "would merge" and is never sent back to the agent. A key in the change is still refused first. There is no new answer and no new reason.
- On a second try the list is checked against the whole change since the run began, read from `changes_from_base`, and against that try's own files. With a list, a change is low risk only when that fact is a sound account of the whole change. A missing one makes the change high risk. So do two entries for one path, an entry with no path, and a name that could point outside the place it appears to be in. A list the gate cannot read makes nothing low risk.
- An entry in `changes_from_base` may now say which file a new file was copied from, as `copy_of`. That name is checked against the list too. Git finds a copy by likeness, so this part is a best guess. The pipeline asks Git for copies in a second listing, so on an add-only path a copy still counts as an added file, as under 0.4.0.
- Every answer now carries `protections`: the kinds of protected path the change met. The kinds are `pipeline`, `policy`, `factory_settings` and `agent_instructions` for the built-in paths, and `repo_list` for the repo's own list. It names kinds only, never a path, a pattern or what is in a file. It is for the record, and no rule reads it.
- The built-in paths are checked as before, against each try's own files. The pipeline starts no second try after a first try that touched one.
- A settings file without the list gets the same answers as under 0.5.0.
- Cause: a review of this repo on 27 December 2026 ([issue 15](https://github.com/mm-camelcase/code-factory/issues/15)). Since 0.4.0 a new file on an add-only path is low risk. A new file there can also change which tests are found, or add an exception to an architecture rule. No run has gone through this rule.

## 0.5.0

- The gate reads one new block of facts, `agent`, about how the agent step ended. It holds three facts that are kept apart: `job`, how GitHub says the agent's job ended; `hand_over_accepted`, whether the hand-over passed its check; and `finished`, whether the accepted hand-over says the agent run finished.
- Two new reasons, both with the answer "needs a person". `agent_run_interrupted`: the agent's job did not end with `success`, or its accepted hand-over does not say `finished: true`. `hand_over_not_accepted`: the job ended normally, and the hand-over did not pass its check or no check is on record. Before, both got the reason `no_change`, or went on to the checks and the review as if the run had finished.
- For a new run, `no_change` now means one thing: the run finished, its hand-over was accepted, and no change was applied.
- Neither new reason is sent back to the agent, on the first try or the second. The evidence is incomplete, and a second try would spend more without supplying it.
- A missing fact is not read as a finished run. Once the block is there, each of the three facts has to be present and exactly right. The job comes first: work from a job that did not end normally is interrupted work, whatever its hand-over says.
- The two rules above the new one are unchanged. A key in the change is still refused, and a missing scan result still goes to a person with the reason `scan_result_missing`. Both come before the new rule.
- Facts with no `agent` block at all were written before 0.5.0. They say nothing about how the agent step ended, so nothing is read into them: the new rule is skipped, and they get the same answers as under 0.4.0. From 0.5.0 the pipeline writes the block on every run, even when it is empty, so a new run cannot take this path by leaving a fact out.
- Cause: a review of the pipeline on 27 December 2026 ([issue 9](https://github.com/mm-camelcase/code-factory/issues/9)). The hand-over check accepted a result file that said `finished: false`, and the gate was never told. No run caused this. Neither public run's answer changes.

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
