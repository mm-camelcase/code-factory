# Map for agents

A short map, not a manual. Read the README first.

## What is where

- `policy/` is the gate. `gate.rego` decides, `tier.rego` works out risk from file paths, `*_test.rego` are the tests.
- `factory/stages.json` holds the steps, what each may do, and each one's status word.
- `factory/cases.json` holds the example runs and the facts the gate sees in each.
- `scripts/build.mjs` runs the policy on the examples and writes `docs/data.js`, `docs/flow-*.svg` and the status table in the README.
- `docs/index.html` is the diagram. It reads `docs/data.js` and holds no facts of its own.
- `docs/provenance.md` lists the public source for every design choice.

## Commands

- Test the policy: `opa test policy/ -v`
- Check form and format: `opa check --strict policy/` and `opa fmt --fail --list policy/`
- Rebuild the generated files: `node scripts/build.mjs`
- Check they are up to date: `node scripts/build.mjs --check`

## Rules

- Never edit `docs/data.js`, `docs/flow-*.svg` or the README status table by hand. Change the source file and rebuild.
- A rule change needs a test, a new `policy_version` in `gate.rego`, and a line in `policy/CHANGELOG.md` that says what caused it.
- A step's status stays "not done" until the files that build it exist. The status words are fixed: see `status_words` in `factory/stages.json`.
- Nothing may claim that a run has happened until one has. Dots are illustrations until then.
- Never write "autonomous", "no human involved" or "self-running". Never say the security was independently tested.
- A new design choice needs a public source in `docs/provenance.md`. If there is none, leave the feature out.
- Changes under `policy/` and `.github/` are always for the owner to approve.
