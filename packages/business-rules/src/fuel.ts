import { formatDecimalScaled, multiplyScaled, parseDecimalScaled } from "./decimal.js";

export interface FuelVarianceInput {
  deliveredQuantity: string;
  expectedUnitPrice: string;
  invoicedQuantity: string;
  invoicedUnitPrice: string;
}

export interface FuelVarianceResult {
  expectedSubtotal: string;
  invoicedSubtotal: string;
  priceVariance: string;
  quantityVariance: string;
  totalVariance: string;
}

/**
 * Deterministic two-component fuel variance decomposition per spec Section 12:
 * priceVariance = (invoicedPrice - expectedPrice) * invoicedQuantity
 * quantityVariance = (invoicedQuantity - deliveredQuantity) * expectedPrice
 * totalVariance = invoicedSubtotal - expectedSubtotal === priceVariance + quantityVariance
 */
export function computeFuelVariance(input: FuelVarianceInput): FuelVarianceResult {
  const scale = 4;
  const delivQty = parseDecimalScaled(input.deliveredQuantity, scale);
  const expPrice = parseDecimalScaled(input.expectedUnitPrice, scale);
  const invQty = parseDecimalScaled(input.invoicedQuantity, scale);
  const invPrice = parseDecimalScaled(input.invoicedUnitPrice, scale);

  const expectedSubtotal = multiplyScaled(delivQty, expPrice, scale);
  const invoicedSubtotal = multiplyScaled(invQty, invPrice, scale);
  const priceVariance = multiplyScaled(invPrice - expPrice, invQty, scale);
  const quantityVariance = multiplyScaled(invQty - delivQty, expPrice, scale);
  const totalVariance = priceVariance + quantityVariance;

  return {
    expectedSubtotal: formatDecimalScaled(expectedSubtotal, scale),
    invoicedSubtotal: formatDecimalScaled(invoicedSubtotal, scale),
    priceVariance: formatDecimalScaled(priceVariance, scale),
    quantityVariance: formatDecimalScaled(quantityVariance, scale),
    totalVariance: formatDecimalScaled(totalVariance, scale),
  };
}
