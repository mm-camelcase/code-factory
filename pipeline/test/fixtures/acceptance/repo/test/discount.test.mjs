import assert from "node:assert/strict";
import { test } from "node:test";
import { priceAfterDiscount } from "../src/discount.mjs";

test("a discount lowers the price", () => {
  assert.equal(priceAfterDiscount(2000, 10), 1800);
});

test("no discount leaves the price as it was", () => {
  assert.equal(priceAfterDiscount(2000, 0), 2000);
});

test("a discount above 100 percent gives zero, never a negative price", () => {
  assert.equal(priceAfterDiscount(2000, 150), 0);
});
