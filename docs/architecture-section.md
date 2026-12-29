# An architecture section for a repo's guide

A short section to copy into a repo's own guide and fill in. The guide is usually `AGENTS.md`. It answers three questions for a contributor, whether a person or a coding agent: where does a change belong, which imports are forbidden, and how do I prove a boundary holds.

It is optional. The repo owns the answers, and its owner writes them by hand. A repo with the factory installed works the same without the section.

## What the factory does with it

The factory does not read the section, run it or enforce it. No rule in the gate looks at it. Installing the factory adds nothing to a repo's guide.

Five things the factory does today come near it:

- **The agent is told to read the guide.** Its prompt says: "If the repository has an AGENTS.md file, read it first and follow it." See [`pipeline/lib/prompt.mjs`](../pipeline/lib/prompt.mjs). Nothing checks that it did.
- **The check step runs the repo's check command.** That is `checks.run` in `.code-factory.json`. If the boundary check is part of that command, a break it catches fails the run's checks, and failed checks never get "would merge". If it is not part of that command, no step of a run looks at the boundary, unless the repo names it as its architecture check.
- **The check step can run the boundary check as a command of its own.** That is `checks.architecture` in `.code-factory.json`. The factory runs the command the repo named, before the check command, and reads its exit status. When the settings say it is required, a change gets "would merge" only when that command passed for the pull request's head. The factory still does not read the section, and it does not know the rule. See [`architecture-check.md`](architecture-check.md). It has been through rehearsals only: twelve on 29 December 2026. No real run has gone through it.
- **A change to `AGENTS.md` goes to a person.** The file is on the gate's fixed list of protected paths, in [`policy/tier.rego`](../policy/tier.rego). A run that changes it never gets "would merge".
- **The file that holds the check is judged by its path, like any other file.** If it sits on a path in `tiers.low`, a run can edit the check and still get "would merge". To send such an edit to a person, keep the file off that list, or list its path under `tiers.add_only`, where only a new file counts as low risk. See [Install it in a repo](../README.md#install-it-in-a-repo).

## The section

```markdown
## Architecture

- Modules and responsibilities: each module, and the one job it owns.
- Allowed dependencies: the arrows, and what an arrow means.
- Forbidden dependencies: one real counterexample, and what to do instead.
- Exceptions: each one, why it is there, how far it reaches and who reviews a new one.
- Enforcement: the check, the command that runs it, its source file and what a failure prints. Or the word "unconfigured".
- New modules: what to change, so the map and its check change together.
```

Replace the words after each colon with the repo's own answers.

- **Keep it short.** It is a map. If the repo has a longer architecture document, link to it and do not copy it in.
- **Say which file is the rule.** Where a check exists, its source file is the rule that runs, and the section points to it. Where no check exists, the section is the only source. Say so.
- **Say where a new module goes.** Name what must change with it: a line in the section and a line in the check, in the same change.
- **Name who reviews an exception.** An exception changes the rule, so it changes the section and the check. Name the person or the role who agrees to that.
- **Say where the check is.** Give its path, the command, and the first words a failure prints, so a reader can search for them.

## Written down, or checked

Each rule in the section is one of two kinds.

- **Checked.** A test or a lint rule fails when the rule is broken. Under Enforcement, name the check, the command, the source file and the failure message. Say what runs the command: a person, CI, or the factory's check step.
- **Written down only.** No machine checks it. A break shows only when a reader notices. Under Enforcement, write "unconfigured".

Never leave Enforcement empty. An empty line reads as "checked".

A check also has edges. Say what it does not cover. Both examples below do.

## Example: a small library

This repo's own `pipeline/` folder: a library, `pipeline/lib/`, and thin command-line files, `pipeline/bin/`. The section below is filled in from this repo's [`AGENTS.md`](../AGENTS.md), which holds the same facts under the heading "Layering", and from [`pipeline/test/layering.test.mjs`](../pipeline/test/layering.test.mjs).

```markdown
## Architecture

- Modules and responsibilities: `pipeline/lib/` holds what the jobs do, as plain functions. `pipeline/bin/` holds thin entry points that the workflow steps call. `pipeline/test/` holds the tests for both.
- Allowed dependencies: `.github/workflows/` -> `pipeline/bin/` -> `pipeline/lib/`. The first arrow means "runs as a command". The second means "imports".
- Forbidden dependencies: `pipeline/lib/` never imports from `pipeline/bin/`. Counterexample: `import { given } from "../bin/gate.mjs";` in `pipeline/lib/decision.mjs`. Instead, move the part the library needs into `pipeline/lib/`.
- Exceptions: none. A new one would change `AGENTS.md` and the test. The guide says to ask the owner first, and never to weaken a check to make it pass.
- Enforcement:
  - `pipeline/lib/` never imports from `pipeline/bin/`: checked by `pipeline/test/layering.test.mjs`. Run `node --test pipeline/test/layering.test.mjs`. CI runs it on every pull request. A failure starts with `pipeline/lib/ must not import from pipeline/bin/.` and lists what the check does not cover.
  - A workflow reaches the library only through `pipeline/bin/`: unconfigured. No test checks it.
- New modules: the test reads every `.mjs` file under `pipeline/lib/`, so a new file there needs no change to it. A new folder beside `lib` and `bin` has no rule until one is written here, with its test, in the same change.
```

What a contributor can now answer:

- **Where does a new feature go?** The work goes in `pipeline/lib/`, as a function, with a test in `pipeline/test/`. It gets a file in `pipeline/bin/` only if a workflow step has to call it.
- **An allowed import.** `pipeline/bin/gate.mjs` imports `../lib/decision.mjs`.
- **A forbidden import.** `pipeline/lib/decision.mjs` importing `../bin/gate.mjs`.
- **Which command?** `node --test pipeline/test/layering.test.mjs`

What a failure prints. This is real output. On 27 December 2026 the forbidden import above was added as line 4 of `pipeline/lib/decision.mjs` in a scratch copy of this repo at commit `9b4b947`, and the test was run with Node 24. Six tests passed and this one failed. Node's stack trace after these lines is cut.

```text
✖ no file in pipeline/lib/ imports from pipeline/bin/ (3.603425ms)
  AssertionError [ERR_ASSERTION]: pipeline/lib/ must not import from pipeline/bin/.
    pipeline/lib/decision.mjs:4 imports or re-exports "../bin/gate.mjs", which is pipeline/bin/gate.mjs
  Allowed direction: .github/workflows/ -> pipeline/bin/ -> pipeline/lib/
  If library code needs something from a command-line file, move that part into pipeline/lib/.
  This check does not cover:
  - an import() where anything but a string comes straight after the bracket, such as import(name)
  - require(), createRequire() and import.meta.resolve()
  - a target that is not a relative path, or one written with escape characters
  - a route into pipeline/bin/ through a file outside pipeline/lib/
  - files under pipeline/lib/ that do not end in .mjs
  - code inside the ${} of a template literal, and code after a regex literal that holds
    a quote mark, a backtick or a comment marker
```

What the written-down rule prints when it is broken: nothing. In a second scratch copy, one workflow step was changed to run `pipeline/lib/settings.mjs` directly, with no file in `pipeline/bin/` in between. The pipeline's tests, the policy tests and the build check all still passed. That is what "unconfigured" means, and why the section has to say it.

## Example: an application

[`weather-bridge-mcp`](https://github.com/mm-camelcase/weather-bridge-mcp/tree/e7349a0c02e699e46c35950423df8cf7b1b2528e) is a small public Java service with the factory installed. Everything here is read from one commit of it, `e7349a0`: its [`AGENTS.md`](https://github.com/mm-camelcase/weather-bridge-mcp/blob/e7349a0c02e699e46c35950423df8cf7b1b2528e/AGENTS.md), its [`Makefile`](https://github.com/mm-camelcase/weather-bridge-mcp/blob/e7349a0c02e699e46c35950423df8cf7b1b2528e/Makefile) and its [`ArchitectureTest.java`](https://github.com/mm-camelcase/weather-bridge-mcp/blob/e7349a0c02e699e46c35950423df8cf7b1b2528e/src/test/java/com/example/weatherbridgemcp/ArchitectureTest.java). That repo's guide holds these facts under the heading "Layering". Nothing in that repo was changed for this page.

```markdown
## Architecture

- Modules and responsibilities: `controller` holds the REST test endpoints. `service` holds the tools and the OpenWeatherMap client. `audit` holds the audit log. `security` holds the servlet filters. `model` holds the shape of the OpenWeatherMap responses. `exception` holds the exception type and its handler. The root package holds the application class and the bean wiring.
- Allowed dependencies: `controller` -> `service` -> `audit` -> `exception`. `service` also uses `model` and `exception`. `controller` also uses `exception`. The root package may use any package. An arrow means "a compiled class in the first package uses a class in the second".
- Forbidden dependencies: `service` never uses `controller`. Counterexample: a field of type `WeatherController` in `WeatherService`. Instead, keep REST code in `controller` and pass what the service needs in as arguments.
- Exceptions: none are listed. A new one would change this section, and the guide says to ask first before a change to `AGENTS.md`. The test's own comment says: "If a rule fails, move the code. Do not widen the rule to make it pass."
- Enforcement:
  - The dependency rules above: checked by `src/test/java/com/example/weatherbridgemcp/ArchitectureTest.java`, an ArchUnit test. Run `mvn test -Dtest=ArchitectureTest` for it alone, or `make check` for everything. CI runs `make check`. A failure starts with `Architecture Violation` and carries the rule's own advice.
  - "New code goes in the layer that owns the job": unconfigured. A reader has to judge it.
- New modules: a new package needs a place in the layering test and in this section. Until it has one in the test, the test fails.
```

What a contributor can now answer:

- **Where does a new feature go?** A new weather tool goes in `service`. A new REST endpoint goes in `controller` and calls the service.
- **An allowed dependency.** `WeatherController` uses `WeatherService`: `controller` -> `service`.
- **A forbidden dependency.** `WeatherService` with a field of type `WeatherController`: `service` -> `controller`.
- **Which command?** `mvn test -Dtest=ArchitectureTest`, or `make check`.

What a failure prints. This is real output too. On 27 December 2026, in a scratch copy of that commit, one import line and one field, `private WeatherController caller;`, were added to `WeatherService.java`, and the test was run with Java 21. The test's nine checks ran and two failed. This is the rule for `service`. The stack trace after these lines is cut.

```text
[ERROR] ArchitectureTest.service_uses_only_audit_model_and_exception -- Time elapsed: 0.009 s <<< FAILURE!
java.lang.AssertionError:
Architecture Violation [Priority: MEDIUM] - Rule 'classes that reside in a package 'com.example.weatherbridgemcp.service..' should only depend on classes that are outside this repo or in com.example.weatherbridgemcp.service.., com.example.weatherbridgemcp.audit.., com.example.weatherbridgemcp.model.., com.example.weatherbridgemcp.exception.., because the service holds the tools and the OpenWeatherMap client and must not know who calls it. Keep REST code in controller and servlet filters in security, and pass what the service needs in as arguments' was violated (1 times):
Field <com.example.weatherbridgemcp.service.WeatherService.caller> has type <com.example.weatherbridgemcp.controller.WeatherController> in (WeatherService.java:0)
```

The words after `because` are written in the test file, next to the rule. The rest is ArchUnit's own wording. The other rule that failed was `packages_have_no_cycles`, because `controller` already uses `service`.

Three more things about this check, all at that commit:

- **It reads compiled classes.** In the same scratch copy the import line alone, with nothing using it, passed all nine checks.
- **A new package fails it.** A made-up class in a new package, `units`, failed the rule `every_class_has_a_place_in_the_layering`.
- **CI and the factory both run it.** [The CI workflow](https://github.com/mm-camelcase/weather-bridge-mcp/blob/e7349a0c02e699e46c35950423df8cf7b1b2528e/.github/workflows/ci.yml) runs `make check`. [`.code-factory.json`](https://github.com/mm-camelcase/weather-bridge-mcp/blob/e7349a0c02e699e46c35950423df8cf7b1b2528e/.code-factory.json) holds the factory's check command, which runs `make check`, so the check step of a factory run runs the layering test as well. The same file lists `src/test/**` as low risk, and the test file sits under it. So the gate does not send an edit to the test to a person for its path alone.

## Not only Java, and not only layers

Nothing here needs Java, ArchUnit or layers. The first example is JavaScript, and its check is a test made of two regular expressions. A repo with one module can write one line under each field. A rule can be as small as "this folder imports nothing else in the repo". Use any test or lint tool the repo already has. Where a field does not apply, write "none". Where a rule has no check, write "unconfigured".

## Where this comes from

The public source for this choice is in [`provenance.md`](provenance.md#an-architecture-section-in-the-repo-guide).
