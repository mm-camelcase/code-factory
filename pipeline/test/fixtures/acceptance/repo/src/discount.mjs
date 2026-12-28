// The price after a discount, in whole cents.
// A discount below 0 counts as 0 and a discount above 100 counts as 100,
// so the price never goes up and never goes below zero.
export function priceAfterDiscount(cents, percent) {
  const capped = Math.min(Math.max(percent, 0), 100);
  return Math.round((cents * (100 - capped)) / 100);
}
