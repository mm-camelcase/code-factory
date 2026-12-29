# One command that checks everything. CI runs the same one: .github/workflows/policy.yml.
# Needs OPA 1.20 or later and Node 20 or later. To name an opa that is not on the PATH:
#   make check OPA=/full/path/to/opa

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c

OPA ?= opa
# The pipeline's tests and scripts/build.mjs read OPA from the environment.
export OPA

.PHONY: check
check:
	@echo "== The policy is well formed"
	"$(OPA)" check --strict policy/
	@echo "== The policy is formatted"
	"$(OPA)" fmt --fail --list policy/
	@echo "== The policy tests pass"
	"$(OPA)" test policy/ -v
	@echo "== The tests reach every line of the policy"
	"$(OPA)" test policy/ --coverage --threshold 100 > /dev/null
	@echo "== The pipeline's own tests pass, and none is skipped"
	@# The gate tests skip themselves when they cannot run OPA. A skipped test fails this step.
	node --test pipeline/test/*.test.mjs | awk '{ print } / skipped 0$$/ { none = 1 } \
	  END { if (!none) { print "A test was skipped, or the count of skipped tests is missing."; exit 1 } }'
	@echo "== The diagram matches the policy and the data files"
	node scripts/build.mjs --check
