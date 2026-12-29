# METADATA
# title: The policy gate
# description: >-
#   Decides what happens to one change made by a coding agent. It reads facts about
#   the run and gives one of four answers. Code decides here, not a model.
package factory.gate

import data.factory.tier

# Recorded with every decision. It changes in the same commit as any rule change,
# with a line in policy/CHANGELOG.md.
policy_version := "0.10.0"

# Two tries in total, whatever the cause.
max_tries := 2

# METADATA
# title: The decision
# description: >-
#   Read from top to bottom. The first rule that matches gives the answer,
#   so the order is part of the policy. When nothing matches, the answer is a person.
decision := answer("refused", "key_in_change") if {
	input.scan.key_found == true
} else := answer("needs_person", "scan_result_missing") if {
	not scan_is_clean
} else := answer("needs_person", reason) if {
	reason := agent_step_stop
} else := answer("needs_person", "change_not_reviewable_whole") if {
	size_stops_the_run
} else := answer("needs_person", "no_change") if {
	count(input.changed_files) == 0
} else := answer("needs_person", "higher_risk_tier") if {
	tier.of_change != "low"
} else := answer("needs_person", "tries_not_valid") if {
	not tries_are_valid
} else := answer("needs_person", reason) if {
	reason := size_budget_stop
} else := answer("needs_person", "author_test_not_verified") if {
	author_test_is_on_record
	not author_test_is_settled
	not author_test_failed
} else := answer("try_again", "author_test_failed") if {
	author_test_failed
	input.tries < max_tries
} else := answer("needs_person", "two_tries_used") if {
	author_test_failed
} else := answer("needs_person", "architecture_check_not_verified") if {
	architecture_check_is_required
	not architecture_check_passed
	not architecture_check_failed
} else := answer("try_again", "architecture_check_failed") if {
	architecture_check_is_required
	architecture_check_failed
	input.tries < max_tries
} else := answer("needs_person", "two_tries_used") if {
	architecture_check_is_required
	architecture_check_failed
} else := answer("would_merge", "low_risk_all_clear") if {
	checks_passed
	input.review.verdict == "approve"
	review_is_for_this_commit
} else := answer("needs_person", "review_for_older_commit") if {
	checks_passed
	review_gave_a_verdict
	not review_is_for_this_commit
} else := answer("needs_person", "no_review") if {
	checks_passed
	not review_gave_a_verdict
} else := answer("try_again", reason) if {
	input.tries < max_tries
	reason := retry_reason
} else := answer("needs_person", "two_tries_used") if {
	retry_reason
} else := answer("needs_person", "no_rule_matched")

# Each fact has to be present and exactly right. A missing fact is never read as good news.
scan_is_clean if input.scan.key_found == false

tries_are_valid if input.tries in {1, 2}

# METADATA
# title: Why the agent step stops a run
# description: >-
#   Three facts, kept apart: how the agent's job ended, whether its hand-over passed
#   the check, and whether the hand-over says the run finished. One never stands in
#   for another. The job comes first: work from a job that did not end normally is
#   interrupted work, whatever it handed over. Neither reason is ever retried.
agent_step_stop := "agent_run_interrupted" if {
	agent_step_is_on_record
	not agent_job_succeeded
} else := "hand_over_not_accepted" if {
	agent_step_is_on_record
	not hand_over_accepted
} else := "agent_run_interrupted" if {
	agent_step_is_on_record
	not agent_run_finished
}

# From 0.5.0 the pipeline says how the agent step ended on every run, in `input.agent`.
# Facts with no such block were written before that. They say nothing about it either way,
# so nothing is read into them: the rule above is skipped and the older rules answer as before.
# Once the block is there, in any form, each fact in it has to be present and exactly right.
agent_step_is_on_record if "agent" in object.keys(input)

agent_job_succeeded if input.agent.job == "success"

hand_over_accepted if input.agent.hand_over_accepted == true

agent_run_finished if input.agent.finished == true

# METADATA
# title: Why the size of a change stops a run
# description: >-
#   Before it writes a branch, the apply job counts the bytes of the patch it was handed and
#   measures the whole change since the run began, in the form the reviewer is given. It writes
#   nothing unless both are within their limits. This rule gives that stop its reason. It comes
#   after the agent step: interrupted work is interrupted whatever its size. It comes before
#   "no change": a patch that was not handed over leaves no changed files, and that is not a
#   run that changed nothing. It is never retried. Nothing was written for a second try to
#   start from, and a person has to make the task smaller.
size_stops_the_run if {
	size_is_on_record
	not change_is_within_limits
}

# From 0.7.0 the apply job says how large the change is, in `input.size`, before it writes anything.
# Facts with no such block were written before that. They say nothing about size either way,
# so nothing is read into them: the rule above is skipped and the older rules answer as before.
# Once the block is there, in any form, the fact has to be present and exactly right.
size_is_on_record if "size" in object.keys(input)

change_is_within_limits if input.size.within_limits == true

# METADATA
# title: Why a size budget sends a change to a person
# description: >-
#   A target repo may ask for its size budget to be held. The apply job counts the lines
#   changed since the run began, and splits them by the kinds of file the repo's settings
#   name. The pipeline reads a band from the handwritten production lines and the repo's
#   thresholds. When the budget is held, only the two lowest bands go on to the rules below.
#   Any other band goes to a person, and so does a band that is not known. It comes after
#   every older rule that sends a change to a person, so it waives none of them: a key, a
#   missing scan result, the agent step, the two hard size limits, no change, the risk tier
#   and the try count all answer first. It comes before "would merge" and "try again": a
#   change over the budget never gets "would merge", and is never sent back to the agent.
size_budget_stop := "size_budget_not_known" if {
	size_budget_is_held
	not size_budget_band_is_known
} else := "over_size_budget" if {
	size_budget_is_held
	not input.size_budget.band in bands_within_the_budget
}

# The five bands, from the fewest handwritten production lines to the most.
size_budget_bands := {"small", "standard", "explain", "split", "oversize"}

# The bands that go on to the rules below when the budget is held.
bands_within_the_budget := {"small", "standard"}

# From 0.8.0 the pipeline says what the size budget makes of a change, in `input.size_budget`.
# Facts with no such block were written before that, or by a try that left no count. They say
# nothing about a budget, so nothing is read into them: the rule above is skipped and the other
# rules answer as before. A block that says "guidance", exactly, is for the reviewer to read and
# changes no answer. That is what the pipeline writes unless the repo's settings ask for more.
# A block in any other form is held to the budget: a mode that cannot be read is not guidance.
size_budget_is_held if {
	"size_budget" in object.keys(input)
	not size_budget_is_guidance
}

size_budget_is_guidance if input.size_budget.mode == "guidance"

size_budget_band_is_known if input.size_budget.band in size_budget_bands

# METADATA
# title: When a test the author asked for decides
# description: >-
#   A target repo can let the author ask for the factory's check command to be run on a finished
#   change before a branch is written. The policy reads what came of that in fixed words that are
#   kept apart: what was asked, whether the command ran, how it ended, and whether this try
#   published anything. A pass decides nothing here. The change is then published, and the rules
#   below read the checks job's own result for the published commit, as before: a pass of the
#   requested test never stands in for it. A failure means nothing was published. It is sent back
#   to the author once, as a failed check command is. Anything else that is not settled goes to a
#   person and is never retried: a request that was due and left no result, a candidate that was
#   not the one that was measured, a time limit, two accounts that differ, a failure beside a
#   publication. These rules come after every rule that refuses a change or sends it to a person
#   whatever its checks say, so a key, the agent step, the size limits, a higher risk tier and a
#   held size budget keep their place and their reasons, and none of them is retried. They come
#   before the architecture check's rules: after a failure nothing was published, so that check
#   did not run, and its "not verified" would answer for a failure the author can repair.
author_test_is_settled if input.author_test in author_test_settled_blocks

author_test_failed if input.author_test == author_test_failed_block

# The whole block is compared, so a fact that is missing, one that is there and should not be, and a
# value in another form each make a block that is neither settled nor a failure. These are the blocks
# the pipeline writes, word for word: nothing was asked or the request was refused, so nothing ran,
# whether or not this try published; and the one name was asked, ran, passed, and this try published.
author_test_settled_blocks := {
	{"request": "none", "execution": "none", "reason": "no_request", "published": true},
	{"request": "none", "execution": "none", "reason": "no_request", "published": false},
	{"request": "refused", "execution": "none", "reason": "request_refused", "published": true},
	{"request": "refused", "execution": "none", "reason": "request_refused", "published": false},
	{"request": "check", "execution": "ran", "result": "passed", "published": true},
}

# The one name was asked, ran and failed, and this try published nothing.
author_test_failed_block := {"request": "check", "execution": "ran", "result": "failed", "published": false}

# From 0.10.0 the pipeline says what came of a test the author asked for, in `input.author_test`,
# for a repo whose settings on the default branch switch such requests on. Facts with no such block
# come from a repo that has not switched them on, or were written before that. Nothing is read into
# them: the three rules above are skipped and the other rules answer as before. Once the block is
# there, in any form, each fact in it has to be present and exactly right.
author_test_is_on_record if "author_test" in object.keys(input)

# METADATA
# title: When a repo's own architecture check decides
# description: >-
#   A target repo can name an architecture check in its settings file and say that it is required.
#   The policy does not know what that check checks. It reads two things and keeps them apart:
#   what the settings declare, and what the checks job reported. A required check lets a change
#   through only when the report is a pass for the commit that is the pull request's head now.
#   A failure for that commit is sent back to the agent once, as a failed check command is.
#   Anything else is not a failure the agent can fix, so it goes to a person and is never retried:
#   no report, a report for another commit, another name, source or mode, or a result that is
#   neither a pass nor a failure. These rules come after every rule that refuses a change or sends
#   it to a person whatever its checks say, so those keep their place and their reasons. They come
#   before "would merge" and before the two retry rules, so a pass of the check command and an
#   approval are never enough alone. A pass of this check is never enough alone either: the rules
#   below it still have to be met.
architecture_check_is_required if {
	architecture_check_is_declared
	not input.settings.checks.architecture.required == false
}

# From 0.9.0 the pipeline passes on a declaration it finds in the settings on the default branch,
# in `input.settings.checks.architecture`. Facts with no such block come from a repo that declares
# nothing, or were written before that. Nothing is read into them: the three rules above are skipped
# and the other rules answer as before. Once the block is there, in any form, the check is required
# unless the block says "required: false", exactly. A declaration that says so is advisory: no rule
# reads the result, so it changes no answer in either direction.
architecture_check_is_declared if "architecture" in object.keys(input.settings.checks)

# How a declared check may be run, and where the evidence for each way has to come from.
architecture_evidence_sources := {"dedicated": "factory_checks_job"}

# The report counts only when it is the report that was asked for: the check by its fixed name,
# run the declared way, from that way's own source, on the commit that is the head now.
architecture_evidence_counts if {
	mode := input.settings.checks.architecture.mode
	input.architecture_check.mode == mode
	input.architecture_check.source == architecture_evidence_sources[mode]
	input.architecture_check.name == "architecture"
	is_string(input.head_commit)
	input.head_commit != ""
	input.architecture_check.tested_commit == input.head_commit
}

architecture_check_passed if {
	architecture_evidence_counts
	input.architecture_check.result == "passed"
}

architecture_check_failed if {
	architecture_evidence_counts
	input.architecture_check.result == "failed"
}

checks_passed if input.checks.passed == true

# The reviewer can fail to answer: its API refuses the call, or the answer does not fit the form.
# That is not the author's fault, so the run is not sent back to the agent.
review_gave_a_verdict if input.review.verdict in {"approve", "changes_requested"}

review_is_for_this_commit if {
	is_string(input.head_commit)
	input.head_commit != ""
	input.review.commit == input.head_commit
}

# Why a run would go back to the agent. Failed checks come first: the review is skipped when nothing passed.
retry_reason := "checks_failed" if input.checks.passed == false

retry_reason := "reviewer_objection" if {
	checks_passed
	input.review.verdict == "changes_requested"
	review_is_for_this_commit
}

answer(result, reason) := {
	"result": result,
	"reason": reason,
	"tier": tier.of_change,
	"policy_version": policy_version,
	"protections": sort(tier.protections_met),
}
