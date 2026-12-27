package factory.tier_test

import data.factory.tier

settings := {"tiers": {"low": ["src/**", "tests/**", "docs/**", "README.md"]}}

tier_of(files) := found if {
	found := tier.of_change with input as {"changed_files": files, "settings": settings}
}

test_files_on_low_paths_are_low if {
	tier_of(["src/forecast.py", "tests/unit/test_forecast.py", "README.md"]) == "low"
}

test_nested_folders_match if {
	tier_of(["docs/guides/setup/install.md"]) == "low"
}

test_one_file_elsewhere_makes_it_high if {
	tier_of(["src/forecast.py", "deploy/prod.yaml"]) == "high"
}

test_unlisted_file_at_the_top_is_high if {
	tier_of(["package.json"]) == "high"
}

test_empty_change_is_high if {
	tier_of([]) == "high"
}

test_missing_file_list_is_high if {
	tier.of_change == "high" with input as {"settings": settings}
}

test_missing_settings_is_high if {
	tier.of_change == "high" with input as {"changed_files": ["src/forecast.py"]}
}

test_pipeline_files_are_high if {
	tier_of([".github/workflows/factory.yml"]) == "high"
}

test_policy_folder_is_high if {
	tier_of(["policy/gate.rego"]) == "high"
}

test_settings_file_is_high if {
	tier_of([".code-factory.json"]) == "high"
}

# A target repo cannot list the pipeline's own files as low risk.
test_protected_paths_beat_the_settings if {
	loose := {"tiers": {"low": ["**", ".github/**", "policy/**", ".code-factory.json"]}}
	every file in [".github/workflows/factory.yml", "policy/gate.rego", ".code-factory.json"] {
		tier.of_change == "high" with input as {"changed_files": [file], "settings": loose}
	}
}

test_path_that_climbs_out_is_high if {
	tier_of(["src/../policy/gate.rego"]) == "high"
}

test_absolute_path_is_high if {
	tier_of(["/src/forecast.py"]) == "high"
}

test_backslash_path_is_high if {
	tier_of(["src\\forecast.py"]) == "high"
}

test_a_name_that_only_starts_like_a_low_path_is_high if {
	tier_of(["src-old/forecast.py"]) == "high"
}

# --- files that steer the agent ---

test_agent_settings_folder_is_high if {
	tier_of([".claude/settings.json"]) == "high"
}

test_agent_rule_files_at_the_top_are_high if {
	tier_of(["AGENTS.md"]) == "high"
	tier_of(["CLAUDE.md"]) == "high"
}

test_agent_rule_files_in_a_low_folder_are_high if {
	tier_of(["src/AGENTS.md"]) == "high"
	tier_of(["docs/guides/CLAUDE.md"]) == "high"
}

test_a_name_that_only_ends_like_a_rule_file_is_low if {
	tier_of(["docs/NOT-AGENTS.md"]) == "low"
}

# --- add-only paths: only a plainly new file is low risk there ---

add_only_settings := {"tiers": {"low": ["src/**", "README.md"], "add_only": ["src/test/**"]}}

# What the pipeline says about a newly added, ordinary text file.
new_file(path) := {"path": path, "status": "A", "old_mode": "000000", "new_mode": "100644", "binary": false}

changed_file(path) := {"path": path, "status": "M", "old_mode": "100644", "new_mode": "100644", "binary": false}

add_only_tier(files, changes) := found if {
	found := tier.of_change with input as {
		"changed_files": files,
		"changes_from_base": changes,
		"settings": add_only_settings,
	}
}

# One file on an add-only path, with one entry about it that differs from a new file's entry.
tier_with_entry(changes) := add_only_tier(
	["src/test/GuardTest.java"],
	[object.union(new_file("src/test/GuardTest.java"), changes)],
)

tier_with_list(add_only) := found if {
	settings := {"tiers": {"low": ["src/**"], "add_only": add_only}}
	found := tier.of_change with input as {
		"changed_files": ["src/main/App.java"],
		"changes_from_base": [changed_file("src/main/App.java")],
		"settings": settings,
	}
}

test_new_file_on_an_add_only_path_is_low if {
	add_only_tier(["src/test/NewTest.java"], [new_file("src/test/NewTest.java")]) == "low"
}

test_changed_file_on_an_add_only_path_is_high if {
	add_only_tier(["src/test/GuardTest.java"], [changed_file("src/test/GuardTest.java")]) == "high"
}

test_deleted_file_on_an_add_only_path_is_high if {
	tier_with_entry({"status": "D", "old_mode": "100644", "new_mode": "000000"}) == "high"
}

test_file_renamed_out_of_an_add_only_path_is_high if {
	changes := [
		{"path": "src/test/GuardTest.java", "status": "R", "old_mode": "100644", "new_mode": "000000", "binary": false},
		{"path": "src/main/Guard.java", "status": "R", "old_mode": "000000", "new_mode": "100644", "binary": false},
	]
	add_only_tier(["src/main/Guard.java", "src/test/GuardTest.java"], changes) == "high"
}

test_file_renamed_into_an_add_only_path_is_high if {
	changes := [
		{"path": "src/main/Helper.java", "status": "R", "old_mode": "100644", "new_mode": "000000", "binary": false},
		{"path": "src/test/HelperTest.java", "status": "R", "old_mode": "000000", "new_mode": "100644", "binary": false},
	]
	add_only_tier(["src/main/Helper.java", "src/test/HelperTest.java"], changes) == "high"
}

test_file_that_changed_type_on_an_add_only_path_is_high if {
	tier_with_entry({"status": "T", "old_mode": "100644", "new_mode": "120000"}) == "high"
}

test_new_file_that_can_be_run_is_high if {
	tier_with_entry({"new_mode": "100755"}) == "high"
}

test_new_link_is_high if {
	tier_with_entry({"new_mode": "120000"}) == "high"
}

test_new_submodule_is_high if {
	tier_with_entry({"new_mode": "160000"}) == "high"
}

test_added_file_with_an_earlier_mode_is_high if {
	tier_with_entry({"old_mode": "100644"}) == "high"
}

test_new_binary_file_is_high if {
	tier_with_entry({"binary": true}) == "high"
}

test_binary_answer_that_is_not_true_or_false_is_high if {
	tier_with_entry({"binary": "false"}) == "high"
}

test_entry_that_does_not_say_whether_it_is_binary_is_high if {
	entry := object.remove(new_file("src/test/NewTest.java"), ["binary"])
	add_only_tier(["src/test/NewTest.java"], [entry]) == "high"
}

test_no_entry_for_a_file_on_an_add_only_path_is_high if {
	add_only_tier(["src/test/NewTest.java"], [new_file("src/test/OtherTest.java")]) == "high"
	add_only_tier(["src/test/NewTest.java"], []) == "high"
}

test_no_change_list_at_all_is_high_on_an_add_only_path if {
	tier.of_change == "high" with input as {"changed_files": ["src/test/NewTest.java"], "settings": add_only_settings}
}

test_two_entries_for_one_file_are_no_proof if {
	changes := [new_file("src/test/NewTest.java"), new_file("src/test/NewTest.java")]
	add_only_tier(["src/test/NewTest.java"], changes) == "high"
}

# A list that is not sound proves nothing, for any file in it.
test_two_entries_for_another_file_are_no_proof_either if {
	changes := [new_file("src/test/NewTest.java"), new_file("src/main/App.java"), changed_file("src/main/App.java")]
	add_only_tier(["src/test/NewTest.java", "src/main/App.java"], changes) == "high"
}

test_entry_with_no_path_spoils_the_list if {
	changes := [new_file("src/test/NewTest.java"), {"status": "M", "old_mode": "100644", "new_mode": "100644", "binary": false}]
	add_only_tier(["src/test/NewTest.java"], changes) == "high"
}

test_change_list_that_is_not_a_list_is_no_proof if {
	add_only_tier(["src/test/NewTest.java"], "A src/test/NewTest.java") == "high"
}

test_file_off_the_add_only_paths_may_still_change if {
	add_only_tier(["src/main/App.java", "README.md"], [changed_file("src/main/App.java"), changed_file("README.md")]) == "low"
}

test_file_off_the_add_only_paths_needs_no_entry if {
	tier.of_change == "low" with input as {"changed_files": ["src/main/App.java"], "settings": add_only_settings}
}

test_new_test_with_a_change_elsewhere_is_low if {
	changes := [changed_file("src/main/App.java"), new_file("src/test/NewTest.java")]
	add_only_tier(["src/main/App.java", "src/test/NewTest.java"], changes) == "low"
}

test_new_test_with_a_changed_test_is_high if {
	changes := [changed_file("src/test/GuardTest.java"), new_file("src/test/NewTest.java")]
	add_only_tier(["src/test/GuardTest.java", "src/test/NewTest.java"], changes) == "high"
}

test_new_test_with_a_file_outside_the_low_paths_is_high if {
	changes := [new_file("pom.xml"), new_file("src/test/NewTest.java")]
	add_only_tier(["pom.xml", "src/test/NewTest.java"], changes) == "high"
}

# The list narrows the low-risk paths. It cannot add to them.
test_add_only_path_that_is_not_a_low_path_stays_high if {
	settings := {"tiers": {"low": ["src/**"], "add_only": ["tests/**"]}}
	tier.of_change == "high" with input as {
		"changed_files": ["tests/NewTest.java"],
		"changes_from_base": [new_file("tests/NewTest.java")],
		"settings": settings,
	}
}

test_protected_paths_beat_the_add_only_list if {
	settings := {"tiers": {"low": ["**"], "add_only": [".github/**", "policy/**", "**/AGENTS.md"]}}
	every file in [".github/workflows/new.yml", "policy/new.rego", "docs/AGENTS.md"] {
		tier.of_change == "high" with input as {
			"changed_files": [file],
			"changes_from_base": [new_file(file)],
			"settings": settings,
		}
	}
}

# The second try's own list holds only what that try changed. The entries are measured
# against the commit the run started from, and they cover the whole change so far.
test_second_try_is_judged_on_the_whole_change if {
	changes := [changed_file("src/main/App.java"), changed_file("src/test/GuardTest.java")]
	add_only_tier(["src/main/App.java"], changes) == "high"
}

test_second_try_that_leaves_a_new_file_alone_is_low if {
	changes := [changed_file("src/main/App.java"), new_file("src/test/NewTest.java")]
	add_only_tier(["src/main/App.java"], changes) == "low"
}

# --- a settings file without the list behaves as before ---

test_without_the_list_a_changed_test_is_still_low if {
	tier.of_change == "low" with input as {
		"changed_files": ["tests/unit/test_forecast.py"],
		"changes_from_base": [changed_file("tests/unit/test_forecast.py")],
		"settings": settings,
	}
}

test_an_empty_list_guards_nothing if {
	tier_with_list([]) == "low"
}

test_a_list_for_other_paths_leaves_this_file_alone if {
	tier_with_list(["src/test/**"]) == "low"
}

# --- a list that cannot be read makes nothing low risk ---

test_list_that_is_not_a_list_makes_nothing_low if {
	tier_with_list("src/test/**") == "high"
	tier_with_list(null) == "high"
	tier_with_list({"paths": ["src/test/**"]}) == "high"
}

test_list_with_an_entry_that_is_not_text_makes_nothing_low if {
	tier_with_list(["src/test/**", 7]) == "high"
}

# A broken pattern would match nothing, and so guard nothing.
test_list_with_a_broken_pattern_makes_nothing_low if {
	tier_with_list(["src/test/**", "src/[test/**"]) == "high"
}
