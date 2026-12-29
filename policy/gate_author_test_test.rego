package factory.gate_author_test_test

import data.factory.gate

# A low-risk change on its first try with everything clear, as the pipeline writes its facts from 0.7.0 on.
clear := {
	"tries": 1,
	"agent": {"job": "success", "hand_over_accepted": true, "finished": true},
	"head_commit": "a1b2c3d",
	"changed_files": ["src/forecast.py", "tests/test_forecast.py"],
	"size": {"within_limits": true},
	"scan": {"key_found": false},
	"checks": {"passed": true},
	"review": {"verdict": "approve", "commit": "a1b2c3d"},
	"settings": {"tiers": {"low": ["src/**", "tests/**", "docs/**"]}},
}

# The same change when a test the author asked for failed: nothing was published, so there is no
# head commit, no result from the checks job and no verdict.
unpublished := object.remove(clear, ["head_commit", "checks", "review"])

answer_of(facts) := [decision.result, decision.reason] if {
	decision := gate.decision with input as facts
}

with_test(facts, block) := object.union(facts, {"author_test": block})

# What the pipeline writes when nothing was asked for, or when what was asked for was refused: the fixed
# word for why nothing ran is part of the block (pipeline/lib/author-test.mjs).
nothing_ran := [
	{"request": "none", "execution": "none", "reason": "no_request", "published": true},
	{"request": "none", "execution": "none", "reason": "no_request", "published": false},
	{"request": "refused", "execution": "none", "reason": "request_refused", "published": true},
	{"request": "refused", "execution": "none", "reason": "request_refused", "published": false},
]

passed := {"request": "check", "execution": "ran", "result": "passed", "published": true}

failed := {"request": "check", "execution": "ran", "result": "failed", "published": false}

not_verified_answer := ["needs_person", "author_test_not_verified"]

# Other things that can be true of a run. Each gets some answer from the older rules.
other_facts := [
	{},
	{"tries": 2},
	{"scan": {"key_found": true}},
	{"scan": {"key_found": "no"}},
	{"agent": {"job": "failure"}},
	{"agent": {"job": "success", "hand_over_accepted": false, "finished": true}},
	{"size": {"within_limits": false, "stopped_by": "review_over_limit"}},
	{"changed_files": []},
	{"changed_files": [".github/workflows/ci.yml"]},
	{"changed_files": ["deploy/prod.yaml"]},
	{"tries": 3},
	{"checks": {"passed": false}},
	{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
	{"review": {"verdict": "approve", "commit": "0000000"}},
	{"size_budget": {"mode": "enforce", "band": "oversize"}},
	{"settings": {"tiers": {"low": ["src/**", "tests/**"]}, "checks": {"architecture": {"required": true, "mode": "dedicated"}}}},
]

# --- facts with no block, and blocks that settle nothing ---

test_facts_without_the_block_answer_as_before if {
	answer_of(clear) == ["would_merge", "low_risk_all_clear"]
	answer_of(unpublished) == ["needs_person", "no_rule_matched"]
}

test_no_request_changes_no_answer if {
	every other in other_facts {
		every block in nothing_ran {
			facts := object.union(clear, other)
			answer_of(with_test(facts, block)) == answer_of(facts)
		}
	}
}

test_a_pass_that_was_published_changes_no_answer if {
	every other in other_facts {
		facts := object.union(clear, other)
		answer_of(with_test(facts, passed)) == answer_of(facts)
	}
}

# A pass of the requested test is never read as a pass of the check command.
test_a_pass_never_stands_in_for_the_checks_job if {
	facts := with_test(object.remove(clear, ["checks", "review"]), passed)
	answer_of(facts) == ["needs_person", "no_rule_matched"]
	answer_of(with_test(object.union(clear, {"checks": {"passed": false}}), passed)) == ["try_again", "checks_failed"]
}

# --- a failure ---

test_a_failure_on_the_first_try_is_sent_back_once if {
	answer_of(with_test(unpublished, failed)) == ["try_again", "author_test_failed"]
}

test_a_failure_on_the_second_try_needs_a_person if {
	facts := object.union(unpublished, {"tries": 2})
	answer_of(with_test(facts, failed)) == ["needs_person", "two_tries_used"]
}

# On a second try the pull request from the first try is still there, with its own head, checks and verdict.
test_a_failure_on_the_second_try_is_not_passed_by_what_the_first_try_left if {
	facts := object.union(clear, {"tries": 2})
	answer_of(with_test(facts, failed)) == ["needs_person", "two_tries_used"]
}

test_a_failure_is_never_would_merge if {
	every tries in [1, 2] {
		facts := with_test(object.union(clear, {"tries": tries}), failed)
		answer_of(facts)[0] != "would_merge"
	}
}

# --- anything that is not settled goes to a person, and is never retried ---

unsettled := [
	{},
	"check",
	{"request": "check"},
	{"request": "check", "execution": "none", "published": false},
	{"request": "check", "execution": "skipped", "reason": "work_not_publishable", "published": false},
	{"request": "check", "execution": "skipped", "reason": "candidate_differs", "published": false},
	{"request": "check", "execution": "interrupted", "reason": "no_result", "published": false},
	{"request": "check", "execution": "interrupted", "reason": "time_limit", "published": false},
	{"request": "check", "execution": "interrupted", "reason": "conflicting", "published": false},
	{"request": "check", "execution": "ran", "published": false},
	{"request": "check", "execution": "ran", "result": "unknown", "published": false},
	{"request": "check", "execution": "ran", "result": "passed", "published": false},
	{"request": "check", "execution": "ran", "result": "passed"},
	{"request": "check", "execution": "ran", "result": "failed", "published": true},
	{"request": "check", "execution": "ran", "result": "failed"},
	{"request": "npm test", "execution": "ran", "result": "failed", "published": false},
	{"request": "none", "execution": "ran", "result": "passed", "published": true},
	{"request": "refused", "execution": "ran", "result": "failed", "published": false},
	{"request": "other", "execution": "none", "published": true},
]

test_anything_unsettled_needs_a_person_on_either_try if {
	every block in unsettled {
		every tries in [1, 2] {
			every facts in [clear, unpublished] {
				answer_of(with_test(object.union(facts, {"tries": tries}), block)) == not_verified_answer
			}
		}
	}
}

# --- each fact in a block has to be there and exactly right ---

# Nothing was asked, or the request was refused, and the block still says how a command ended.
# No such block is written by the pipeline. It must not pass as settled.
nothing_asked_with_a_result := [
	{"request": "none", "execution": "none", "result": "failed", "published": true},
	{"request": "none", "execution": "none", "result": "passed", "published": true},
	{"request": "none", "execution": "none", "reason": "no_request", "result": "failed", "published": true},
	{"request": "none", "execution": "none", "reason": "no_request", "result": "passed", "published": false},
	{"request": "refused", "execution": "none", "result": "failed", "published": true},
	{"request": "refused", "execution": "none", "reason": "request_refused", "result": "failed", "published": true},
]

test_nothing_asked_with_a_result_beside_it_is_not_settled if {
	every block in nothing_asked_with_a_result {
		every tries in [1, 2] {
			every facts in [clear, unpublished] {
				answer_of(with_test(object.union(facts, {"tries": tries}), block)) == not_verified_answer
			}
		}
	}
}

# The pipeline says why nothing ran, in one fixed word for each case, and whether this try published, as yes or no.
# A block with no reason, another case's reason, no "published", or one that is not yes or no is not one it writes.
nothing_asked_and_one_fact_off := [
	{"request": "none", "execution": "none", "published": true},
	{"request": "none", "execution": "none", "published": false},
	{"request": "refused", "execution": "none", "published": true},
	{"request": "refused", "execution": "none", "published": false},
	{"request": "none", "execution": "none", "reason": "request_refused", "published": true},
	{"request": "refused", "execution": "none", "reason": "no_request", "published": true},
	{"request": "none", "execution": "none", "reason": "time_limit", "published": true},
	{"request": "none", "execution": "none", "reason": "no_request"},
	{"request": "refused", "execution": "none", "reason": "request_refused"},
	{"request": "none", "execution": "none", "reason": "no_request", "published": "true"},
	{"request": "refused", "execution": "none", "reason": "request_refused", "published": 1},
	{"request": "none", "execution": "none", "reason": "no_request", "published": true, "note": "anything"},
	{"request": "refused", "execution": "none", "reason": "request_refused", "published": false, "refused_because": "not_a_name"},
]

test_nothing_asked_needs_its_own_reason_and_a_yes_or_no_and_no_other_fact if {
	every block in nothing_asked_and_one_fact_off {
		every tries in [1, 2] {
			every facts in [clear, unpublished] {
				answer_of(with_test(object.union(facts, {"tries": tries}), block)) == not_verified_answer
			}
		}
	}
}

# A pass or a failure with one more fact beside it, or with "published" in another form.
ran_and_one_fact_off := [
	{"request": "check", "execution": "ran", "result": "passed", "reason": "time_limit", "published": true},
	{"request": "check", "execution": "ran", "result": "passed", "published": true, "exit_code": 1},
	{"request": "check", "execution": "ran", "result": "passed", "published": "true"},
	{"request": "check", "execution": "ran", "result": "failed", "reason": "time_limit", "published": false},
	{"request": "check", "execution": "ran", "result": "failed", "reason": "conflicting", "published": false},
	{"request": "check", "execution": "ran", "result": "failed", "published": false, "exit_code": 0},
	{"request": "check", "execution": "ran", "result": "failed", "published": "false"},
]

test_a_pass_or_a_failure_with_one_more_fact_is_not_verified_and_never_sent_back if {
	every block in ran_and_one_fact_off {
		every tries in [1, 2] {
			every facts in [clear, unpublished] {
				answer_of(with_test(object.union(facts, {"tries": tries}), block)) == not_verified_answer
			}
		}
	}
}

# The four blocks the pipeline writes when nothing ran, the one it writes for a published pass and the one it
# writes for a failure are still read as before.
test_the_blocks_the_pipeline_writes_are_read_as_they_were if {
	count(nothing_ran) == 4
	every block in array.concat(nothing_ran, [passed]) {
		answer_of(with_test(clear, block)) == ["would_merge", "low_risk_all_clear"]
	}
	answer_of(with_test(unpublished, failed)) == ["try_again", "author_test_failed"]
}

# --- the older rules keep their place ---

test_older_stops_win_over_a_failure_and_are_never_retried if {
	stops := [
		[{"scan": {"key_found": true}}, ["refused", "key_in_change"]],
		[{"scan": {"key_found": "no"}}, ["needs_person", "scan_result_missing"]],
		[{"agent": {"job": "failure"}}, ["needs_person", "agent_run_interrupted"]],
		[{"agent": {"job": "success", "hand_over_accepted": false, "finished": true}}, ["needs_person", "hand_over_not_accepted"]],
		[{"size": {"within_limits": false, "stopped_by": "review_over_limit"}}, ["needs_person", "change_not_reviewable_whole"]],
		[{"changed_files": []}, ["needs_person", "no_change"]],
		[{"changed_files": [".github/workflows/ci.yml"]}, ["needs_person", "higher_risk_tier"]],
		[{"changed_files": ["deploy/prod.yaml"]}, ["needs_person", "higher_risk_tier"]],
		[{"tries": 3}, ["needs_person", "tries_not_valid"]],
		[{"size_budget": {"mode": "enforce", "band": "oversize"}}, ["needs_person", "over_size_budget"]],
	]
	every stop in stops {
		every block in array.concat([failed], unsettled) {
			answer_of(with_test(object.union(unpublished, stop[0]), block)) == stop[1]
		}
	}
}

# Nothing was published, so a repo's own architecture check did not run. Its "not verified" must not
# answer for a failure the author can repair.
test_a_failure_is_sent_back_before_a_required_architecture_check_answers if {
	declared := {"settings": {"tiers": {"low": ["src/**", "tests/**"]}, "checks": {"architecture": {"required": true, "mode": "dedicated"}}}}
	facts := object.union(unpublished, declared)
	answer_of(facts) == ["needs_person", "architecture_check_not_verified"]
	answer_of(with_test(facts, failed)) == ["try_again", "author_test_failed"]
	answer_of(with_test(object.union(facts, {"tries": 2}), failed)) == ["needs_person", "two_tries_used"]
	answer_of(with_test(facts, {"request": "check", "execution": "interrupted", "reason": "no_result", "published": false})) == not_verified_answer
}

test_every_answer_carries_the_new_version if {
	decision := gate.decision with input as with_test(unpublished, failed)
	decision.policy_version == "0.10.0"
	decision.tier == "low"
}
