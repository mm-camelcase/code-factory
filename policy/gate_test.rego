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
