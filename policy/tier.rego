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
# They are grouped by kind, so that the answer can name the kind a change met.
protected_paths := {
	"pipeline": [".github/**"],
	"policy": ["policy/**"],
	"factory_settings": [".code-factory.json"],
	"agent_instructions": [".claude/**", "AGENTS.md", "**/AGENTS.md", "CLAUDE.md", "**/CLAUDE.md"],
}

default of_change := "high"

# METADATA
# title: Low risk needs every file to qualify
# description: >-
#   One file outside the low-risk paths makes the whole change high risk. An empty
#   change is high risk. So does one file on an add-only path that is not plainly
#   new, anywhere in the change since the run began. So does one name on the target
#   repo's own protected list.
of_change := "low" if {
	count(input.changed_files) > 0
	every file in input.changed_files {
		is_low(file)
	}
	every entry in changes_on_add_only_paths {
		is_plainly_new(entry.path)
	}
	clear_of_the_repo_list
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
	some patterns in protected_paths
	some pattern in patterns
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
add_only_list_is_usable if list_is_usable(add_only_patterns)

list_is_usable(patterns) if {
	is_array(patterns)
	every pattern in patterns {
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

# METADATA
# title: The target repo's own protected paths
# description: >-
#   A target repo may list more paths that always go to a person. The list is optional.
#   It adds to the protected paths at the top of this file and takes none away. A name
#   on it is never low risk, whatever the low-risk list and the add-only list say.
repo_protected_patterns := object.get(input.settings.tiers, "protected", [])

# No list, or an empty one, asks for nothing.
clear_of_the_repo_list if repo_protected_patterns == []

# With a list, low risk needs three things. The gate can read the list. It has a sound
# account of the whole change since the run began. No name in that change is on the list.
clear_of_the_repo_list if {
	list_is_usable(repo_protected_patterns)
	whole_change_is_known
	not touches_the_repo_list
}

# On a second try, this try's own files are only part of the change. Without a sound
# account of the whole of it, the gate cannot say that the list was left alone.
whole_change_is_known if {
	is_array(input.changes_from_base)
	one_entry_for_each_path
	every entry in input.changes_from_base {
		is_plain_name(entry.path)
		is_plain_name(object.get(entry, "copy_of", entry.path))
	}
}

is_plain_name(name) if {
	is_string(name)
	not is_odd_path(name)
}

# Every name the change touches: this try's own files, and everything that happened since
# the run began. There a rename gives two entries, one for the old name and one for the
# new. A copy gives one entry, and it says which file the copy was made from.
names_in_the_change contains file if some file in input.changed_files

names_in_the_change contains entry.path if some entry in input.changes_from_base

names_in_the_change contains entry.copy_of if some entry in input.changes_from_base

touches_the_repo_list if {
	some name in names_in_the_change
	on_the_repo_list(name)
}

on_the_repo_list(name) if {
	some pattern in repo_protected_patterns
	glob.match(pattern, ["/"], name)
}

# METADATA
# title: The kinds of protection a change met
# description: >-
#   For the record: which kinds of protected path the change touches. It gives the
#   names of kinds, never the names of files and never what is in them. The built-in
#   kinds are read from this try's own files, as the tier is. The kind "repo_list" is
#   the target repo's own list, read from the whole change.
protections_met contains kind if {
	some file in input.changed_files
	some kind, patterns in protected_paths
	some pattern in patterns
	glob.match(pattern, ["/"], file)
}

protections_met contains "repo_list" if touches_the_repo_list
