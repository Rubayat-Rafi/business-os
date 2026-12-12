/**
 * Exact fixed-point decimal helpers using BigInt arithmetic.
 * Avoids IEEE-754 floating-point drift for financial & fuel calculations.
 */

const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;

export function parseDecimalScaled(value: string, scale = 4): bigint {
  const trimmed = value.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) {
    throw new Error(`Invalid decimal string: "${value}"`);
  }
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart, fracPart = ""] = unsigned.split(".");
  if (fracPart.length > scale) {
    throw new Error(`Decimal "${value}" exceeds max scale ${scale}`);
  }
  const paddedFrac = fracPart.padEnd(scale, "0");
  const combined = BigInt(`${intPart}${paddedFrac}`);
  return negative ? -combined : combined;
}

export function formatDecimalScaled(scaled: bigint, scale = 4): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const factor = 10n ** BigInt(scale);
  const intPart = abs / factor;
  const fracPart = (abs % factor).toString().padStart(scale, "0");
  return `${negative ? "-" : ""}${intPart.toString()}.${fracPart}`;
}

export function multiplyScaled(a: bigint, b: bigint, scale = 4): bigint {
  const factor = 10n ** BigInt(scale);
  const prod = a * b;
  // Half-away-from-zero rounding to target scale
  const half = factor / 2n;
  if (prod >= 0n) {
    return (prod + half) / factor;
  }
  return -((-prod + half) / factor);
}
