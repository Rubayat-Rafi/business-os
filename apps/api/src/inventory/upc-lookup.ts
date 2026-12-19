export interface ExternalUpcSuggestion {
  source: "Open Food Facts" | "Open Products Facts";
  upc: string;
  name: string;
  brand: string | null;
  quantity: string | null;
  category: string | null;
  imageUrl: string | null;
}

export function normalizeUpc(raw: string): string | null {
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length === 11) return `0${digits}`;
  if (digits.length >= 8 && digits.length <= 14) return digits;
  return null;
}

export function buildBarcodeCandidates(raw: string): { trimmed: string; digits: string; candidates: string[] } {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/[^0-9]/g, "");
  const set = new Set<string>();
  if (trimmed) set.add(trimmed);
  if (digits) {
    set.add(digits);
    const stripped = digits.replace(/^0+/, "");
    if (stripped.length >= 8) {
      set.add(stripped);
    }
    if (digits.length === 11) {
      set.add(`0${digits}`);
      set.add(`00${digits}`);
    } else if (digits.length === 12) {
      set.add(`0${digits}`);
      if (digits.startsWith("0")) {
        set.add(digits.slice(1));
      }
    } else if (digits.length === 13 && digits.startsWith("0")) {
      set.add(digits.slice(1));
      if (digits.startsWith("00")) {
        set.add(digits.slice(2));
      }
    }
  }
  return { trimmed, digits, candidates: Array.from(set) };
}

interface OpenFactsResponse {
  status?: number;
  product?: {
    product_name?: string;
    brands?: string;
    quantity?: string;
    categories?: string;
    image_front_small_url?: string;
    code?: string;
  };
}

async function queryOpenFacts(
  baseUrl: string,
  source: ExternalUpcSuggestion["source"],
  digits: string,
): Promise<ExternalUpcSuggestion | null> {
  try {
    const url = `${baseUrl}/api/v2/product/${encodeURIComponent(digits)}.json?fields=product_name,brands,quantity,categories,image_front_small_url,code`;
    const res = await fetch(url, {
      headers: { "User-Agent": "BusinessOS/1.0 (inventory barcode lookup)" },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as OpenFactsResponse;
    const name = data.product?.product_name?.trim();
    if (data.status !== 1 || !name) return null;
    return {
      source,
      upc: digits,
      name,
      brand: data.product?.brands?.trim() || null,
      quantity: data.product?.quantity?.trim() || null,
      category: data.product?.categories?.split(",")[0]?.trim() || null,
      imageUrl: data.product?.image_front_small_url?.trim() || null,
    };
  } catch {
    return null;
  }
}

export async function lookupExternalUpc(digits: string): Promise<ExternalUpcSuggestion | null> {
  const normalized = normalizeUpc(digits);
  if (!normalized || !/^\d{8,14}$/.test(normalized)) return null;
  const food = await queryOpenFacts("https://world.openfoodfacts.org", "Open Food Facts", normalized);
  if (food) return food;
  return queryOpenFacts("https://world.openproductsfacts.org", "Open Products Facts", normalized);
}
