#!/usr/bin/env node
// Lists what the staged change touches and collects the lines it adds, for the scan.
// Run inside the working copy. Usage: change.mjs --out <dir> [--lines <file>]
// The added lines are raw text from the change. --lines says where they go, so the workflow
// can keep them out of the folder it uploads. Without it they go into <dir>.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { addedLines, countLines, parseRawDiff } from "../lib/change.mjs";
import { options, setOutput, writeJson, writeText } from "../lib/io.mjs";

const { out, lines: linesFile } = options(process.argv.slice(2));
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const files = parseRawDiff(git("diff", "--cached", "--raw", "-z", "--no-renames")).map((file) => file.path);
const lines = countLines(git("diff", "--cached", "--numstat", "--no-renames"));
// "--text": a change can carry a .gitattributes line that tells git to treat a file as binary.
// Git would then leave that file's lines out, and the scan would never see them.
const added = addedLines(git("diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff", "--no-renames", "--text"));

writeJson(join(out, "changed-files.json"), { files, lines });
writeText(linesFile || join(out, "added-lines.txt"), `${added}\n`);
setOutput("applied", files.length > 0 ? "true" : "false");
console.log(`The change touches ${files.length} file(s): +${lines.added} -${lines.removed} lines.`);
