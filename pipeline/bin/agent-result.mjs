#!/usr/bin/env node
// Writes what the agent run left behind as a few plain facts.
// Usage: agent-result.mjs --out <agent.json> --place <id> --base <commit>
//          (--raw <file> --exit <code> --max-turns <n> --budget <usd> --cli <version> | --rehearsal <name> --fixture <true|false>)
// --place and --base are the hand-over's own fields: where the agent ran, and the commit its change is made against.
import { agentResult, rehearsalResult } from "../lib/agent.mjs";
import { stamp } from "../lib/handover.mjs";
import { options, readText, writeJson } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const found = given.rehearsal
  ? rehearsalResult({ name: given.rehearsal, fixtureFound: given.fixture === "true" })
  : agentResult({
      rawText: readText(given.raw, ""),
      exitCode: Number(given.exit),
      limits: { max_turns: Number(given["max-turns"]), cap_usd: Number(given.budget), cli_version: given.cli },
    });
const result = stamp(found, { place: given.place, baseCommit: given.base });
writeJson(given.out, result);
console.log(`Agent run: ${result.finished ? "finished" : "did not finish"}${result.note ? ` (${result.note})` : ""}.`);
