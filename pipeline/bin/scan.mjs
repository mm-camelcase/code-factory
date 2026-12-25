#!/usr/bin/env node
// Reads the secret scanner's report and writes the one fact the gate needs.
// Usage: scan.mjs <gitleaks-report.json> <out scan.json>
import { scanResult } from "../lib/scan.mjs";
import { fail, readText, setOutput, writeJson } from "../lib/io.mjs";

const [report, out] = process.argv.slice(2);
const result = scanResult(readText(report, ""));
if (result === null) fail("The secret scan left no readable report. Nothing will be written.");
writeJson(out, result);
setOutput("key_found", result.key_found ? "true" : "false");
console.log(result.key_found ? `The scan found ${result.findings} possible key(s): ${result.rules.join(", ")}.` : "The scan found no keys in the added lines.");
