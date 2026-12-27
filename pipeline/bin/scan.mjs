#!/usr/bin/env node
// Reads the secret scanner's report and writes the one fact the gate needs.
// Usage: scan.mjs <gitleaks-report.json> <out scan.json> [what the early screen answered]
// The last argument is "key_found", "unknown" or nothing, as the hand-over check read it.
// It can only make the result stricter. This job's own report is read first, whatever it says.
import { withEarlyScreen } from "../lib/early-screen.mjs";
import { scanResult } from "../lib/scan.mjs";
import { fail, readText, setOutput, writeJson } from "../lib/io.mjs";

const [report, out, early = ""] = process.argv.slice(2);
const own = scanResult(readText(report, ""));
if (own === null) fail("The secret scan left no readable report. Nothing will be written.");
const result = withEarlyScreen(own, early);
if (result === null) fail("The early screen on the agent's machine could not give a result, so the scan result is unknown. Nothing will be written.");
writeJson(out, result);
setOutput("key_found", result.key_found ? "true" : "false");
if (result.early_screen) console.log("The early screen on the agent's machine found a possible key, so no change was handed over. That counts as a key found.");
console.log(own.key_found ? `The scan found ${own.findings} possible key(s): ${own.rules.join(", ")}.` : "The scan found no keys in the added lines.");
