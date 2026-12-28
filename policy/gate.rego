# METADATA
# title: The policy gate
# description: >-
#   Decides what happens to one change made by a coding agent. It reads facts about
#   the run and gives one of four answers. Code decides here, not a model.
package factory.gate

import data.factory.tier

# Recorded with every decision. It changes in the same commit as any rule change,
# with a line in policy/CHANGELOG.md.
policy_version := "0.7.0"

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
