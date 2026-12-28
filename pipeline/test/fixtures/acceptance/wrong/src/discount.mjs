// The deliberately wrong behaviour: the cap at 100 percent is missing,
// so a discount above 100 gives a negative price.
export function priceAfterDiscount(cents, percent) {
  const capped = Math.max(percent, 0);
  return Math.round((cents * (100 - capped)) / 100);
}
