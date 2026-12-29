# Where each design choice comes from

Every design choice in this repo has a public source. If no public source describes a feature, it is left out.

The sources were read on 25 December 2026. Quotes are short and exact. Where a source only partly supports a choice, that is said.

## The agent cannot write to the repo. A separate job does.

- GitHub Agentic Workflows: the agent "can only stage its updates through the safe outputs MCP server." ([GitHub blog](https://github.blog/security/vulnerability-research/under-the-hood-security-architecture-of-github-agentic-workflows/))
- The same project's reference labels the agent job "(Read-only permissions)" and says the output jobs do "Scoped writes". ([threat detection reference](https://github.github.com/gh-aw/reference/threat-detection/))
- Partial support: these sources describe the split. They do not describe this repo's exact jobs.

## The agent's output is scanned before anything is written

- "analyze agent output and code changes for potential security issues before they are applied." ([threat detection reference](https://github.github.com/gh-aw/reference/threat-detection/))
- The scanner is [gitleaks](https://github.com/gitleaks/gitleaks), fetched at a fixed version and checked against a fixed checksum. The apply job's scan reads the lines the change adds.
- The agent job scans too, before it uploads anything, because other people can read an upload. "People who are signed into GitHub and have read access to a repository can download workflow artifacts." ([GitHub Docs, downloading workflow artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts))
- The uploaded hand-over is kept for one day, the shortest the upload step allows. "Minimum 1 day." ([actions/upload-artifact, README](https://github.com/actions/upload-artifact/blob/v7.0.2/README.md))
- A change cannot configure the scanner that scans it. The scanner's own help says where it looks: for settings in "(target path)/.gitleaks.toml", and for an ignore file at a "path to .gitleaksignore file or folder containing one", which is the folder it starts in unless told otherwise. One option makes it "ignore gitleaks:allow comments". ([gitleaks 8.30.1, README](https://github.com/gitleaks/gitleaks/blob/v8.30.1/README.md)) So both scans start the scanner in an empty folder with an empty environment and with that option. Tried with the pinned scanner on 27 December 2026: a settings file, an ignore file and an allow comment each hid a made-up key from a scan started in the repo folder. None did from an empty folder. A change can also tell Git to treat one of its files as binary, and Git then leaves that file's lines out of a diff. So the lines for the scan are collected with the option that makes Git "Treat all files as text." ([git-diff documentation](https://git-scm.com/docs/git-diff))
- This project's own choices, with no public source: no result from the scanner is never read as a clean result; when a key is found, only fields with a fixed form are uploaded; a patch that holds a binary file is not handed over; and the result file's text is scanned with its line breaks restored, because the pinned scanner missed a made-up key that followed a line break written as `\n`.

## The agent gets file tools only, and no tool that reaches the network

- "By default, the agent runs with network access turned off." ([Codex approvals and security](https://developers.openai.com/codex/agent-approvals-security))
- "GitHub restricts Copilot cloud agent's access to the internet." ([Copilot risks and mitigations](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations))
- How it is done here: Claude Code's restricted mode "removes the built-in tools that run commands or code". (the `--help` text of Claude Code 2.1.352, the version the pipeline pins)
- Partial support: the sources restrict the network itself. This repo only takes the tools away. The machine the agent runs on is not firewalled, and that is listed as not done.

## A fresh machine for each run

- "Agents should have clean environments and working directories." ([Stripe, Minions part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2))
- "each GitHub-hosted runner is a new virtual machine (VM) hosted by GitHub." ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners))

## A person starts every run

- "Only users with write access to the repository can trigger Copilot cloud agent to work." ([Copilot risks and mitigations](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations))
- This repo is stricter: only the owner starts a run.
- "agents must have well-defined human controllers, their powers must be carefully limited, and their actions and planning must be observable." ([Google, an approach for secure AI agents](https://research.google/pubs/an-introduction-to-googles-approach-for-secure-ai-agents/))

## No step holds every power

- "agents must satisfy no more than two of the following three properties within a session to avoid the highest impact consequences of prompt injection." The three are untrustworthy inputs, access to sensitive systems or private data, and the power to change state or communicate externally. ([Meta, Agents Rule of Two](https://ai.meta.com/blog/practical-ai-agent-security/))

## The author never marks its own work

- The problem: "the same class of technology that writes the code also decides whether the code works." ([Stanford CodeX](https://law.stanford.edu/2026/02/08/built-by-agents-tested-by-agents-trusted-by-whom/))
- The evidence: "One such bias is self-preference, where an LLM evaluator scores its own outputs higher than others'". ([Panickssery, Bowman and Feng, 2024](https://arxiv.org/abs/2404.13076))
- A separate reviewer is established practice: the Codex desktop app "sends eligible requests to a separate AI reviewer." ([Codex approvals and security](https://developers.openai.com/codex/agent-approvals-security))
- Indirect support: none of these sources describes a reviewer from a different vendor in those words. That choice follows from the two sources above.

## A review counts only for the exact commit it saw

- "The merge function records the exact SHA it validated". ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))
- Why it matters: "GitHub can continue to count Claude's approving review after a new push". ([Claude Approvals setup](https://code.claude.com/docs/en/approvals-setup))

## Code decides, not a model

- "those particular nodes don't invoke an LLM at all—they just run code." ([Stripe, Minions part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2))
- "the repository enforces deterministic, risk-aware checks before merge." ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))
- "every handoff between them passes through a gate the operating model defines." ([LaunchDarkly](https://launchdarkly.com/blog/build-a-software-factory-small-enough-to-understand/))

## The policy is a file in the repo, and changing it is the strictest case

- "a file in your repository that can set how many people have to approve a change to a path". ([Claude Approvals](https://code.claude.com/docs/en/approvals))
- "Both policies require two people on a change under `.claude/`, which includes the policy file." ([Claude Approvals setup](https://code.claude.com/docs/en/approvals-setup))
- This repo applies the same idea to the files that steer the agent: `.claude/`, `AGENTS.md` and `CLAUDE.md`. A change to any of them goes to a person.
- The engine and its test runner are Open Policy Agent. ([policy testing](https://www.openpolicyagent.org/docs/policy-testing))

## Risk depends on which files a change touches

- "Classifies changed files against riskTierRules (highest tier wins)". ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))
- On some paths only a new file is low risk. "The Ratchet gate blocks incoming code if an existing passing test regresses." ([Google Cloud Blog, designing better loops](https://cloud.google.com/blog/topics/developers-practitioners/designing-better-loops-how-to-build-reliable-guardrails-for-multi-agent-coding)) Anthropic gives its agent the instruction "It is unacceptable to remove or edit tests because this could lead to missing or buggy functionality." ([Anthropic, effective harnesses for long-running agents](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents)) There it is an instruction in a prompt. Here it is a rule in the gate.
- Git says what happened to each file. "Select only files that are Added (A), Copied (C), Deleted (D), Modified (M), Renamed (R)" ([git-diff documentation](https://git-scm.com/docs/git-diff))
- How it is done here: a target repo may list `tiers.add_only`. On those paths a file is low risk only when Git shows it as added, as an ordinary file that cannot be run, and as text, measured against the commit the run started from. The list only narrows the low-risk paths.
- This project's own choices, with no public source: a second try is judged on the whole change since the run began; a file also counts as binary when its content holds a NUL byte anywhere, because a change can tell Git to call a file text; both ends of a rename count as not new; and a fact the gate cannot rely on proves nothing.
- Some paths always go to a person, even when the file is new. The Anthropic instruction quoted above is about tests that are already there. Here the same idea covers the files that decide which tests run and what they check, because a new file can do that too.
- A list of such paths, kept in the repo, is established practice. "People with admin or owner permissions can require that pull requests have to be approved by code owners before they can be merged." ([GitHub Docs, about code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)) The same page says the list has to guard itself: "To protect a repository fully against unauthorized changes, you also need to define an owner for the CODEOWNERS file itself." It also says how its paths are matched: "CODEOWNERS paths are case sensitive, because GitHub uses a case sensitive file system."
- How it is done here: a target repo may list `tiers.protected`. A name on that list is never low risk, whatever the other two lists say. The list sits in the settings file, which is itself a protected path, and the gate reads it from the default branch, never from the change. Matching is by exact letters, as in the page above.
- A copy is checked under both names. Git's own option for that "makes the command inspect unmodified files as candidates for the source of copy", and it finds a copy by likeness: "The default similarity index is 50%." The same text warns: "This is a very expensive operation for large projects, so use it with caution." ([git-diff documentation](https://git-scm.com/docs/git-diff))
- Partial support: the code owners page is about who must approve before a merge. The list here only decides what the gate says, and an approval at merge time stays a setting of the repo. The code owners page and the git-diff text were read for these lines on 27 December 2026.
- This project's own choices for the protected list, with no public source: with a list, a change is low risk only when the gate has a sound account of the whole change since the run began; the answer names the kind of protection and never a path; and an empty file is not counted as a copy of another empty file.

## A missing fact is never read as good news

- Fail-safe defaults: "Base access decisions on permission rather than exclusion." ([Saltzer and Schroeder, 1975](https://web.mit.edu/Saltzer/www/publications/protection/Basic.html))

## Interrupted work is not an empty change

- Missing evidence is kept apart from a real verdict. Of its replay script, an OpenAI Cookbook guide says: "It exits successfully when a recorded answer fails an assertion." And then: "It rejects execution errors, duplicate evaluation IDs, and incomplete rubric grades." ([OpenAI Cookbook, replay an agent evaluation](https://developers.openai.com/cookbook/examples/agents_sdk/agent_improvement/readme))
- Partial support: the source is about evaluation reports, not about a hand-over between jobs. It tells a failed answer from a report that cannot be trusted. Applying that to the agent step's hand-over is this project's own choice.
- How it is done here: three facts are kept apart. They are how the agent's job ended, whether its hand-over passed the check, and whether the hand-over says the run finished. The gate has a reason for each kind of stop: `agent_run_interrupted`, `hand_over_not_accepted` and `no_change`.
- This project's own choices, with no public source: the job's result comes before the hand-over's own word; neither stop is sent back to the agent; work that is not complete is never written, and an accepted hand-over is still scanned; facts written before policy 0.5.0 are read as saying nothing about how the agent step ended; and the record names the stage and the reason a run ended at, apart from the gate's last answer.

## A change is held to a size before a branch is written

- "Limits git patch size for PR operations" ([GitHub Agentic Workflows, safe outputs reference](https://github.github.com/gh-aw/reference/safe-outputs/))
- How it is done here: the bytes of the patch are counted on the agent's machine before the upload, and again in the apply job before the patch is applied. The apply job then measures the whole change since the run began, as the reviewer would be given it, before it writes a branch. The details are in [`docs/hand-over.md`](hand-over.md#the-size-limits).
- Partial support: the source supports a limit on the size of a patch. It gives none of this repo's numbers, and it does not describe a second limit on what a reviewer is given.
- This project's own choices, with no public source: the ceiling of 500,000 bytes and the reasoning behind it; the review limit of 60,000 characters, which was already the reviewer's own; counting characters the way the reviewer's program counts them; measuring a second try together with the first; treating a file the diff does not show as a change that cannot be reviewed whole; never cutting a diff short; one reason for all of these, which goes to a person and is never sent back to the agent; and no setting for either limit.

## One purpose for each change, and a size budget a repo can hold

- "one feature at a time" ([Anthropic, Effective harnesses for long-running agents](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents))
- "the right size for a CL is one self-contained change." ([Google Engineering Practices, Small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html))
- How it is done here: the agent is asked for one change with one purpose, the tests that prove it, and a plan to split a task that is too large. The apply job counts the lines changed since the run began and splits them by category of file. The gate's comment shows the reviewer the total, the split and a band. A repo may ask for the budget to be held, and then a change above the second band goes to a person. The details are in [`docs/hand-over.md`](hand-over.md#the-size-budget).
- Partial support: the sources support one self-contained change at a time. The line bands are local starting values.
- Both quotes were checked word for word against their pages on 27 December 2026.
- This project's own choices, with no public source: the five bands and their four thresholds; counting lines added plus lines removed; counting a renamed file in full; counting both tries together; the five categories, with a path on no list, or on two, counted as production; reading a count that is not known as not small; guidance by default; holding the budget from the third band up, with one answer and two reasons; never sending such a change back to the agent; writing the change to a pull request in every band; and no exception for one commit.

## Two tries, then a person

- "After the second push and CI run, we send the branch back to its human operator for manual scrutiny." ([Stripe, Minions part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2))

## A new start is skipped while earlier work is open

- "Orchestrator has reserved the issue to prevent duplicate dispatch." ([OpenAI, Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/))
- Partial support: Symphony reserves an issue before it sends work out. This repo reserves nothing. It looks for work that is already there: an open pull request that an earlier run opened for the same issue. Holding a later start back while an earlier one is still running is left to the calling workflow, which does it with one `concurrency` group for each issue.
- How it is done here: before the first try, the task step lists the open pull requests into the default branch, and a plain function decides from that list. No try runs unless it finds none. The function is `pipeline/lib/duplicate.mjs`.
- This project's own choices, with no public source: a pull request counts only on what is read from it, which is its state, its base, its branch, the repo that branch is in and the account that opened it, and never on its title or a label; a list that cannot be read stops the run, and is never read as an empty list; a pull request that fits in every way except who opened it also stops the run, for a person; the earlier pull request is never changed; a pull request the same run opened never stops that run; and a stopped start leaves a comment and no run record.
- The quote was checked word for word against its page on 27 December 2026. The page was not read in full.

## Practice mode before the gate may act

- In observe mode "the check shows what your policy would decide". ([Claude Approvals](https://code.claude.com/docs/en/approvals))
- "Enforce the policy once the Claude Approvals check titles that you see in observe mode match what your reviewers decide." ([Claude Approvals setup](https://code.claude.com/docs/en/approvals-setup))

## A person merges

- The agent "cannot approve or merge a pull request." ([Copilot risks and mitigations](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations))
- "a human clicks merge, which is the approval gate." ([LaunchDarkly](https://launchdarkly.com/blog/build-a-software-factory-small-enough-to-understand/))

## A record for every run

- "Every evidence artifact records the capture timestamp, collector type, pass/fail status". ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))
- The record keeps the facts the gate read, next to its answer, so the same facts can be put through the policy again. "Each event includes the policy that was queried, the input to the query, bundle metadata, and other information that enables auditing and offline debugging of policy decisions." ([Open Policy Agent, decision logs](https://www.openpolicyagent.org/docs/management-decision-logs))
- How it is done here: `factory/runs.json` holds each public run's facts, copied from its record, and the build replays them. The pipeline does not use OPA's own decision log.

## A spending cap on every run

- "To limit each run of a custom classifier, set its `budget` key." ([Claude Approvals setup](https://code.claude.com/docs/en/approvals-setup))
- How it is done here: the agent runs with `--max-budget-usd`, the "Maximum dollar amount to spend on API calls". (the `--help` text of Claude Code 2.1.352)
- The pipeline also caps the number of steps with `--max-turns`. The pinned version accepts that flag, but its help text does not list it, so no quote is given.
- The time limit is the job timeout that GitHub Actions provides.

## The reviewer answers in a fixed form

- With a strict schema "the model will always follow the exact schema defined in the `schema` field." ([OpenAI API reference, Responses](https://developers.openai.com/api/reference/resources/responses/methods/retrieve))
- The reviewer is one API call with no tools. An answer that does not fit the form counts as no verdict, and no verdict goes to a person.
- An answer can fit the form and still disagree with itself. "Structured Outputs can still contain mistakes." ([OpenAI, structured model outputs](https://developers.openai.com/api/docs/guides/structured-outputs))
- How it is done here: an approval must have a summary and an empty list of problems. A change request must have a summary and at least one problem that names a file and says what is wrong. Anything else counts as no verdict, with a reason from a fixed list. Nothing the reviewer wrote is copied into that reason. These rules are this project's own choice.
- When the reviewer's API refuses the call, the record keeps the status and the API's short code, never its message. "Check `error.code` even if the SDK raises a rate limit exception. The API also returns `429` for billing errors." ([OpenAI, rate limits guide](https://developers.openai.com/api/docs/guides/rate-limits))

## A failure becomes a rule

- "When the agent struggles, we treat it as a signal: identify what is missing." ([OpenAI, harness engineering](https://openai.com/index/harness-engineering/))
- "Every production regression must produce a test case:" ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))
- The first case here is policy 0.3.0. The first run with real models got no review, and the gate's reason said nothing about why. The rule `no_review` and its tests came from that run.

## A short map file for agents

- "give Codex a map, not a 1,000-page instruction manual." ([OpenAI, harness engineering](https://openai.com/index/harness-engineering/))
- A rule in the map that must hold is a test, not a sentence. "we enforce these rules with custom linters and structural tests" (same post)
- How it is done here: one test, `pipeline/test/layering.test.mjs`, fails when a file under `pipeline/lib/` imports from `pipeline/bin/`. It is two regular expressions, not a parser, and it lists what it does not cover. The other directions in `AGENTS.md` are not checked by a test.

## An architecture section in the repo guide

- The guide stays short and points to the rule: a short `AGENTS.md` "serves primarily as a map, with pointers to deeper sources of truth elsewhere." ([OpenAI, harness engineering](https://openai.com/index/harness-engineering/))
- A failure says how to fix it: "we write the error messages to inject remediation instructions into agent context." (same post)
- Both quotes were read on 27 December 2026.
- How it is done here: [`architecture-section.md`](architecture-section.md) is a short section that a repo's owner may copy into the repo's own guide and fill in. It asks for each rule to be marked as checked or as written down only. The two examples are this repo's `pipeline/` folder and `weather-bridge-mcp`.
- Partial support: the post describes one team's own repo, with a fixed set of layers. It does not describe a section for other repos to copy. The factory does not read the section, run it or enforce it.
- This project's own choices, with no public source: the six fields, and the word "unconfigured" for a rule that no check runs.

## A repo can require its own architecture check

- The layer rules are checked by a machine, not left to a reader: "strictly validated dependency directions". ([OpenAI, harness engineering](https://openai.com/index/harness-engineering/))
- Each step of a job writes its outputs to a file of its own: "The path to this file is unique to the current step and changes for each step in a job." ([GitHub, variables reference](https://docs.github.com/en/actions/reference/workflows-and-actions/variables))
- Both quotes were checked word for word against their pages: the first on 27 December 2026, the second on 28 December 2026. The pages were not read in full.
- How it is done here: a repo names one command under `checks.architecture` in its settings file and says whether it is required. The checks job runs it on the commit under test, before the check command. For a required check the gate gives "would merge" only when the job reported a pass for the pull request's head. The factory verifies that the named command ran and how it ended. Each repo defines which dependencies it permits and how it finds a break. See [`architecture-check.md`](architecture-check.md).
- Partial support: the post describes one team's own repo, where the team wrote the rules and the checks. It does not describe a gate that requires a check another repo names, and it says nothing about evidence that a check ran. GitHub's page says each step has an output file of its own. It does not say when the runner reads that file, and it says nothing about holding a second account against it.
- This project's own choices, with no public source: the settings are read from the default branch only; the result is taken from two accounts that must agree, the step's own output and a result file; an exit status above 125 is recorded as inconclusive; only a verified failure is sent back to the agent, and missing, stale, inconclusive or conflicting evidence goes to a person; a declaration that does not say `required: false` exactly is held as required; and a result for a named suite inside the check command is not accepted, because that command runs code from the change.

## Designed to be installed in other repos, at a pinned version

- A reusable workflow is called from another repo by reference: "{ref} can be a SHA, a release tag, or a branch name." ([GitHub, reuse workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows))
- Keys are not shared by default: "The caller workflow must still pass the secret." (same page)
- The pipeline's jobs run in the target repo, so they fetch the factory's own files with a self reference: "`$/` always resolves against the repository of the file it appears in, not the repository that called it." ([GitHub, workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax))
- Seen in the rehearsals: each run lists the factory's two workflow files at the one commit the target's reference pointed to.
- This repo is public, so another repo can call it: "A reusable workflow can be used by another workflow if any of the following is true:" and one of them is "The called workflow is stored in a public repository, and your organization allows you to use public reusable workflows." ([GitHub, reusing workflow configurations](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations))
- Before 26 December 2026 this repo was private, and the practice repo could call it for this reason: "Actions and reusable workflows in your private repositories can be shared with other private repositories owned by the same user or organization." ([GitHub, Actions settings for a repository](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository))

## Known pitfall: pushes made with the default token start no workflows

- "events triggered by the GITHUB_TOKEN will not create a new workflow run, with the following exceptions." ([GitHub, GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token))
- So the factory runs the target repo's check command itself, in a job with a read-only token and no keys.
- Installing needs one setting, because "when you create a new repository in your personal account, workflows are not allowed to create or approve pull requests." ([GitHub, Actions settings for a repository](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository))

## The gate's comment says which check ran and which commit it covered

- A result is shown with the evidence of what ran. Codex "provides verifiable evidence of its actions through citations of terminal logs and test outputs". ([OpenAI, introducing Codex](https://openai.com/index/introducing-codex/))
- The factory's check command is not the target repo's own CI, and the two can differ. When a workflow opens or updates a pull request with its own token, "the resulting `pull_request` event creates workflow runs in an approval-required state." The pull request shows a banner, and "a user with write access to the repository can start the runs by selecting Approve workflows to run." ([GitHub, triggering a workflow](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow))
- Seen on the second public run, on 27 December 2026: the factory's check command passed, and GitHub's API gave the repo's own CI run on the same pull request the conclusion `action_required`. ([the CI run](https://github.com/mm-camelcase/weather-bridge-mcp/actions/runs/52105599938))
- How it is done here: the checks job notes the commit it checked out before the check command runs. The gate shows that commit next to the pull request's head, which it reads from GitHub when it decides, and puts a date and a time on its answer. Its comment links to the pull request's checks page. The gate never reads the repo's own CI. The record keeps the same for each try under `check_evidence`, with one entry for each check. There is one check, and a second for a repo that declares an architecture check.
- Partial support: the OpenAI source is about evidence of what an agent did. It does not describe this comment or this record.
- This project's own choices, with no public source: a commit that is not a full commit id is shown as unknown; a missing result file is never a pass, and reads "no result", or "not run" when GitHub says the job was skipped; a record without the new fields reads as unknown; and no rule reads the tested commit.
- Both pages were read on 27 December 2026, for exact wording, not in full.

## Each try says where the repo's architecture check stands

- A report of what ran does not show what never ran: "A report alone cannot tell you which tests are missing." ([OpenAI, replay an agent evaluation](https://developers.openai.com/cookbook/examples/agents_sdk/agent_improvement/readme))
- A job that did not run can still look like a good result: "A job that is skipped will report its status as "Success"." ([GitHub, job conditions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions))
- Both quotes were checked word for word against their pages on 27 December 2026. The pages were not read in full.
- How it is done here: the gate holds what a repo's settings declare against what the checks job reported, and writes down one state for each try: unconfigured, configured with no result, inconclusive, stale, failed or verified passed. The gate's comment and the closing comment show it in one row, and the record keeps the same fields. A good result is never taken from the check command or from the repo's guide. The metrics reader counts the states, and keeps how many repos declare a check apart from how often a check that ran gave a good result. See [`architecture-check.md`](architecture-check.md#where-the-check-stands).
- Partial support: the OpenAI page is about checking a report of test results against the original list of tests. It does not describe a comment on a pull request, a run record or these states. GitHub's page is about a job that a condition skipped. It says nothing about a check a repo declares, or about a result for an older commit.
- This project's own choices, with no public source: the six states, a seventh for evidence that does not say, and their names; a pass or a failure counts only for the declared mode and for the commit that is the pull request's head, as the gate's rules count it; a record from before version 12 reads as unknown and nothing is worked out for it from older fields; a status that is read back counts only when the check's own entry in the same evidence agrees; the evidence link is the page of the factory's run, built from the runner's own values; the link for a repo that declares nothing is fixed, to the section a repo can copy into its guide; adoption is counted by run and results by try; and the two older architecture rows of a comment are kept beside the new one.

## The pipeline does not depend on where the agent ran

- The hand-over is a patch, and the judge applies it for itself: "SWE-bench evaluates models by applying their generated patches to real-world repositories and running the repository's tests". ([SWE-bench, evaluation guide](https://swebench.com/SWE-bench/guides/evaluation/))
- One agent, several places to run it: "A sandbox is the environment where OpenHands runs commands, edits files, and starts servers while working on your task." The same page lists a Docker sandbox, a remote sandbox, and a process sandbox it calls "(unsafe, but fast)". ([OpenHands, sandboxes](https://docs.openhands.dev/openhands/usage/sandboxes/overview))
- The promises belong to the place: "Self-hosted runners for GitHub do not have guarantees around running in ephemeral clean virtual machines". ([GitHub, secure use reference](https://docs.github.com/en/actions/reference/security/secure-use))
- A warning for a later place: "self-hosted runners should almost never be used for public repositories on GitHub". (same page)
- Partial support: these sources show the parts. None describes this repo's contract, and only one place is built here.

## Rehearsals

- A rehearsal runs the pipeline with fixture files in place of the two models. It is a test of the pipeline, not a design choice taken from a source, and no source is claimed for it.
- It exists so the scan, the checks, the gate and the record can be shown to work before a model is called.

## Measuring the runs

- A try and its outcome are counted apart. "Each attempt at a task is a trial." ([Anthropic, demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents))
- Speed is never shown without what went wrong. Delivery measures come as "metrics that show the throughput of software changes, and metrics that show instability of software changes." ([DORA, software delivery performance metrics](https://dora.dev/guides/dora-metrics/))
- A mutation score keeps three kinds apart: killed, survived and not covered. "Killed means a test caught the mutation successfully." ([Pitest, basic concepts](https://pitest.org/quickstart/basic_concepts/))
- This project's own choices, with no public source: a missing input makes a row unavailable, and nothing is estimated; the cutoff is a required argument, so the same inputs always give the same scorecard; a recorded answer is replayed only under its own policy version; silence after a merge is not a clean follow-up; a total cost needs every part, and a zero has to be stated; the follow-up window is 30 days, as a starting point.
- How it is done here: an offline reader, `pipeline/lib/metrics.mjs`, described in [`metrics.md`](metrics.md). It reads record files and writes a scorecard. It never feeds the gate.

## Usage is kept for each role and each try

- "latency, token usage, cost per task, and error rates" ([Anthropic, demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents))
- Partial support: the quote names four things. This repo keeps part of two of them: token usage for the reviewer, and a reported spend for the author. It keeps no latency for either role and no cost for a task. The source does not describe this repo's record.
- How it is done here: the review step writes down the token counts the reviewer's API reported, and from record version 7 the record keeps them with each try. The author's command line reports its own spend, its models and its stop reason. The reader shows them try by try, with how each run ended, under "Model usage" and "How the runs ended" in [`metrics.md`](metrics.md).
- This project's own choices, with no public source: a token count is never turned into a cost; the author's reported spend is never shown as the cost of delivery; a value that is not known stays not known and is never a zero; a total that leaves something out is marked as partial; a stop at a limit counts only when the agent's own result names it, so a timeout is never confirmed; a try that left no agent result is still counted as an author try; a recommendation, a later merge, a changed commit and an owner's assessment are kept as separate observations.

## The gate is tested with changes it should let through and changes it should stop

- Both directions: "Test both the cases where a behavior should occur and where it shouldn't." ([Anthropic, demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents))
- The right answer comes from outside the thing that is judged: "A script verifies the final state of the environment." ([Google Developers Blog, evaluating sandbox agents with Harbor on Gemini platform](https://developers.googleblog.com/evaluating-sandbox-agents-with-harbor-on-gemini-platform/))
- How it is done here: one test file, `pipeline/test/acceptance.test.mjs`, with its fixtures in [`pipeline/test/fixtures/acceptance/`](../pipeline/test/fixtures/acceptance/README.md). Made-up changes go through the pipeline's own entry points to the real policy, with fixed files in place of the two models, the scanner and GitHub. Some of the changes are valid and some are not. A separate check looks at the repo each change leaves behind, and nothing it finds reaches the gate. The suite also asks stand-in gates that always give one answer, and fails if one of them would pass.
- Partial support: both sources are about judging the work of an AI agent. Here the two ideas are applied to the gate's code, with fixed inputs. Neither source describes this suite, and the suite does not judge a live model.
- This project's own choices, with no public source: fixed files in place of both models; one deliberately wrong behaviour as the measure of whether a test can fail; a difference between the gate's answer and the right answer is kept as a named known gap, and the gate is not changed to hide it; fixture results are counted apart from real runs.
- Both quotes were checked word for word on 27 December 2026.

## Free text is screened before it leaves a job, and the record keeps facts

- What a model or a tool wrote can hold what should not be copied: "Certain spans may capture potentially sensitive data." ([OpenAI, sensitive data in traces](https://openai.github.io/openai-agents-python/tracing/#sensitive-data))
- A job's log is not a safe place for it: "automatic redaction is not guaranteed." ([GitHub, secure use reference](https://docs.github.com/en/actions/reference/security/secure-use))
- A record of decisions can be reduced before it is kept: "removed or modified before decision logs are uploaded" ([Open Policy Agent, decision logs](https://www.openpolicyagent.org/docs/management-decision-logs))
- Partial support: the first source is about traces of model and tool calls, the second about a job's log, the third about a policy engine's decision logs. Together they support keeping less and screening before data leaves a job. None describes this repo's screens, its block form or its allowlist.
- How it is done here: the agent's summary, the reviewer's words and the end of a failed check's output are each screened by the pinned scanner, on the machine that holds them, before they are stored, shown or given to a second try. The check command's output is no longer printed in the job's log. The output of a repo's own architecture check command follows the same rule, with a screen of its own in the same job. From record version 10 the record is built through one allowlist and keeps no free text. The facts the gate read stay whole, so a decision can still be replayed. The rule, and every place each kind of text goes, is in [`free-text.md`](free-text.md).
- This project's own choices, with no public source: no result from the scanner is never read as a clean result; a later job takes text only from a block that says `kept`; text that is left out or cut is always marked; a second try is given the end of the output and not its start; a record inside a comment is shown whole or not at all; a word is copied into the record only when it fits one of the metrics reader's shapes; the task text is not screened; the architecture output is screened after both commands have run, and its screen first takes out a block it did not write; when both commands failed, the second try is given half the room for each output.
- The three quotes were checked word for word against their pages on 27 December 2026. The pages were not read in full.

## A test the author asks for runs on its own machine, before anything is published

- The work is tried out apart from where it is published: "a separate, isolated environment" ([OpenAI, introducing Codex](https://openai.com/index/introducing-codex/))
- A job holds what it needs and no more: "the credentials being used within workflows have the least privileges required." ([GitHub, secure use reference](https://docs.github.com/en/actions/reference/security/secure-use))
- A limit on the network is a thing of its own, and this job does not have one: "Network isolation, which ensures that Claude can only connect to approved servers." ([Anthropic, sandboxing](https://www.anthropic.com/research/claude-code-sandboxing))
- Partial support: the first source describes an agent that works in an environment of its own, where it can run tests itself. Here the author runs nothing. The factory runs one fixed command, once, after the author has finished. The second source is about a workflow's credentials in general. The third describes a limit that this job does not have, and is quoted to say what is not claimed: the test job runs on a GitHub-hosted machine whose network is open, and a fixed command name limits no connection. What GitHub's pages say about these machines is in [`author-isolation.md`](author-isolation.md). None of the three describes this repo's jobs.
- How it is done here: a repo switches it on in its settings file, on the default branch. The author asks with one line at the end of its summary, and one name, `check`, stands for the repo's check command as the default branch has it. The apply job checks and measures the change as before, and then writes nothing. A job of its own builds the same candidate, holds it to the tree the apply job measured, and runs the command with a read-only token, no key, no secret, no stored checkout credentials, no cache and a time limit. Only after a pass does a third job publish, and only that tree. The checks job, the reviewer and the gate then judge the published commit as before. After a failure nothing is published, and the next try is given the end of the output, screened by the rule in [`free-text.md`](free-text.md). The rule in words is in [`author-tests.md`](author-tests.md).
- This project's own choices, with no public source: the request as a line of the author's summary, read by the pipeline's own program; one name, and a refusal for every other form, by a fixed word that never repeats what was asked; off unless the settings file says otherwise; the candidate built three times from one stored hand-over and held to one tree each time; a limit of 900 seconds, and reading exit codes 124 and 137 as that limit; a pass that publishes and proves nothing, so that no rule reads it as a passing check; a failed test that uses one of the run's two tries; a second try that starts from the commit the run started from, with the first try's change put back and held to the tested tree; anything but an ordinary failure goes to a person; the new rules placed before the architecture rules; a second copy of the write step, in a job of its own, held to the first by a test.
- The three quotes were checked word for word against their pages on 27 December 2026. The pages were not read in full.

## Later: keys out of the agent's reach

- "sensitive credentials (such as git credentials or signing keys) are never inside the sandbox with Claude Code." ([Anthropic, sandboxing](https://www.anthropic.com/engineering/claude-code-sandboxing))

## Notes on the reading

- The first reading was for the design. The lines about how the pipeline does each thing were added the same day, while it was built.
- The workflow syntax page, the Actions settings page and the OpenAI reference were read for exact wording, not in full.
- The SWE-bench, OpenHands and GitHub secure use pages were read for exact wording, not in full. The OpenHands page carried a banner saying it is older documentation.
- Two addresses redirected when read: the GitHub blog post, and the Codex page, which now sits at `learn.chatgpt.com/docs/agent-approvals-security`.
- The threat detection reference was read in full only for its first part.
- The Google source is an abstract. The paper behind it was not read.
- One source in the first reading list, a vendor post about a software factory, redirected to an unrelated page. It was not read and nothing here depends on it.
- The OpenAI Cookbook page was read on 27 December 2026, for exact wording, not in full.
- The quote under "Usage is kept for each role and each try" was checked word for word against its page on 27 December 2026.
- The safe outputs reference was checked on 27 December 2026, for the exact wording of the one line quoted from it. It was not read in full.
