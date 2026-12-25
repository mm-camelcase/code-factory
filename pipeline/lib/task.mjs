// The task: one open issue, reduced to what the pipeline needs.

import { clip, oneLine } from "./text.mjs";

export const TITLE_MAX = 200;
export const BODY_MAX = 8000;

// Takes the issue as the GitHub API returns it. Returns { task, problem }.
export function shapeTask(issue) {
  if (!issue || typeof issue !== "object" || typeof issue.number !== "number") {
    return { task: null, problem: "the issue could not be read" };
  }
  if (issue.pull_request) return { task: null, problem: "this is a pull request, not an issue" };
  if (issue.state !== "open") return { task: null, problem: "the issue is not open" };
  const title = oneLine(issue.title, TITLE_MAX);
  if (title === "") return { task: null, problem: "the issue has no title" };
  return {
    task: {
      number: issue.number,
      title,
      body: clip(issue.body ?? "", BODY_MAX),
      url: String(issue.html_url ?? ""),
      author: String(issue.user?.login ?? ""),
    },
    problem: null,
  };
}
