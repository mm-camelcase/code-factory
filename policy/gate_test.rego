package factory.gate_test

import data.factory.gate

# A low-risk change, first try, everything clear.
base := {
	"tries": 1,
	"head_commit": "a1b2c3d",
	"changed_files": ["src/forecast.py", "tests/test_forecast.py"],
	"scan": {"key_found": false},
	"checks": {"passed": true},
	"review": {"verdict": "approve", "commit": "a1b2c3d"},
	"settings": {"tiers": {"low": ["src/**", "tests/**", "docs/**"]}},
}

with_changes(changes) := object.union(base, changes)

result_of(facts) := result if {
	result := gate.decision.result with input as facts
}

reason_of(facts) := reason if {
	reason := gate.decision.reason with input as facts
}

# --- the seven rows of the agreed table ---

test_key_found_is_refused if {
	facts := with_changes({"scan": {"key_found": true}})
	result_of(facts) == "refused"
	reason_of(facts) == "key_in_change"
}

test_all_clear_first_try_would_merge if {
	result_of(base) == "would_merge"
	reason_of(base) == "low_risk_all_clear"
}

test_all_clear_second_try_would_merge if {
	result_of(with_changes({"tries": 2})) == "would_merge"
}

test_checks_fail_first_try_is_try_again if {
	facts := with_changes({"checks": {"passed": false}, "review": {}})
	result_of(facts) == "try_again"
	reason_of(facts) == "checks_failed"
}

test_reviewer_objects_first_try_is_try_again if {
	facts := with_changes({"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}})
	result_of(facts) == "try_again"
	reason_of(facts) == "reviewer_objection"
}

test_checks_fail_second_try_needs_person if {
	facts := with_changes({"tries": 2, "checks": {"passed": false}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "two_tries_used"
}

test_reviewer_objects_second_try_needs_person if {
	facts := with_changes({"tries": 2, "review": {"verdict": "changes_requested", "commit": "a1b2c3d"}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "two_tries_used"
}

test_approval_for_older_commit_needs_person if {
	facts := with_changes({"review": {"verdict": "approve", "commit": "0000000"}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "review_for_older_commit"
}

test_higher_tier_all_clear_needs_person if {
	facts := with_changes({"changed_files": ["src/forecast.py", "deploy/prod.yaml"]})
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

test_nothing_matches_needs_person if {
	result_of({}) == "needs_person"
}

# --- a refusal and a higher tier are never retried ---

test_key_found_wins_over_everything_else if {
	facts := with_changes({"scan": {"key_found": true}, "checks": {"passed": false}, "changed_files": ["policy/gate.rego"]})
	result_of(facts) == "refused"
}

test_higher_tier_is_never_retried if {
	facts := with_changes({"changed_files": ["deploy/prod.yaml"], "checks": {"passed": false}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

test_policy_change_needs_person_even_when_all_clear if {
	facts := with_changes({"changed_files": ["policy/gate.rego"]})
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

# --- missing or odd facts never lead to a merge ---

test_missing_scan_needs_person if {
	facts := object.remove(base, ["scan"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "scan_result_missing"
}

test_scan_result_that_is_not_true_or_false_needs_person if {
	facts := with_changes({"scan": {"key_found": "no"}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "scan_result_missing"
}

test_missing_checks_needs_person if {
	facts := object.remove(base, ["checks"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_rule_matched"
}

test_missing_review_needs_person if {
	facts := object.remove(base, ["review"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_review"
}

test_unknown_verdict_needs_person if {
	facts := with_changes({"review": {"verdict": "looks fine to me", "commit": "a1b2c3d"}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_review"
}

test_missing_head_commit_needs_person if {
	facts := object.union(object.remove(base, ["head_commit"]), {"review": {"verdict": "approve"}})
	result_of(facts) == "needs_person"
}

test_empty_commit_on_both_sides_needs_person if {
	facts := with_changes({"head_commit": "", "review": {"verdict": "approve", "commit": ""}})
	result_of(facts) == "needs_person"
}

test_third_try_needs_person if {
	facts := with_changes({"tries": 3})
	result_of(facts) == "needs_person"
	reason_of(facts) == "tries_not_valid"
}

test_zero_tries_needs_person if {
	result_of(with_changes({"tries": 0})) == "needs_person"
}

test_missing_tries_needs_person if {
	facts := object.remove(base, ["tries"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "tries_not_valid"
}

# --- order of the rules ---

test_failed_checks_with_an_old_approval_is_try_again if {
	facts := with_changes({"checks": {"passed": false}, "review": {"verdict": "approve", "commit": "0000000"}})
	result_of(facts) == "try_again"
	reason_of(facts) == "checks_failed"
}

test_objection_to_an_older_commit_needs_person if {
	facts := with_changes({"review": {"verdict": "changes_requested", "commit": "0000000"}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "review_for_older_commit"
}

# --- every answer carries what the record needs ---

test_every_answer_carries_version_and_tier if {
	d := gate.decision with input as base
	d.policy_version == gate.policy_version
	d.tier == "low"
}

test_answer_is_always_one_of_four if {
	some facts in [base, {}, with_changes({"scan": {"key_found": true}}), with_changes({"checks": {"passed": false}})]
	result_of(facts) in {"try_again", "would_merge", "needs_person", "refused"}
}

# --- nothing to apply ---

test_no_change_needs_person if {
	facts := with_changes({"changed_files": [], "checks": {}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_change"
}

test_no_change_is_never_retried if {
	facts := with_changes({"changed_files": [], "checks": {"passed": false}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_change"
}

test_no_change_without_a_scan_result_is_still_a_missing_scan if {
	facts := object.remove(with_changes({"changed_files": []}), ["scan"])
	reason_of(facts) == "scan_result_missing"
}

test_missing_file_list_is_not_called_no_change if {
	facts := object.remove(base, ["changed_files"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

# --- the reviewer did not answer ---

test_no_verdict_needs_person if {
	facts := with_changes({"review": {"verdict": null, "commit": "a1b2c3d"}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_review"
}

test_no_review_is_never_retried if {
	facts := object.remove(base, ["review"])
	result_of(facts) != "try_again"
}

test_no_review_on_the_second_try_needs_person if {
	facts := object.remove(with_changes({"tries": 2}), ["review"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_review"
}

test_failed_checks_with_no_review_is_still_try_again if {
	facts := object.remove(with_changes({"checks": {"passed": false}}), ["review"])
	result_of(facts) == "try_again"
	reason_of(facts) == "checks_failed"
}

test_higher_tier_with_no_review_is_still_the_higher_tier if {
	facts := object.remove(with_changes({"changed_files": ["deploy/prod.yaml"]}), ["review"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

test_missing_checks_with_no_review_is_not_called_no_review if {
	facts := object.remove(base, ["checks", "review"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_rule_matched"
}

# --- add-only paths ---

add_only_facts(entry) := with_changes({
	"changed_files": ["tests/test_forecast.py"],
	"changes_from_base": [object.union({"path": "tests/test_forecast.py", "binary": false}, entry)],
	"settings": {"tiers": {"low": ["src/**", "tests/**"], "add_only": ["tests/**"]}},
})

test_new_file_on_an_add_only_path_would_merge if {
	facts := add_only_facts({"status": "A", "old_mode": "000000", "new_mode": "100644"})
	result_of(facts) == "would_merge"
	reason_of(facts) == "low_risk_all_clear"
}

test_changed_file_on_an_add_only_path_needs_person if {
	facts := add_only_facts({"status": "M", "old_mode": "100644", "new_mode": "100644"})
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

test_changed_file_on_an_add_only_path_is_never_retried if {
	changed := add_only_facts({"status": "M", "old_mode": "100644", "new_mode": "100644"})
	facts := object.remove(object.union(changed, {"checks": {"passed": false}}), ["review"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

test_add_only_path_without_proof_needs_person if {
	facts := object.remove(add_only_facts({}), ["changes_from_base"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

# --- how the agent step ended ---

# What the pipeline says from 0.5.0 on, when all is well.
done := {"job": "success", "hand_over_accepted": true, "finished": true}

with_agent(agent) := with_changes({"agent": agent})

without(agent, name) := object.remove(agent, [name])

test_finished_run_with_an_accepted_hand_over_would_merge if {
	facts := with_agent(done)
	result_of(facts) == "would_merge"
	reason_of(facts) == "low_risk_all_clear"
}

test_agent_job_that_failed_is_interrupted_work if {
	facts := with_agent(object.union(done, {"job": "failure"}))
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_agent_job_that_did_not_succeed_is_interrupted_work if {
	every job in ["failure", "cancelled", "skipped", "", "SUCCESS", true, null] {
		reason_of(with_agent(object.union(done, {"job": job}))) == "agent_run_interrupted"
	}
}

test_missing_job_result_is_interrupted_work if {
	facts := with_agent(without(done, "job"))
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_run_that_did_not_finish_is_interrupted_work if {
	facts := with_agent(object.union(done, {"finished": false}))
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_missing_finished_is_never_read_as_finished if {
	facts := with_agent(without(done, "finished"))
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_finished_that_is_not_true_or_false_is_not_finished if {
	every said in ["true", "yes", 1, null] {
		reason_of(with_agent(object.union(done, {"finished": said}))) == "agent_run_interrupted"
	}
}

test_rejected_hand_over_needs_person if {
	facts := with_agent({"job": "success", "hand_over_accepted": false})
	result_of(facts) == "needs_person"
	reason_of(facts) == "hand_over_not_accepted"
}

test_missing_hand_over_check_needs_person if {
	facts := with_agent({"job": "success"})
	result_of(facts) == "needs_person"
	reason_of(facts) == "hand_over_not_accepted"
}

test_hand_over_check_that_is_not_true_or_false_is_not_accepted if {
	every said in ["true", "accepted", 1, null] {
		reason_of(with_agent(object.union(done, {"hand_over_accepted": said}))) == "hand_over_not_accepted"
	}
}

test_rejected_hand_over_that_claims_to_be_finished_is_still_rejected if {
	facts := with_agent(object.union(done, {"hand_over_accepted": false}))
	reason_of(facts) == "hand_over_not_accepted"
}

test_failed_job_comes_before_its_hand_over if {
	facts := with_agent({"job": "failure", "hand_over_accepted": false})
	reason_of(facts) == "agent_run_interrupted"
}

test_empty_agent_block_needs_person if {
	facts := with_agent({})
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_agent_block_that_is_not_an_object_needs_person if {
	every block in [null, true, "finished", 1, []] {
		result_of(with_agent(block)) == "needs_person"
		reason_of(with_agent(block)) == "agent_run_interrupted"
	}
}

# --- an empty change, an interrupted run and a rejected hand-over are three different reasons ---

test_finished_run_with_no_change_is_no_change if {
	facts := object.union(with_agent(done), {"changed_files": [], "checks": {}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "no_change"
}

test_interrupted_run_with_no_change_is_not_called_no_change if {
	facts := object.union(with_agent(object.union(done, {"finished": false})), {"changed_files": [], "checks": {}, "review": {}})
	reason_of(facts) == "agent_run_interrupted"
}

test_rejected_hand_over_with_no_change_is_not_called_no_change if {
	facts := object.union(with_agent({"job": "success", "hand_over_accepted": false}), {"changed_files": [], "checks": {}, "review": {}})
	reason_of(facts) == "hand_over_not_accepted"
}

# --- neither reason is retried, on either try ---

test_interrupted_run_is_never_retried if {
	facts := object.union(with_agent(object.union(done, {"finished": false})), {"checks": {"passed": false}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_rejected_hand_over_is_never_retried if {
	facts := object.union(with_agent({"job": "success", "hand_over_accepted": false}), {"checks": {"passed": false}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "hand_over_not_accepted"
}

test_interrupted_second_try_needs_person_for_that_reason if {
	facts := object.union(with_agent({"job": "failure"}), {"tries": 2, "changed_files": [], "checks": {}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_second_try_that_did_not_finish_is_not_called_two_tries_used if {
	facts := object.union(with_agent(object.union(done, {"finished": false})), {"tries": 2, "checks": {"passed": false}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "agent_run_interrupted"
}

test_interrupted_run_never_would_merge_whatever_else_is_clear if {
	every agent in [{}, {"job": "failure"}, without(done, "finished"), object.union(done, {"finished": false}), object.union(done, {"hand_over_accepted": false})] {
		every tries in [1, 2] {
			result_of(object.union(with_agent(agent), {"tries": tries})) == "needs_person"
		}
	}
}

# --- the key and the missing scan result still come first ---

test_key_found_wins_over_an_interrupted_run if {
	facts := object.union(with_agent({"job": "failure"}), {"scan": {"key_found": true}})
	result_of(facts) == "refused"
	reason_of(facts) == "key_in_change"
}

test_key_found_wins_over_a_rejected_hand_over if {
	facts := object.union(with_agent({"job": "success", "hand_over_accepted": false}), {"scan": {"key_found": true}})
	result_of(facts) == "refused"
	reason_of(facts) == "key_in_change"
}

test_missing_scan_wins_over_an_interrupted_run if {
	facts := object.remove(with_agent({"job": "failure"}), ["scan"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "scan_result_missing"
}

test_interrupted_run_comes_before_the_risk_tier if {
	facts := object.union(with_agent(object.union(done, {"finished": false})), {"changed_files": ["deploy/prod.yaml"]})
	reason_of(facts) == "agent_run_interrupted"
}

# --- facts written before 0.5.0 hold no agent block ---

test_facts_with_no_agent_block_are_answered_by_the_older_rules if {
	not "agent" in object.keys(base)
	result_of(base) == "would_merge"
	result_of(with_changes({"checks": {"passed": false}, "review": {}})) == "try_again"
	reason_of(with_changes({"changed_files": [], "checks": {}, "review": {}})) == "no_change"
}

test_finished_run_gets_the_same_answers_as_facts_with_no_agent_block if {
	every changes in [
		{},
		{"tries": 2},
		{"checks": {"passed": false}, "review": {}},
		{"tries": 2, "checks": {"passed": false}, "review": {}},
		{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
		{"review": {"verdict": "approve", "commit": "0000000"}},
		{"changed_files": ["deploy/prod.yaml"]},
		{"changed_files": [], "checks": {}, "review": {}},
		{"tries": 3},
		{"review": {}},
	] {
		before := gate.decision with input as with_changes(changes)
		after := gate.decision with input as object.union(with_changes(changes), {"agent": done})
		before == after
	}
}

test_answer_is_one_of_four_however_the_agent_step_ended if {
	every agent in [done, {}, null, {"job": "failure"}, {"job": "success", "hand_over_accepted": false}, object.union(done, {"finished": false})] {
		result_of(with_agent(agent)) in {"try_again", "would_merge", "needs_person", "refused"}
	}
}

# --- the target repo's own protected paths ---

guarded := with_changes({
	"changed_files": ["src/forecast.py", "tests/arch/test_layers.py"],
	"changes_from_base": [
		{"path": "src/forecast.py", "status": "M", "old_mode": "100644", "new_mode": "100644", "binary": false},
		{"path": "tests/arch/test_layers.py", "status": "M", "old_mode": "100644", "new_mode": "100644", "binary": false},
	],
	"settings": {"tiers": {"low": ["src/**", "tests/**"], "protected": ["tests/arch/**"]}},
})

test_protected_change_needs_person_even_when_all_clear if {
	result_of(guarded) == "needs_person"
	reason_of(guarded) == "higher_risk_tier"
}

test_protected_change_is_never_retried if {
	facts := object.union(guarded, {"checks": {"passed": false}, "review": {}})
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
	objection := object.union(guarded, {"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}})
	result_of(objection) == "needs_person"
	reason_of(objection) == "higher_risk_tier"
}

test_protected_change_on_the_second_try_needs_person if {
	facts := object.union(guarded, {"tries": 2, "changed_files": ["src/forecast.py"]})
	result_of(facts) == "needs_person"
	reason_of(facts) == "higher_risk_tier"
}

test_key_found_wins_over_a_protected_change if {
	facts := object.union(guarded, {"scan": {"key_found": true}})
	result_of(facts) == "refused"
	reason_of(facts) == "key_in_change"
}

test_the_same_change_without_the_protected_file_would_merge if {
	facts := object.union(guarded, {
		"changed_files": ["src/forecast.py"],
		"changes_from_base": [{"path": "src/forecast.py", "status": "M", "old_mode": "100644", "new_mode": "100644", "binary": false}],
	})
	result_of(facts) == "would_merge"
}

# --- every answer says which kinds of protection the change met ---

test_answer_names_the_kind_of_protection if {
	d := gate.decision with input as guarded
	d.protections == ["repo_list"]
}

test_answer_names_no_kind_when_none_was_met if {
	d := gate.decision with input as base
	d.protections == []
	nothing := gate.decision with input as {}
	nothing.protections == []
}

test_answer_lists_several_kinds_in_a_fixed_order if {
	facts := object.union(guarded, {"changed_files": ["tests/arch/test_layers.py", "policy/gate.rego", "AGENTS.md"]})
	d := gate.decision with input as facts
	d.protections == ["agent_instructions", "policy", "repo_list"]
}

test_a_refusal_still_names_the_kind if {
	d := gate.decision with input as object.union(guarded, {"scan": {"key_found": true}})
	d.result == "refused"
	d.protections == ["repo_list"]
}

# The answer names kinds. It never repeats a path or a pattern.
test_answer_holds_no_path_and_no_pattern if {
	d := gate.decision with input as guarded
	text := json.marshal(d)
	not contains(text, "tests/arch")
	not contains(text, "test_layers")
}

# --- the size of a change: the transfer ceiling and the review limit ---

within := {"within_limits": true}

over := {"within_limits": false, "stopped_by": "review_over_limit"}

with_size(size) := with_changes({"agent": done, "size": size})

test_change_within_the_limits_would_merge if {
	result_of(with_size(within)) == "would_merge"
	reason_of(with_size(within)) == "low_risk_all_clear"
}

test_change_not_within_the_limits_needs_person if {
	result_of(with_size(over)) == "needs_person"
	reason_of(with_size(over)) == "change_not_reviewable_whole"
}

# Whatever stopped it, the reason is the same one. The fixed word is for the record, and no rule reads it.
test_every_size_stop_gets_the_same_reason if {
	every stop in ["transfer_refused_by_agent_job", "transfer_over_ceiling", "not_measured", "file_not_shown", "review_over_limit"] {
		reason_of(with_size({"within_limits": false, "stopped_by": stop})) == "change_not_reviewable_whole"
	}
}

# A block that does not say "within the limits", exactly, is not read as good news.
test_size_block_that_does_not_say_so_needs_person if {
	every size in [{}, null, [], "within", {"within_limits": "true"}, {"within_limits": 1}, {"stopped_by": "review_over_limit"}, {"review": {"characters": 10, "limit": 60000}}] {
		result_of(with_size(size)) == "needs_person"
		reason_of(with_size(size)) == "change_not_reviewable_whole"
	}
}

# Never sent back to the agent, on the first try or the second, whatever the checks and the reviewer said.
test_change_not_within_the_limits_is_never_retried if {
	every changes in [
		{"tries": 1},
		{"tries": 2},
		{"checks": {"passed": false}},
		{"tries": 2, "checks": {"passed": false}},
		{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
		{"review": {"verdict": "approve", "commit": "0000000"}},
	] {
		facts := object.union(with_size(over), changes)
		result_of(facts) == "needs_person"
		reason_of(facts) == "change_not_reviewable_whole"
	}
}

test_key_found_wins_over_the_size if {
	facts := object.union(with_size(over), {"scan": {"key_found": true}})
	result_of(facts) == "refused"
	reason_of(facts) == "key_in_change"
}

test_missing_scan_result_wins_over_the_size if {
	facts := object.remove(with_size(over), ["scan"])
	result_of(facts) == "needs_person"
	reason_of(facts) == "scan_result_missing"
	odd := object.union(with_size(over), {"scan": {"key_found": "no"}})
	reason_of(odd) == "scan_result_missing"
}

# Interrupted work is interrupted whatever its size, and a hand-over that failed its check was never measured.
test_agent_step_wins_over_the_size if {
	interrupted := object.union(with_size(over), {"agent": object.union(done, {"job": "failure"})})
	reason_of(interrupted) == "agent_run_interrupted"
	unfinished := object.union(with_size(over), {"agent": object.union(done, {"finished": false})})
	reason_of(unfinished) == "agent_run_interrupted"
	refused := object.union(with_size(over), {"agent": object.union(done, {"hand_over_accepted": false})})
	reason_of(refused) == "hand_over_not_accepted"
}

# A patch that was not handed over leaves no changed files. That is not a run that changed nothing.
test_size_comes_before_no_change if {
	facts := object.union(with_size({"within_limits": false, "stopped_by": "transfer_over_ceiling"}), {"changed_files": []})
	result_of(facts) == "needs_person"
	reason_of(facts) == "change_not_reviewable_whole"
	nothing := object.union(with_size(within), {"changed_files": []})
	reason_of(nothing) == "no_change"
}

# Nothing was written, so the reason must not be one that sends a person to read a pull request.
test_size_comes_before_the_risk_tier if {
	facts := object.union(with_size(over), {"changed_files": [".github/workflows/ci.yml"]})
	result_of(facts) == "needs_person"
	reason_of(facts) == "change_not_reviewable_whole"
	measured := object.union(with_size(within), {"changed_files": [".github/workflows/ci.yml"]})
	reason_of(measured) == "higher_risk_tier"
}

# The rule does not lean on the agent block: facts with a size block and no agent block are held to it too.
test_size_is_read_without_an_agent_block if {
	facts := with_changes({"size": over})
	result_of(facts) == "needs_person"
	reason_of(facts) == "change_not_reviewable_whole"
}

# Facts written before 0.7.0 have no size block. A block that says "within the limits" changes no answer either.
test_facts_without_a_size_block_answer_as_before if {
	every changes in [
		{},
		{"tries": 2},
		{"scan": {"key_found": true}},
		{"scan": {"key_found": "no"}},
		{"changed_files": []},
		{"changed_files": [".github/workflows/ci.yml"]},
		{"checks": {"passed": false}, "review": {}},
		{"tries": 2, "checks": {"passed": false}, "review": {}},
		{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
		{"review": {"verdict": "approve", "commit": "0000000"}},
		{"review": {"verdict": "unsure"}},
		{"tries": 3},
		{"agent": done},
		{"agent": {}},
	] {
		before := gate.decision with input as with_changes(changes)
		after := gate.decision with input as object.union(with_changes(changes), {"size": within})
		before == after
	}
}

test_answer_is_one_of_four_whatever_the_size_block_says if {
	every size in [within, over, {}, null, {"within_limits": "true"}] {
		result_of(with_size(size)) in {"try_again", "would_merge", "needs_person", "refused"}
	}
}

# The answer says why in one fixed word. It carries no size and no id.
test_size_answer_holds_no_number_from_the_facts if {
	facts := with_size({"within_limits": false, "stopped_by": "review_over_limit", "review": {"characters": 67336, "limit": 60000}})
	d := gate.decision with input as facts
	text := json.marshal(d)
	not contains(text, "67336")
	object.keys(d) == {"result", "reason", "tier", "policy_version", "protections"}
}

# --- a target repo's own architecture check ---

# What the settings declare. The facts carry the flag and the mode, never the command.
required_check := {"required": true, "mode": "dedicated"}

advisory_check := {"required": false, "mode": "dedicated"}

# What the checks job reported, for the commit that is the head in `base`.
reported(result) := {"name": "architecture", "mode": "dedicated", "source": "factory_checks_job", "tested_commit": "a1b2c3d", "result": result}

declaring(declared) := with_changes({"agent": done, "size": within, "settings": {"checks": {"architecture": declared}}})

with_check(declared, observed) := object.union(declaring(declared), {"architecture_check": observed})

# The same run from a repo that declares nothing.
undeclared := with_changes({"agent": done, "size": within})

# One evaluation gives both words.
answer_of(facts) := [d.result, d.reason] if {
	d := gate.decision with input as facts
}

not_verified_answer := ["needs_person", "architecture_check_not_verified"]

# What the older rules read, in the forms that give each of their answers. Laid over the facts above.
other_facts := [
	{},
	{"tries": 2},
	{"checks": {"passed": false}},
	{"tries": 2, "checks": {"passed": false}},
	{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
	{"tries": 2, "review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
	{"review": {"verdict": "approve", "commit": "0000000"}},
	{"review": {"verdict": "unsure"}},
]

# Reports that are not a pass or a failure for the head. None of them is a failure the agent can fix.
not_verified := [
	reported("not_run"),
	reported("no_result"),
	reported("inconclusive"),
	reported("conflicting"),
	reported("unknown"),
	reported(""),
	reported("PASSED"),
	reported("pass"),
	reported(true),
	reported(null),
	object.remove(reported("passed"), ["result"]),
	object.union(reported("passed"), {"tested_commit": "0000000"}),
	object.union(reported("failed"), {"tested_commit": "0000000"}),
	object.union(reported("passed"), {"tested_commit": ""}),
	object.remove(reported("passed"), ["tested_commit"]),
	object.union(reported("passed"), {"name": "factory_check_command"}),
	object.remove(reported("passed"), ["name"]),
	object.union(reported("passed"), {"source": "target_repo_ci"}),
	object.remove(reported("failed"), ["source"]),
	object.union(reported("passed"), {"mode": "included"}),
	object.remove(reported("passed"), ["mode"]),
	{},
	null,
	"passed",
	[],
]

# One of each kind from the list above: missing, inconclusive, conflicting and stale.
some_not_verified := [reported("no_result"), reported("inconclusive"), reported("conflicting"), object.union(reported("passed"), {"tested_commit": "0000000"})]

test_required_check_that_passed_for_the_head_would_merge if {
	facts := with_check(required_check, reported("passed"))
	answer_of(facts) == ["would_merge", "low_risk_all_clear"]
	answer_of(object.union(facts, {"tries": 2})) == ["would_merge", "low_risk_all_clear"]
}

test_required_check_that_failed_is_sent_back_once if {
	first := with_check(required_check, reported("failed"))
	answer_of(first) == ["try_again", "architecture_check_failed"]
	answer_of(object.union(first, {"tries": 2})) == ["needs_person", "two_tries_used"]
}

# The check command passed and the reviewer approved. That is not enough when the required check failed.
test_required_check_that_failed_stops_an_approved_change if {
	facts := with_check(required_check, reported("failed"))
	facts.checks.passed == true
	facts.review.verdict == "approve"
	result_of(facts) != "would_merge"
}

# Both commands failed. The reason names the required check, and the run is still sent back only once.
test_required_check_failure_is_named_when_the_check_command_failed_too if {
	first := object.remove(object.union(with_check(required_check, reported("failed")), {"checks": {"passed": false}}), ["review"])
	answer_of(first) == ["try_again", "architecture_check_failed"]
	answer_of(object.union(first, {"tries": 2})) == ["needs_person", "two_tries_used"]
}

test_required_check_with_nothing_reported_needs_person if {
	facts := declaring(required_check)
	not "architecture_check" in object.keys(facts)
	answer_of(facts) == not_verified_answer
}

# Missing, stale, inconclusive and conflicting evidence, and a report that is not the one asked for.
# Every other fact here is all clear, so nothing but the check stands between these and "would merge".
test_required_check_that_is_not_verified_needs_person if {
	every observed in not_verified {
		answer_of(with_check(required_check, observed)) == not_verified_answer
	}
}

# The same on the second try: no report in the list is "would merge" there either, and none is "two tries used".
test_required_check_that_is_not_verified_needs_person_on_the_second_try if {
	every observed in not_verified {
		answer_of(object.union(with_check(required_check, observed), {"tries": 2})) == not_verified_answer
	}
}

# Never sent back to the agent, on the first try or the second, whatever the check command and the reviewer said.
test_required_check_that_is_not_verified_is_never_retried if {
	every observed in some_not_verified {
		every changes in other_facts {
			answer_of(object.union(with_check(required_check, observed), changes)) == not_verified_answer
		}
	}
}

test_required_check_with_nothing_reported_is_never_retried if {
	every changes in other_facts {
		answer_of(object.union(declaring(required_check), changes)) == not_verified_answer
	}
}

# A pass for the commit the job tested is not a pass for a head that moved, or for a head nobody could read.
test_required_check_is_held_to_the_head_commit if {
	moved := object.union(with_check(required_check, reported("passed")), {"head_commit": "b2c3d4e"})
	answer_of(moved) == not_verified_answer
	unread := object.remove(with_check(required_check, reported("passed")), ["head_commit"])
	answer_of(unread) == not_verified_answer
	empty := object.union(with_check(required_check, object.union(reported("passed"), {"tested_commit": ""})), {"head_commit": ""})
	answer_of(empty) == not_verified_answer
	not_text := object.union(with_check(required_check, object.union(reported("passed"), {"tested_commit": 7})), {"head_commit": 7})
	answer_of(not_text) == not_verified_answer
}

# The policy knows one way to run the check. A declaration in another mode is never met, whatever is reported for it.
test_required_check_in_a_mode_the_policy_does_not_know_needs_person if {
	declared := {"required": true, "mode": "included"}
	every observed in [reported("passed"), object.union(reported("passed"), {"mode": "included"}), object.union(reported("passed"), {"mode": "included", "source": "factory_check_command"})] {
		answer_of(with_check(declared, observed)) == not_verified_answer
	}
}

# A failure is never "would merge" either, whatever else is true.
test_required_check_that_failed_never_would_merge if {
	every changes in other_facts {
		result_of(object.union(with_check(required_check, reported("failed")), changes)) != "would_merge"
	}
}

# A pass of the required check is never enough alone. Every rule below it answers as it does without the check.
test_required_check_that_passed_leaves_the_other_rules_to_answer if {
	every changes in other_facts {
		without := gate.decision with input as object.union(undeclared, changes)
		passed := gate.decision with input as object.union(with_check(required_check, reported("passed")), changes)
		without == passed
	}
	failing := object.remove(object.union(with_check(required_check, reported("passed")), {"checks": {"passed": false}}), ["review"])
	answer_of(failing) == ["try_again", "checks_failed"]
	no_review := object.remove(with_check(required_check, reported("passed")), ["review"])
	answer_of(no_review) == ["needs_person", "no_review"]
}

test_key_found_wins_over_the_architecture_check if {
	every observed in [reported("passed"), reported("failed"), reported("conflicting")] {
		facts := object.union(with_check(required_check, observed), {"scan": {"key_found": true}})
		answer_of(facts) == ["refused", "key_in_change"]
	}
}

# Every rule that sends a change to a person whatever its checks say keeps its place and its reason.
test_earlier_rules_win_over_the_architecture_check if {
	every observed in [reported("passed"), reported("failed"), reported("conflicting")] {
		facts := with_check(required_check, observed)
		reason_of(object.remove(facts, ["scan"])) == "scan_result_missing"
		reason_of(object.union(facts, {"agent": object.union(done, {"job": "failure"})})) == "agent_run_interrupted"
		reason_of(object.union(facts, {"agent": object.union(done, {"hand_over_accepted": false})})) == "hand_over_not_accepted"
		reason_of(object.union(facts, {"size": over})) == "change_not_reviewable_whole"
		reason_of(object.union(facts, {"changed_files": []})) == "no_change"
		reason_of(object.union(facts, {"changed_files": ["src/forecast.py", "deploy/prod.yaml"]})) == "higher_risk_tier"
		reason_of(object.union(facts, {"tries": 3})) == "tries_not_valid"
		answer_of(object.union(facts, {"tries": 0})) == ["needs_person", "tries_not_valid"]
	}
}

# From 0.9.0 the size budget rule of 0.8.0 comes before the three architecture rules. A budget that is held
# sends a change above its second band, or one whose band is not known, to a person whatever the check
# reported. Such a change is never sent back for the check. A budget that is guidance, and a held budget
# the change is within, change no answer.
test_held_size_budget_wins_over_the_architecture_check if {
	thresholds := {"small": 100, "standard": 200, "explain": 400, "split": 800}
	every observed in [reported("passed"), reported("failed"), reported("conflicting"), {}] {
		facts := with_check(required_check, observed)
		every band in ["explain", "split", "oversize"] {
			held := {"mode": "enforce", "band": band, "production_lines": 900, "thresholds": thresholds}
			answer_of(object.union(facts, {"size_budget": held})) == ["needs_person", "over_size_budget"]
			answer_of(object.union(facts, {"tries": 2, "size_budget": held})) == ["needs_person", "over_size_budget"]
			answer_of(object.union(facts, {"size_budget": object.union(held, {"mode": "guidance"})})) == answer_of(facts)
		}
		answer_of(object.union(facts, {"size_budget": {"mode": "enforce"}})) == ["needs_person", "size_budget_not_known"]
		within_budget := {"mode": "enforce", "band": "standard", "production_lines": 150, "thresholds": thresholds}
		answer_of(object.union(facts, {"size_budget": within_budget})) == answer_of(facts)
	}
}

# A change to the settings file, or to a path the repo protects, is higher risk whatever the check reported.
test_change_to_the_settings_file_is_higher_risk_whatever_the_check_reported if {
	every observed in [reported("passed"), reported("failed"), reported("no_result")] {
		settings_file := object.union(with_check(required_check, observed), {"changed_files": ["src/forecast.py", ".code-factory.json"]})
		answer_of(settings_file) == ["needs_person", "higher_risk_tier"]
		guarded := object.union(with_check(required_check, observed), {
			"changed_files": ["src/forecast.py", "tools/check-layers.sh"],
			"settings": {"tiers": {"low": ["src/**", "tools/**"], "protected": ["tools/check-layers.sh"]}},
		})
		answer_of(guarded) == ["needs_person", "higher_risk_tier"]
	}
}

# An advisory declaration changes no answer: the same facts answer the same with it and without it.
test_advisory_check_changes_no_answer_whether_it_passed_or_failed if {
	every changes in other_facts {
		without := gate.decision with input as object.union(undeclared, changes)
		every observed in [reported("passed"), reported("failed")] {
			advisory := gate.decision with input as object.union(with_check(advisory_check, observed), changes)
			without == advisory
		}
	}
}

test_advisory_check_changes_no_answer_when_it_is_not_verified if {
	every changes in other_facts {
		without := gate.decision with input as object.union(undeclared, changes)
		nothing := gate.decision with input as object.union(declaring(advisory_check), changes)
		without == nothing
		every observed in [reported("conflicting"), object.union(reported("passed"), {"tested_commit": "0000000"})] {
			advisory := gate.decision with input as object.union(with_check(advisory_check, observed), changes)
			without == advisory
		}
	}
}

test_advisory_check_that_failed_does_not_stop_a_change if {
	answer_of(with_check(advisory_check, reported("failed"))) == ["would_merge", "low_risk_all_clear"]
}

# An advisory pass never turns a failing check command into a pass.
test_advisory_check_that_passed_does_not_pass_a_failing_check_command if {
	first := object.remove(object.union(with_check(advisory_check, reported("passed")), {"checks": {"passed": false}}), ["review"])
	answer_of(first) == ["try_again", "checks_failed"]
	answer_of(object.union(first, {"tries": 2})) == ["needs_person", "two_tries_used"]
}

# Only "required: false", exactly, is advisory. Any other declaration is held as required, and none of these is met.
test_declaration_that_does_not_say_advisory_is_held_as_required if {
	every declared in [{}, null, [], "advisory", false, {"mode": "dedicated"}, {"required": "false", "mode": "dedicated"}, {"required": 0, "mode": "dedicated"}, {"required": null, "mode": "dedicated"}, {"required": true}] {
		answer_of(declaring(declared)) == not_verified_answer
		answer_of(with_check(declared, reported("failed"))) in {not_verified_answer, ["try_again", "architecture_check_failed"]}
	}
	answer_of(with_check({"mode": "dedicated"}, reported("passed"))) == ["would_merge", "low_risk_all_clear"]
	answer_of(with_check({"required": "false", "mode": "dedicated"}, reported("failed"))) == ["try_again", "architecture_check_failed"]
}

# Facts written before 0.9.0, and facts from a repo that declares nothing, have no declaration.
# A report with no declaration is read by no rule.
test_report_without_a_declaration_changes_no_answer if {
	every changes in array.concat(other_facts, [{"scan": {"key_found": true}}, {"changed_files": [".github/workflows/ci.yml"]}]) {
		before := gate.decision with input as with_changes(changes)
		every observed in [reported("passed"), reported("failed")] {
			after := gate.decision with input as object.union(with_changes(changes), {"architecture_check": observed})
			before == after
		}
	}
}

# Settings that hold no declaration change nothing, whatever else is under "checks" and whatever form it has.
test_settings_without_a_declaration_answer_as_before if {
	every changes in [{}, {"tries": 2, "checks": {"passed": false}}, {"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}}, {"scan": {"key_found": true}}, {"changed_files": [".github/workflows/ci.yml"]}] {
		before := gate.decision with input as with_changes(changes)
		every checks in [{}, {"run": "make check"}, null, [], "architecture"] {
			after := gate.decision with input as object.union(with_changes(changes), {"settings": {"checks": checks}})
			before == after
		}
	}
}

test_answer_is_one_of_four_whatever_the_architecture_check_says if {
	every declared in [required_check, advisory_check, {}, null] {
		every observed in [reported("passed"), reported("failed"), reported("conflicting"), {}] {
			every changes in [{}, {"tries": 2, "checks": {"passed": false}}] {
				result_of(object.union(with_check(declared, observed), changes)) in {"try_again", "would_merge", "needs_person", "refused"}
			}
		}
	}
}

# The answer says why in one fixed word. It carries nothing from the report.
test_architecture_answer_holds_nothing_from_the_report if {
	observed := object.union(reported("conflicting"), {"reason": "accounts_differ", "tested_commit": "0f0f0f0", "log_tail": "MADE-UP-LOG-LINE"})
	d := gate.decision with input as with_check(required_check, observed)
	d.reason == "architecture_check_not_verified"
	text := json.marshal(d)
	not contains(text, "accounts_differ")
	not contains(text, "0f0f0f0")
	not contains(text, "MADE-UP-LOG-LINE")
	object.keys(d) == {"result", "reason", "tier", "policy_version", "protections"}
}
