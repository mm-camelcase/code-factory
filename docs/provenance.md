# Where each design choice comes from

Every design choice in this repo has a public source. If no public source describes a feature, it is left out.

The sources were read on 25 December 2026. Quotes are short and exact. Where a source only partly supports a choice, that is said.

## The agent cannot write to the repo. A separate job does.

- GitHub Agentic Workflows: the agent "can only stage its updates through the safe outputs MCP server." ([GitHub blog](https://github.blog/security/vulnerability-research/under-the-hood-security-architecture-of-github-agentic-workflows/))
- The same project's reference labels the agent job "(Read-only permissions)" and says the output jobs do "Scoped writes". ([threat detection reference](https://github.github.com/gh-aw/reference/threat-detection/))
- Partial support: these sources describe the split. They do not describe this repo's exact jobs.

## The agent's output is scanned before anything is written

- "analyze agent output and code changes for potential security issues before they are applied." ([threat detection reference](https://github.github.com/gh-aw/reference/threat-detection/))

## The agent reaches only a short list of sites

- "By default, the agent runs with network access turned off." ([Codex approvals and security](https://developers.openai.com/codex/agent-approvals-security))
- "GitHub restricts Copilot cloud agent's access to the internet." ([Copilot risks and mitigations](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations))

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
- The engine and its test runner are Open Policy Agent. ([policy testing](https://www.openpolicyagent.org/docs/policy-testing))

## Risk depends on which files a change touches

- "Classifies changed files against riskTierRules (highest tier wins)". ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))

## A missing fact is never read as good news

- Fail-safe defaults: "Base access decisions on permission rather than exclusion." ([Saltzer and Schroeder, 1975](https://web.mit.edu/Saltzer/www/publications/protection/Basic.html))

## Two tries, then a person

- "After the second push and CI run, we send the branch back to its human operator for manual scrutiny." ([Stripe, Minions part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2))

## Practice mode before the gate may act

- In observe mode "the check shows what your policy would decide". ([Claude Approvals](https://code.claude.com/docs/en/approvals))
- "Enforce the policy once the Claude Approvals check titles that you see in observe mode match what your reviewers decide." ([Claude Approvals setup](https://code.claude.com/docs/en/approvals-setup))

## A person merges

- The agent "cannot approve or merge a pull request." ([Copilot risks and mitigations](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations))
- "a human clicks merge, which is the approval gate." ([LaunchDarkly](https://launchdarkly.com/blog/build-a-software-factory-small-enough-to-understand/))

## A record for every run

- "Every evidence artifact records the capture timestamp, collector type, pass/fail status". ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))

## A spending cap on every run

- "To limit each run of a custom classifier, set its `budget` key." ([Claude Approvals setup](https://code.claude.com/docs/en/approvals-setup))
- Partial support: this source caps spend. The time limit in this repo is the job timeout that GitHub Actions provides.

## A failure becomes a rule

- "When the agent struggles, we treat it as a signal: identify what is missing." ([OpenAI, harness engineering](https://openai.com/index/harness-engineering/))
- "Every production regression must produce a test case:" ([Shipwright code factory guide](https://sethdford.github.io/shipwright/guides/code-factory))

## A short map file for agents

- "give Codex a map, not a 1,000-page instruction manual." ([OpenAI, harness engineering](https://openai.com/index/harness-engineering/))

## Designed to be installed in other repos, at a pinned version

- A reusable workflow is called from another repo by reference: "{ref} can be a SHA, a release tag, or a branch name." ([GitHub, reuse workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows))
- Keys are not shared by default: "The caller workflow must still pass the secret." (same page)

## Known pitfall: pushes made with the default token start no workflows

- "events triggered by the GITHUB_TOKEN will not create a new workflow run, with the following exceptions." ([GitHub, GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token))

## Later: keys out of the agent's reach

- "sensitive credentials (such as git credentials or signing keys) are never inside the sandbox with Claude Code." ([Anthropic, sandboxing](https://www.anthropic.com/engineering/claude-code-sandboxing))

## Notes on the reading

- Two addresses redirected when read: the GitHub blog post, and the Codex page, which now sits at `learn.chatgpt.com/docs/agent-approvals-security`.
- The threat detection reference was read in full only for its first part.
- The Google source is an abstract. The paper behind it was not read.
- One source in the first reading list, a vendor post about a software factory, redirected to an unrelated page. It was not read and nothing here depends on it.
