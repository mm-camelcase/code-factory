package factory.gate_size_budget_test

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

bands := ["small", "standard", "explain", "split", "oversize"]

# The bands a repo's budget lets through without a person, and the ones it does not.
normal_bands := ["small", "standard"]

person_bands := ["explain", "split", "oversize"]

budget(mode, band) := {"mode": mode, "band": band, "production_lines": 250, "thresholds": {"small": 100, "standard": 200, "explain": 400, "split": 800}}

with_budget(block) := object.union(clear, {"size_budget": block})

result_of(facts) := result if {
	result := gate.decision.result with input as facts
}

reason_of(facts) := reason if {
	reason := gate.decision.reason with input as facts
}

# Other things that can be true of a run. Each gets some answer from the older rules.
other_facts := [
	{},
	{"tries": 2},
	{"scan": {"key_found": true}},
	{"scan": {"key_found": "no"}},
	{"agent": {"job": "failure"}},
	{"size": {"within_limits": false, "stopped_by": "review_over_limit"}},
	{"changed_files": []},
	{"changed_files": [".github/workflows/ci.yml"]},
	{"changed_files": ["deploy/prod.yaml"]},
	{"tries": 3},
	{"checks": {"passed": false}, "review": {}},
	{"tries": 2, "checks": {"passed": false}, "review": {}},
	{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
	{"review": {"verdict": "approve", "commit": "0000000"}},
	{"review": {}},
]

# --- guidance: the default. It is shown, and it changes no answer ---

test_guidance_changes_no_answer_in_any_band if {
	every changes in other_facts {
		every band in bands {
			before := gate.decision with input as object.union(clear, changes)
			after := gate.decision with input as object.union(with_budget(budget("guidance", band)), changes)
			before == after
		}
	}
}

test_guidance_changes_no_answer_when_the_band_is_not_known if {
	every changes in other_facts {
		before := gate.decision with input as object.union(clear, changes)
		after := gate.decision with input as object.union(with_budget({"mode": "guidance", "counted": false, "why": "file_without_line_count"}), changes)
		before == after
	}
}

test_large_change_under_guidance_would_merge if {
	facts := with_budget(budget("guidance", "oversize"))
	result_of(facts) == "would_merge"
	reason_of(facts) == "low_risk_all_clear"
}

# --- facts with no block at all: written before 0.8.0, or by a try that left no count ---

test_facts_without_a_size_budget_block_answer_as_before if {
	not "size_budget" in object.keys(clear)
	result_of(clear) == "would_merge"
	reason_of(clear) == "low_risk_all_clear"
	reason_of(object.union(clear, {"checks": {"passed": false}, "review": {}})) == "checks_failed"
	reason_of(object.union(clear, {"changed_files": ["deploy/prod.yaml"]})) == "higher_risk_tier"
}

# --- enforcement: the repo has asked for it ---

test_enforced_budget_lets_the_normal_bands_through_unchanged if {
	every changes in other_facts {
		every band in normal_bands {
			before := gate.decision with input as object.union(clear, changes)
			after := gate.decision with input as object.union(with_budget(budget("enforce", band)), changes)
			before == after
		}
	}
}

test_enforced_budget_sends_a_change_over_it_to_a_person if {
	every band in person_bands {
		facts := with_budget(budget("enforce", band))
		result_of(facts) == "needs_person"
		reason_of(facts) == "over_size_budget"
	}
}

# The same large change, under guidance and under enforcement.
test_the_same_change_under_guidance_and_under_enforcement if {
	result_of(with_budget(budget("guidance", "split"))) == "would_merge"
	result_of(with_budget(budget("enforce", "split"))) == "needs_person"
	reason_of(with_budget(budget("enforce", "split"))) == "over_size_budget"
}

# A band that is not known is never read as a small one.
test_enforced_budget_with_no_known_band_needs_person if {
	every block in [
		{"mode": "enforce"},
		{"mode": "enforce", "counted": false, "why": "file_without_line_count"},
		{"mode": "enforce", "band": "tiny"},
		{"mode": "enforce", "band": ""},
		{"mode": "enforce", "band": null},
		{"mode": "enforce", "band": 1},
		{"mode": "enforce", "band": ["small"]},
		{"mode": "enforce", "production_lines": 0},
	] {
		result_of(with_budget(block)) == "needs_person"
		reason_of(with_budget(block)) == "size_budget_not_known"
	}
}

# A block that does not say "guidance", exactly, is held to the budget. A missing fact is not good news.
test_block_that_does_not_say_guidance_is_held_to_the_budget if {
	every block in [{}, null, [], "guidance", {"mode": "Guidance"}, {"mode": true}, {"mode": null}, {"band": "oversize"}] {
		result_of(with_budget(block)) == "needs_person"
	}
	reason_of(with_budget({})) == "size_budget_not_known"
	reason_of(with_budget(null)) == "size_budget_not_known"
	reason_of(with_budget({"band": "oversize"})) == "over_size_budget"
	reason_of(with_budget({"mode": "unknown", "band": "explain"})) == "over_size_budget"

	# With a normal band and no mode, there is nothing to hold it for.
	result_of(with_budget({"band": "small"})) == "would_merge"
}

# Never sent back to the agent, on the first try or the second, whatever the checks and the reviewer said.
test_change_over_the_budget_is_never_retried if {
	every changes in [
		{"tries": 1},
		{"tries": 2},
		{"checks": {"passed": false}, "review": {}},
		{"tries": 2, "checks": {"passed": false}, "review": {}},
		{"review": {"verdict": "changes_requested", "commit": "a1b2c3d"}},
		{"review": {"verdict": "approve", "commit": "0000000"}},
		{"review": {}},
	] {
		facts := object.union(with_budget(budget("enforce", "explain")), changes)
		result_of(facts) == "needs_person"
		reason_of(facts) == "over_size_budget"
		unknown := object.union(with_budget({"mode": "enforce"}), changes)
		result_of(unknown) == "needs_person"
		reason_of(unknown) == "size_budget_not_known"
	}
}

# --- the older rules still come first. The budget waives none of them ---

over := with_budget(budget("enforce", "oversize"))

test_key_found_wins_over_the_budget if {
	facts := object.union(over, {"scan": {"key_found": true}})
	result_of(facts) == "refused"
	reason_of(facts) == "key_in_change"
}

test_missing_scan_result_wins_over_the_budget if {
	reason_of(object.remove(over, ["scan"])) == "scan_result_missing"
}

test_agent_step_wins_over_the_budget if {
	reason_of(object.union(over, {"agent": {"job": "failure"}})) == "agent_run_interrupted"
	reason_of(object.union(over, {"agent": {"job": "success", "hand_over_accepted": false}})) == "hand_over_not_accepted"
}

test_hard_size_limit_wins_over_the_budget if {
	every mode in ["guidance", "enforce"] {
		every band in bands {
			facts := object.union(with_budget(budget(mode, band)), {"size": {"within_limits": false, "stopped_by": "review_over_limit"}})
			result_of(facts) == "needs_person"
			reason_of(facts) == "change_not_reviewable_whole"
		}
	}
}

test_no_change_wins_over_the_budget if {
	reason_of(object.union(over, {"changed_files": []})) == "no_change"
}

test_tries_that_are_not_valid_win_over_the_budget if {
	reason_of(object.union(over, {"tries": 3})) == "tries_not_valid"
}

# A tiny change to a protected path goes to a person for the path, in every band and in both modes.
test_protected_path_referral_is_never_suppressed if {
	every mode in ["guidance", "enforce"] {
		every band in bands {
			facts := object.union(with_budget(budget(mode, band)), {"changed_files": [".github/workflows/ci.yml"]})
			d := gate.decision with input as facts
			d.result == "needs_person"
			d.reason == "higher_risk_tier"
			d.tier == "high"
			d.protections == ["pipeline"]
		}
	}
}

test_repo_protected_list_referral_is_never_suppressed if {
	guarded := {
		"changed_files": ["tests/arch/test_layers.py"],
		"changes_from_base": [{"path": "tests/arch/test_layers.py", "status": "M", "old_mode": "100644", "new_mode": "100644", "binary": false}],
		"settings": {"tiers": {"low": ["src/**", "tests/**"], "protected": ["tests/arch/**"]}},
	}
	every block in [budget("enforce", "small"), budget("enforce", "oversize"), budget("guidance", "small"), {"mode": "enforce"}] {
		d := gate.decision with input as object.union(with_budget(block), guarded)
		d.result == "needs_person"
		d.reason == "higher_risk_tier"
		d.protections == ["repo_list"]
	}
}

# --- the risk tier is worked out from the paths. The size never moves it ---

test_risk_tier_is_the_same_in_every_band_and_mode if {
	every mode in ["guidance", "enforce"] {
		every band in bands {
			low := gate.decision with input as with_budget(budget(mode, band))
			low.tier == "low"
			high := gate.decision with input as object.union(with_budget(budget(mode, band)), {"changed_files": ["deploy/prod.yaml"]})
			high.tier == "high"
		}
	}
}

# --- the answer itself ---

test_answer_is_one_of_four_whatever_the_size_budget_block_says if {
	every block in [budget("guidance", "small"), budget("enforce", "oversize"), {}, null, {"mode": "enforce"}, "enforce"] {
		result_of(with_budget(block)) in {"try_again", "would_merge", "needs_person", "refused"}
	}
}

# The answer says why in one fixed word. It carries no count and no threshold.
test_size_budget_answer_holds_no_number_from_the_facts if {
	facts := with_budget({"mode": "enforce", "band": "split", "production_lines": 4321, "thresholds": {"small": 111, "standard": 222, "explain": 333, "split": 5555}})
	d := gate.decision with input as facts
	text := json.marshal(d)
	not contains(text, "4321")
	not contains(text, "5555")
	object.keys(d) == {"result", "reason", "tier", "policy_version", "protections"}
}
