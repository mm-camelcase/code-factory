// The core layer. It imports nothing from the app layer.
export function priceWithTax(net, rate) {
  return Math.round(net * (1 + rate) * 100) / 100;
}
