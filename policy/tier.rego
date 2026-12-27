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
# description: >-
#   One file outside the low-risk paths makes the whole change high risk. An empty
#   change is high risk. So does one file on an add-only path that is not plainly
#   new, anywhere in the change since the run began.
of_change := "low" if {
	count(input.changed_files) > 0
	every file in input.changed_files {
		is_low(file)
	}
	every entry in changes_on_add_only_paths {
		is_plainly_new(entry.path)
	}
}

is_low(file) if {
	not is_protected(file)
	not is_odd_path(file)
	some pattern in input.settings.tiers.low
	glob.match(pattern, ["/"], file)
	add_only_list_is_usable
	fits_add_only(file)
}

is_protected(file) if {
	some pattern in protected_paths
	glob.match(pattern, ["/"], file)
}

# A path that could point outside the place it appears to be in is never low risk.
is_odd_path(file) if contains(file, "..")

is_odd_path(file) if startswith(file, "/")

is_odd_path(file) if contains(file, "\\")

# METADATA
# title: Add-only paths
# description: >-
#   A target repo may list paths where only a new file is low risk. The list is
#   optional. It narrows the low-risk paths. It never makes a path low risk by itself.
add_only_patterns := object.get(input.settings.tiers, "add_only", [])

# A list that is there but cannot be read makes nothing low risk. Every entry has to be
# a pattern the matcher accepts: a broken one would match nothing, and so guard nothing.
add_only_list_is_usable if {
	is_array(add_only_patterns)
	every pattern in add_only_patterns {
		is_boolean(glob.match(pattern, ["/"], ""))
	}
}

fits_add_only(file) if not on_add_only_path(file)

fits_add_only(file) if is_plainly_new(file)

on_add_only_path(file) if {
	some pattern in add_only_patterns
	glob.match(pattern, ["/"], file)
}

# The whole change since the run began, not only this try's part of it. On a second
# try, input.changed_files holds only what that try changed.
changes_on_add_only_paths := [entry |
	some entry in input.changes_from_base
	on_add_only_path(entry.path)
]

# METADATA
# title: Plainly new files
# description: >-
#   The proof is the file's entry in the change as measured against the commit the run
#   started from: added, an ordinary file that cannot be run, and text. A changed,
#   deleted or renamed file, a link, a changed mode, a binary file and a file with no
#   entry all lack that proof. What is not known is never low risk.
plainly_new_files := {entry.path |
	one_entry_for_each_path
	some entry in input.changes_from_base
	entry.status == "A"
	entry.old_mode == "000000"
	entry.new_mode == "100644"
	entry.binary == false
}

# Two entries for one path would be two accounts of one file, and an entry with no path is
# an account of nothing. Either way the list is not sound, and it proves nothing.
one_entry_for_each_path if {
	paths := {entry.path | some entry in input.changes_from_base}
	count(paths) == count(input.changes_from_base)
}

is_plainly_new(file) if file in plainly_new_files
