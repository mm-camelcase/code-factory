// The hand-over: what the agent step gives the rest of the pipeline.
// It is two files, a patch and a small result file. The contract is in docs/hand-over.md.
// Nothing after the agent step depends on where the agent ran. It depends only on this.
// Everything in a hand-over is untrusted, so no message here repeats a value it was given.

export const HAND_OVER_VERSION = 1;
export const MODES = ["model", "rehearsal"];

const FULL_COMMIT = /^[0-9a-f]{40}$/;

// Adds the contract's own fields to what the agent step reports.
// They are set here, by the pipeline's own job. A report cannot set them for itself.
export function stamp(result, { place, baseCommit }) {
  const { hand_over_version: _version, place: _place, base_commit: _base, ...reported } = result ?? {};
  return { hand_over_version: HAND_OVER_VERSION, place, base_commit: baseCommit, ...reported };
}

// Checks a result file against the contract. `places` is the list in factory/places.json.
// `baseCommit` is the commit the receiving job checked out for itself.
export function checkHandOver(result, { baseCommit, places }) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { version: null, place: null, accepted: false, problems: ["there is no readable result file"] };
  }
  const problems = [];
  if (result.hand_over_version !== HAND_OVER_VERSION) problems.push(`the hand-over version is not ${HAND_OVER_VERSION}`);

  if (typeof result.base_commit !== "string" || !FULL_COMMIT.test(result.base_commit)) {
    problems.push("the base commit is missing or is not a full commit id");
  } else if (result.base_commit !== baseCommit) {
    problems.push("the change was made against a different commit from the one this job checked out");
  }

  const known = Array.isArray(places) ? places.find((place) => place.id === result.place) : undefined;
  if (!known) problems.push("the place is missing or is not one the factory knows");
  else if (known.status === "not done") problems.push(`the place "${known.id}" is not built`);

  if (!MODES.includes(result.mode)) problems.push("the mode is missing or unknown");
  if (typeof result.finished !== "boolean") problems.push("it does not say whether the agent run finished");

  return {
    version: result.hand_over_version === HAND_OVER_VERSION ? HAND_OVER_VERSION : null,
    place: known ? known.id : null,
    accepted: problems.length === 0,
    problems,
  };
}
