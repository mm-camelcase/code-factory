#!/usr/bin/env node
// Lists what the staged change touches and collects the lines it adds, for the scan.
// With --base it also says what happened to each file since that commit, the one the run
// started from, and which new files are copies of a file that was there then. On a second try
// that commit is not HEAD: HEAD is the first try's commit, and this copy may not hold the
// starting commit, so it is fetched from origin first.
// Run inside the working copy. Usage: change.mjs --out <dir> [--lines <file>] [--base <full commit id>]
// The added lines are raw text from the change. --lines says where they go, so the workflow
// can keep them out of the folder it uploads. Without it they go into <dir>.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { addedLines, blobsHoldingNul, changesFromBase, copySources, countLines, newBlobIds, parseRawDiff } from "../lib/change.mjs";
import { options, setOutput, warn, writeJson, writeText } from "../lib/io.mjs";

const { out, base, lines: linesFile } = options(process.argv.slice(2));
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const quietly = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const files = parseRawDiff(git("diff", "--cached", "--raw", "-z", "--no-renames")).map((file) => file.path);
const lines = countLines(git("diff", "--cached", "--numstat", "--no-renames"));
// "--text": a change can carry a .gitattributes line that tells git to treat a file as binary.
// Git would then leave that file's lines out, and the scan would never see them.
const added = addedLines(git("diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff", "--no-renames", "--text"));
const fromBase = sinceTheStart(base);

writeJson(join(out, "changed-files.json"), fromBase ? { files, lines, from_base: fromBase } : { files, lines });
writeText(linesFile || join(out, "added-lines.txt"), `${added}\n`);
setOutput("applied", files.length > 0 ? "true" : "false");
console.log(`The change touches ${files.length} file(s): +${lines.added} -${lines.removed} lines.`);
if (fromBase) console.log(`Since the commit the run started from, ${fromBase.length} file(s) differ.`);

// The whole change so far, measured against the commit the run started from.
// When that cannot be worked out, nothing is written about it. The gate then has no proof
// that any file is new, and it never reads a missing fact as good news.
function sinceTheStart(commit) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) {
    warn("No full commit id was given for the start of the run, so the change was not compared with it.");
    return null;
  }
  try {
    if (!holds(commit)) quietly("fetch", "--quiet", "--depth=1", "origin", commit);
    // "--ignore-submodules=none": a .gitmodules file can tell git to leave a submodule out of a diff.
    // "--" after the commit: a file named like the commit must not confuse git.
    const raw = git("diff", "--cached", "--raw", "-z", "--no-abbrev", "--find-renames", "--ignore-submodules=none", commit, "--");
    const numstat = git("diff", "--cached", "--numstat", "-z", "--no-renames", "--ignore-submodules=none", commit, "--");
    // Asked once more, with the search for copies on, to learn which new files are copies of a file
    // that was already there. "--find-copies-harder": a file the change left alone can be the original.
    const withCopies = git("diff", "--cached", "--raw", "-z", "--no-abbrev", "--find-copies-harder", "--ignore-submodules=none", commit, "--");
    const emptyId = execFileSync("git", ["hash-object", "--stdin"], { input: "", encoding: "utf8" }).trim();
    return changesFromBase(raw, numstat, blobsHoldingNul(contentOf(newBlobIds(raw))), copySources(withCopies, emptyId));
  } catch {
    warn("The change could not be compared with the commit the run started from.");
    return null;
  }
}

// The content of each blob, as `git cat-file --batch` prints it: bytes, not text.
function contentOf(ids) {
  if (ids.length === 0) return Buffer.alloc(0);
  return execFileSync("git", ["cat-file", "--batch"], { input: `${ids.join("\n")}\n`, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"] });
}

function holds(commit) {
  try {
    quietly("cat-file", "-e", `${commit}^{commit}`);
    return true;
  } catch {
    return false;
  }
}
