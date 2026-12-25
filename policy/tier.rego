# METADATA
# title: Risk tier of a change
# description: >-
#   Works out how risky a change is from the files it touches. A change is low risk
#   only when every file sits on a path the target repo has listed as low risk.
#   Anything else is high risk and goes to a person.
package factory.tier

# Paths that are always high risk, whatever the target repo's settings say.
# These are the files that control the pipeline itself, and the files that steer
# the coding agent. A second try starts from the first try's files, so the agent
# must not be able to rewrite its own instructions on the way.
protected_paths := [
	".github/**",
	"policy/**",
	".code-factory.json",
	".claude/**",
	"AGENTS.md",
	"**/AGENTS.md",
	"CLAUDE.md",
	"**/CLAUDE.md",
]

default of_change := "high"

# METADATA
# title: Low risk needs every file to qualify
# description: One file outside the low-risk paths makes the whole change high risk. An empty change is high risk.
of_change := "low" if {
	count(input.changed_files) > 0
	every file in input.changed_files {
		is_low(file)
	}
}

is_low(file) if {
	not is_protected(file)
	not is_odd_path(file)
	some pattern in input.settings.tiers.low
	glob.match(pattern, ["/"], file)
}

is_protected(file) if {
	some pattern in protected_paths
	glob.match(pattern, ["/"], file)
}

# A path that could point outside the place it appears to be in is never low risk.
is_odd_path(file) if contains(file, "..")

is_odd_path(file) if startswith(file, "/")

is_odd_path(file) if contains(file, "\\")
