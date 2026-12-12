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

export type TwoStageFuelStatus =
  | "awaiting_delivery"
  | "awaiting_price"
  | "awaiting_invoice"
  | "matched"
  | "flagged_unverified"
  | "discrepancy_verified";

export interface TwoStageFuelAuditInput {
  deliveredQuantity: string | null;
  contractExpectedPrice: string | null;
  quotedUnitPrice: string | null;
  invoicedQuantity: string | null;
  invoicedUnitPrice: string | null;
  tolerancePerGallon?: string;
  expectedFeesTotal?: string;
  invoicedFeesTotal?: string;
}

export interface TwoStageFuelAuditResult {
  status: TwoStageFuelStatus;
  quoteVarianceAmount: string;
  priceVarianceAmount: string;
  quantityVarianceAmount: string;
  feesVarianceAmount: string;
  potentialExposureAmount: string;
  verifiedDiscrepancyAmount: string;
  basisNote: string;
}

export function evaluateTwoStageFuelAudit(input: TwoStageFuelAuditInput): TwoStageFuelAuditResult {
  const scale = 4;
  const zero = "0.0000";
  const tolerance = parseDecimalScaled(input.tolerancePerGallon ?? "0.0050", scale);
  const expFees = parseDecimalScaled(input.expectedFeesTotal ?? zero, scale);
  const invFees = parseDecimalScaled(input.invoicedFeesTotal ?? zero, scale);
  const feesVar = invFees - expFees;

  if (!input.deliveredQuantity && input.invoicedQuantity) {
    return {
      status: "awaiting_delivery",
      quoteVarianceAmount: zero,
      priceVarianceAmount: zero,
      quantityVarianceAmount: zero,
      feesVarianceAmount: formatDecimalScaled(feesVar, scale),
      potentialExposureAmount: zero,
      verifiedDiscrepancyAmount: zero,
      basisNote: "Invoice received without matched physical delivery ticket.",
    };
  }

  const delivQtyStr = input.deliveredQuantity ?? "0";
  const delivQty = parseDecimalScaled(delivQtyStr, scale);

  let quoteVar = 0n;
  if (input.contractExpectedPrice && input.quotedUnitPrice && input.deliveredQuantity) {
    const expPrice = parseDecimalScaled(input.contractExpectedPrice, scale);
    const quotePrice = parseDecimalScaled(input.quotedUnitPrice, scale);
    quoteVar = multiplyScaled(quotePrice - expPrice, delivQty, scale);
  }

  if (!input.invoicedQuantity || !input.invoicedUnitPrice) {
    if (!input.contractExpectedPrice && !input.quotedUnitPrice) {
      return {
        status: "awaiting_price",
        quoteVarianceAmount: zero,
        priceVarianceAmount: zero,
        quantityVarianceAmount: zero,
        feesVarianceAmount: zero,
        potentialExposureAmount: zero,
        verifiedDiscrepancyAmount: zero,
        basisNote: "Delivery logged as awaiting_price; attach quote or contract basis.",
      };
    }

    const quoteDiffAbs = quoteVar < 0n ? -quoteVar : quoteVar;
    const tolAmount = multiplyScaled(tolerance, delivQty, scale);
    if (input.contractExpectedPrice && input.quotedUnitPrice && quoteDiffAbs > tolAmount) {
      return {
        status: "flagged_unverified",
        quoteVarianceAmount: formatDecimalScaled(quoteVar, scale),
        priceVarianceAmount: zero,
        quantityVarianceAmount: zero,
        feesVarianceAmount: zero,
        potentialExposureAmount: formatDecimalScaled(quoteVar > 0n ? quoteVar : 0n, scale),
        verifiedDiscrepancyAmount: zero,
        basisNote: "Stage 1 quote exceeds contract expected price prior to final invoice.",
      };
    }

    return {
      status: "awaiting_invoice",
      quoteVarianceAmount: formatDecimalScaled(quoteVar, scale),
      priceVarianceAmount: zero,
      quantityVarianceAmount: zero,
      feesVarianceAmount: zero,
      potentialExposureAmount: zero,
      verifiedDiscrepancyAmount: zero,
      basisNote: "Delivery and pricing evidence recorded; awaiting final supplier invoice.",
    };
  }

  const baselinePrice = input.contractExpectedPrice ?? input.quotedUnitPrice;
  if (!baselinePrice) {
    return {
      status: "awaiting_price",
      quoteVarianceAmount: zero,
      priceVarianceAmount: zero,
      quantityVarianceAmount: zero,
      feesVarianceAmount: formatDecimalScaled(feesVar, scale),
      potentialExposureAmount: zero,
      verifiedDiscrepancyAmount: zero,
      basisNote: "Missing both contract price and delivery quote; cannot verify overcharge.",
    };
  }

  const variance = computeFuelVariance({
    deliveredQuantity: delivQtyStr,
    expectedUnitPrice: baselinePrice,
    invoicedQuantity: input.invoicedQuantity,
    invoicedUnitPrice: input.invoicedUnitPrice,
  });

  const priceVarScaled = parseDecimalScaled(variance.priceVariance, scale);
  const qtyVarScaled = parseDecimalScaled(variance.quantityVariance, scale);
  const netExposure = priceVarScaled + qtyVarScaled + feesVar;
  const invQtyScaled = parseDecimalScaled(input.invoicedQuantity, scale);
  const tolAmount = multiplyScaled(tolerance, invQtyScaled, scale);
  const absNet = netExposure < 0n ? -netExposure : netExposure;

  if (absNet <= tolAmount) {
    return {
      status: "matched",
      quoteVarianceAmount: formatDecimalScaled(quoteVar, scale),
      priceVarianceAmount: variance.priceVariance,
      quantityVarianceAmount: variance.quantityVariance,
      feesVarianceAmount: formatDecimalScaled(feesVar, scale),
      potentialExposureAmount: zero,
      verifiedDiscrepancyAmount: zero,
      basisNote: "Invoice matched within configured tolerance.",
    };
  }

  const positiveExposure = netExposure > 0n ? netExposure : 0n;
  const hasContractBasis = Boolean(input.contractExpectedPrice);

  return {
    status: hasContractBasis ? "discrepancy_verified" : "flagged_unverified",
    quoteVarianceAmount: formatDecimalScaled(quoteVar, scale),
    priceVarianceAmount: variance.priceVariance,
    quantityVarianceAmount: variance.quantityVariance,
    feesVarianceAmount: formatDecimalScaled(feesVar, scale),
    potentialExposureAmount: formatDecimalScaled(positiveExposure, scale),
    verifiedDiscrepancyAmount: hasContractBasis ? formatDecimalScaled(positiveExposure, scale) : zero,
    basisNote: hasContractBasis
      ? "Stage 2 verified against supplier contract terms without double-counting quote variance."
      : "Flagged against delivery quote; contract evidence missing so verified discrepancy remains 0.0000.",
  };
}
