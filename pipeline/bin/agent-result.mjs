#!/usr/bin/env node
// Writes what the agent run left behind as a few plain facts.
// Usage: agent-result.mjs --out <agent.json> --place <id> --base <commit>
//          (--raw <file> --exit <code> --max-turns <n> --budget <usd> --cli <version> | --rehearsal <name> --fixture <true|false>)
//          [--settings <settings.json>] [--request-file <file>]
// --place and --base are the hand-over's own fields: where the agent ran, and the commit its change is made against.
// --settings is the settings file the task job wrote from the default branch. Only when it lets the author ask
// for a test is a request line copied into the result file: from the agent's last words, or, in a rehearsal,
// from --request-file, the fixture's own file. Without it nothing is looked for.
import { agentResult, rehearsalResult } from "../lib/agent.mjs";
import { authorTestsOn } from "../lib/author-test.mjs";
import { stamp } from "../lib/handover.mjs";
import { options, readJson, readText, writeJson } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const requests = authorTestsOn(readJson(given.settings));
const found = given.rehearsal
  ? rehearsalResult({ name: given.rehearsal, fixtureFound: given.fixture === "true", requests, requestText: requests ? readText(given["request-file"], "") : "" })
  : agentResult({
      rawText: readText(given.raw, ""),
      exitCode: Number(given.exit),
      limits: { max_turns: Number(given["max-turns"]), cap_usd: Number(given.budget), cli_version: given.cli },
      requests,
    });
const result = stamp(found, { place: given.place, baseCommit: given.base });
writeJson(given.out, result);
console.log(`Agent run: ${result.finished ? "finished" : "did not finish"}${result.note ? ` (${result.note})` : ""}.`);
