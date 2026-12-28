#!/bin/sh
# This repo's general check command: its unit checks. It does not run the architecture check.
# That one is a command of its own in the settings file, so it runs once per try, not twice.
set -eu
if [ -n "${FIXTURE_CALLS:-}" ]; then echo "general" >> "$FIXTURE_CALLS"; fi
node test/quote.check.mjs
