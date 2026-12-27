// The record of one run: what each step found, every answer the gate gave,
// and the policy version that gave it. A plain record. It does not show tampering.

import { readCheckEvidence } from "./checks.mjs";

// Version 2 added where the agent ran (agent.place) and the hand-over check (apply.hand_over).
// Version 3 added two facts the gate reads: what happened to each file since the run began
// (gate.facts.changes_from_base) and the target repo's add-only list, when it has one.
// Version 4 added what is known about the checks the factory ran (check_evidence): each one's name,
// where its result came from, the commit it tested, when it ran and how it ended.
export const RECORD_VERSION = 4;

// `tries` holds one entry per try, each with whatever that try's steps left behind.
export function buildRecord({ run, repo, startedBy, factoryCommit, task, tries }) {
  const kept = tries.filter((entry) => entry.agent || entry.apply || entry.gate).map(shapeTry);
  const last = [...kept].reverse().find((entry) => entry.gate?.decision);
  const pullRequest = [...kept].reverse().find((entry) => entry.apply?.pull_request)?.apply.pull_request ?? null;
  return {
    record_version: RECORD_VERSION,
    run,
    repo,
    mode: "practice mode",
    rehearsal: kept.some((entry) => entry.agent?.mode === "rehearsal"),
    started_by: startedBy,
    factory_commit: factoryCommit || null,
    task: task ? { issue: task.number, title: task.title, url: task.url } : null,
    tries: kept,
    outcome: last ? { ...last.gate.decision } : null,
    pull_request: pullRequest,
  };
}

function shapeTry(entry) {
  return {
    try: entry.try,
    agent: entry.agent ?? null,
    apply: entry.apply
      ? {
          hand_over: entry.apply.hand_over ?? null,
          changed_files: entry.apply.files ?? [],
          lines: entry.apply.lines ?? null,
          scan: entry.apply.scan ?? null,
          head_commit: entry.apply.head_commit || null,
          pull_request: entry.apply.pull_request || null,
        }
      : null,
    checks: entry.checks ? { passed: entry.checks.passed, exit_code: entry.checks.exit_code } : null,
    check_evidence: entry.check_evidence ? readCheckEvidence(entry.check_evidence) : null,
    review: entry.review
      ? {
          verdict: entry.review.verdict,
          commit: entry.review.commit || null,
          mode: entry.review.mode,
          model: entry.review.model || null,
          summary: entry.review.summary || "",
          note: entry.review.note,
        }
      : null,
    gate: entry.gate ? { facts: entry.gate.facts, decision: entry.gate.decision } : null,
  };
}
