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
