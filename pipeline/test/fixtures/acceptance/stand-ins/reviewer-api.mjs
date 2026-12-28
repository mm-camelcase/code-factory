// A stand-in for the reviewer's API. Only pipeline/test/acceptance.test.mjs uses it.
// That test starts pipeline/bin/review.mjs with `node --import <this file>`. This file replaces
// `fetch` in that one process. So review.mjs runs unchanged, gets a fixed answer from a file,
// and no request leaves the machine.
//   ACCEPTANCE_REVIEWER_ANSWER   the file to answer with: the body the API would send back
//   ACCEPTANCE_REVIEWER_SAW      where to note what review.mjs sent, for the test to read
// A call to anywhere else is refused. The request's headers are not written down.
import { readFileSync, writeFileSync } from "node:fs";

const REVIEWER_API = "https://api.openai.com/v1/responses";

globalThis.fetch = async (url, request = {}) => {
  if (String(url) !== REVIEWER_API || request.method !== "POST") {
    throw new Error("The acceptance suite makes no network call.");
  }
  writeFileSync(process.env.ACCEPTANCE_REVIEWER_SAW, `${JSON.stringify({ url: String(url), sent: JSON.parse(request.body) }, null, 2)}\n`);
  return new Response(readFileSync(process.env.ACCEPTANCE_REVIEWER_ANSWER), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};
