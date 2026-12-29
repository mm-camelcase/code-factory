// The app layer. It may import from the core layer: this is the allowed direction.
import { priceWithTax } from "../core/price.mjs";

export function quote(item, net) {
  return `${item}: ${priceWithTax(net, 0.2).toFixed(2)}`;
}
