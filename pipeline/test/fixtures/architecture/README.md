# Fixtures for the architecture check tests

Used only by [`pipeline/test/architecture-check.test.mjs`](../../architecture-check.test.mjs). Everything here is made up.

Nothing here is a run or a rehearsal, and none of it is one of the illustrations in `factory/cases.json`.

## What it is

`repo/` is a small target repo at the commit a run starts from. It uses the shell and Node built-ins only, so it runs wherever the tests do.

| Path | What it holds |
| --- | --- |
| `repo/.code-factory.json` | The settings: a check command, a required architecture check as a command of its own, and a protected list that covers the check's files. |
| `repo/layers.json` | The repo's own rule: no file in the `core` layer may import a file in the `app` layer. |
| `repo/src/core/`, `repo/src/app/` | Two layers. `app` imports `core`, which is the allowed direction. |
| `repo/tools/check-layers.mjs` | The architecture check. It reads the source files as text and runs none of them. It ends with exit status 1 when a file breaks the rule, and also when it examined no file at all. |
| `repo/tools/run-checks.sh` | The general check command: the unit checks. It does not run the architecture check, so that runs once per try. |
| `repo/test/quote.check.mjs` | The unit checks, as a plain script. `node --test` inside another `node --test` runs no test, so the fixture does not use it. |

The rule belongs to the fixture repo. The factory does not read `layers.json` and knows nothing about layers. It runs the command the settings name and reads its exit status.

## What the tests do with it

Each test copies `repo/` to a new folder, commits it, and reads the settings from that commit with the pipeline's own entry point. A change is then made and committed on top. The tests take the checks job's and the gate job's own step lines out of `.github/workflows/try.yml` and run them on that copy, with a stand-in for the GitHub command line, and ask the real policy.

The changes are written in the test file, not kept here as patches:

- an allowed dependency: a new file in `app` that imports `core`
- a forbidden dependency: a new file in `core` that imports `app`
- a change that moves the only `core` file away, so the check examines nothing
- a change whose unit checks rewrite or remove the architecture step's result file
- a change that edits the settings file to relax its own requirement
- a change that rewrites the check's own script

Both commands append one line to the file named in `FIXTURE_CALLS`, when it is set. The tests count those lines to show that each command ran once per try.

That is a test on one machine. It is not a run on GitHub.
