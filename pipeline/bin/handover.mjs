#!/usr/bin/env node
// Checks the agent step's hand-over against the contract, before the change in it is read.
// Usage: handover.mjs --result <agent.json> --base <commit> --places <places.json> --out <hand-over.json>
// It also reads what the early screen on the agent's machine answered, if the result file says:
// the output "early_screen" is "key_found", "unknown" or nothing.
import { readEarlyScreen } from "../lib/early-screen.mjs";
import { checkHandOver } from "../lib/handover.mjs";
import { fail, options, readJson, setOutput, warn, writeJson } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const places = readJson(given.places)?.places;
if (!Array.isArray(places)) fail("The list of places (factory/places.json) could not be read.");

const result = readJson(given.result);
const checked = checkHandOver(result, { baseCommit: given.base, places });
const early = readEarlyScreen(result);
writeJson(given.out, early ? { ...checked, early_screen: early } : checked);
setOutput("accepted", checked.accepted ? "true" : "false");
setOutput("early_screen", early ? early.result : "");
if (checked.accepted) {
  console.log(`The hand-over fits the contract (version ${checked.version}, place: ${checked.place}).`);
} else {
  warn(`The hand-over does not fit the contract, so its change will not be applied: ${checked.problems.join("; ")}.`);
}
if (early?.result === "key_found") {
  warn("The early screen on the agent's machine found a possible key, so no change was handed over. Nothing will be written.");
} else if (early) {
  warn("The early screen on the agent's machine could not give a result, so no change was handed over. Nothing will be written.");
}
