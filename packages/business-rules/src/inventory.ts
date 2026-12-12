import { formatDecimalScaled, multiplyScaled, parseDecimalScaled } from "./decimal.js";

export function convertToBaseEaches(quantity: string, multiplier: number): string {
  if (!Number.isInteger(multiplier) || multiplier < 1) {
    throw new Error(`Invalid package multiplier: ${multiplier}`);
  }
  const qtyScaled = parseDecimalScaled(quantity, 4);
  const multScaled = parseDecimalScaled(String(multiplier), 4);
  return formatDecimalScaled(multiplyScaled(qtyScaled, multScaled, 4), 4);
}

export function computeInventoryBalance(deltas: string[]): string {
  let total = 0n;
  for (const d of deltas) {
    total += parseDecimalScaled(d, 4);
  }
  return formatDecimalScaled(total, 4);
}

export function computeReorderSuggestion(params: {
  onHandEaches: string;
  minThresholdEaches: string;
  targetStockEaches: string;
  incomingEaches?: string;
}): { shouldReorder: boolean; suggestedOrderEaches: string } {
  const onHand = parseDecimalScaled(params.onHandEaches, 4);
  const minThresh = parseDecimalScaled(params.minThresholdEaches, 4);
  const target = parseDecimalScaled(params.targetStockEaches, 4);
  const incoming = parseDecimalScaled(params.incomingEaches ?? "0", 4);

  const projected = onHand + incoming;
  if (onHand > minThresh || projected >= target) {
    return { shouldReorder: false, suggestedOrderEaches: "0.0000" };
  }
  return {
    shouldReorder: true,
    suggestedOrderEaches: formatDecimalScaled(target - projected, 4),
  };
}
