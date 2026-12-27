// Reading a proposed change: which files it touches and which lines it adds.
// The input is git's own output, so nothing here runs or trusts the change.

// Parses `git diff --cached --raw -z --no-renames`.
// Each entry is ":<old mode> <new mode> <old id> <new id> <status>" then a NUL, the path, and a NUL.
export function parseRawDiff(output) {
  const fields = String(output ?? "").split("\0");
  const files = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const meta = fields[index];
    const path = fields[index + 1];
    if (!meta.startsWith(":") || path === "") continue;
    const [, newMode, , , status] = meta.slice(1).split(" ");
    files.push({ path, status: status?.[0] ?? "?", mode: newMode });
  }
  return files;
}

const NO_FILE = "000000";

// What happened to each path since the commit the run started from. Takes two outputs of git:
//   `git diff --cached --raw -z --find-renames <base>`     what happened, and the mode before and after
//   `git diff --cached --numstat -z --no-renames <base>`   which paths git treats as binary
// Gives one entry per path: { path, status, old_mode, new_mode, binary }. The status is git's own
// letter. A rename ("R") is followed by two paths in the raw output, the old one and then the new
// one, and gives two entries, both marked "R". `binary` is left out when git said nothing about the path.
export function changesFromBase(raw, numstat) {
  const binary = binaryPaths(numstat);
  const entries = [];
  const add = (path, status, oldMode, newMode) => {
    if (typeof path !== "string" || path === "") return;
    const entry = { path, status, old_mode: oldMode, new_mode: newMode };
    if (binary.has(path)) entry.binary = binary.get(path);
    entries.push(entry);
  };
  const fields = String(raw ?? "").split("\0");
  let index = 0;
  while (index < fields.length) {
    const meta = fields[index];
    if (!meta.startsWith(":")) {
      index += 1;
      continue;
    }
    const [oldMode, newMode, , , letters] = meta.slice(1).split(" ");
    const status = letters?.[0] ?? "?";
    if (status === "R" || status === "C") {
      // A copy ("C") leaves the old path as it was, so only the new path is listed.
      if (status === "R") add(fields[index + 1], status, oldMode, NO_FILE);
      add(fields[index + 2], status, NO_FILE, newMode);
      index += 3;
    } else {
      add(fields[index + 1], status, oldMode, newMode);
      index += 2;
    }
  }
  return entries;
}

// Each numstat entry is "<added>\t<removed>\t<path>" then a NUL. A binary file has "-" for both counts.
function binaryPaths(numstat) {
  const found = new Map();
  for (const entry of String(numstat ?? "").split("\0")) {
    const [plus, minus, ...rest] = entry.split("\t");
    const path = rest.join("\t");
    if (path === "") continue;
    if (plus === "-" && minus === "-") found.set(path, true);
    else if (/^[0-9]+$/.test(plus) && /^[0-9]+$/.test(minus)) found.set(path, false);
  }
  return found;
}

// Keeps only the lines a unified diff adds, without the leading "+".
// File headers ("+++ b/path") are not added lines.
export function addedLines(diff) {
  const lines = [];
  for (const line of String(diff ?? "").split("\n")) {
    if (line.startsWith("+++ ")) continue;
    if (line.startsWith("+")) lines.push(line.slice(1));
  }
  return lines.join("\n");
}

// Parses `git diff --cached --numstat`: "<added>\t<removed>\t<path>", with "-" for binary files.
export function countLines(numstat) {
  let added = 0;
  let removed = 0;
  for (const line of String(numstat ?? "").split("\n")) {
    const [plus, minus] = line.split("\t");
    if (/^[0-9]+$/.test(plus ?? "")) added += Number(plus);
    if (/^[0-9]+$/.test(minus ?? "")) removed += Number(minus);
  }
  return { added, removed };
}
