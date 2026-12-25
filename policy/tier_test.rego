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
