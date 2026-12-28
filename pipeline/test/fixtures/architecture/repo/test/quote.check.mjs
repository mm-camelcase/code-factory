// The unit checks. A plain script with Node's assert, so it can run inside another test run.
import assert from "node:assert/strict";
import { quote } from "../src/app/quote.mjs";
import { priceWithTax } from "../src/core/price.mjs";

assert.equal(priceWithTax(10, 0.2), 12);
assert.equal(priceWithTax(0.1, 0.2), 0.12);
assert.equal(quote("tea", 10), "tea: 12.00");
console.log("Unit checks: 3 passed.");
