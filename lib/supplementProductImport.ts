import "server-only";
import { callLLM, isLLMEnabled } from "./aiProvider";

/**
 * Supplement product URL import.
 *
 * Fetches a product page (iHerb, Amazon, manufacturer site, etc.), extracts
 * structured data from JSON-LD Product schema + Supplement Facts panel, then
 * uses the LLM to return a clean ProductImport object.
 *
 * The user pastes a URL in the AddTreatmentModal → this call auto-fills
 * Name, Dose, and stores brand + supplement_facts on the treatment record
 * for precise dosage insight (avoids compound-vs-elemental ambiguity).
 */

export interface SupplementFact {
  nutrient: string;               // "Magnesium (as magnesium oxide)"
  form: string | null;            // "magnesium oxide"
  amount_per_serving: number;     // 500
  unit: string;                   // "mg"
  elemental_mg: number | null;    // actual elemental mg (null if not stated)
}

export interface ProductImport {
  brand: string;
  product_name: string;
  compound: string;               // canonical compound for library matching
  serving_size: string;
  supplement_facts: SupplementFact[];
  suggested_dose: string;         // "500 mg"
  suggested_label: string;        // "Magnesium Caps (Life Extension) 500 mg"
}

export type ImportResult =
  | { ok: true; data: ProductImport }
  | { ok: false; error: string };

const EXTRACT_PROMPT = `You are a supplement facts extractor. Given the HTML text from a supplement product page, extract the product details from the Supplement Facts panel and product title.

Return ONLY valid JSON (no markdown, no code fences):
{
  "brand": "Life Extension",
  "product_name": "Magnesium Caps 500 mg",
  "compound": "Magnesium",
  "serving_size": "1 capsule",
  "supplement_facts": [
    {
      "nutrient": "Magnesium (as magnesium oxide)",
      "form": "magnesium oxide",
      "amount_per_serving": 500,
      "unit": "mg",
      "elemental_mg": null
    }
  ],
  "suggested_dose": "500 mg",
  "suggested_label": "Magnesium Caps (Life Extension) 500 mg"
}

Rules:
- "compound" is the canonical nutrient name (e.g. "Calcium", "Magnesium", "Vitamin D", "Iron") — not the salt form.
- "form" is the chemical form stated in parentheses (e.g. "magnesium glycinate", "calcium citrate") or null.
- "elemental_mg" is the elemental amount ONLY if the label explicitly states it separately from the compound weight. Otherwise null.
- "suggested_dose" is the primary active nutrient amount (e.g. "500 mg") as a short string.
- "suggested_label" is a concise display name combining product name and brand in parentheses.
- If multiple main nutrients (e.g. Calcium + Magnesium combo), list all in supplement_facts and set compound to the primary one.
- If extraction fails for any field, use null rather than guessing.`;

function extractJsonLd(html: string): Record<string, unknown> | null {
  const matches = [...html.matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of matches) {
    try {
      const data = JSON.parse(m[1]);
      const items: unknown[] = Array.isArray(data) ? data : [data];
      for (const item of items) {
        if (item && typeof item === "object" && (item as Record<string, unknown>)["@type"] === "Product") {
          return item as Record<string, unknown>;
        }
      }
    } catch { /* ignore malformed JSON-LD */ }
  }
  return null;
}

function extractSupplementFacts(html: string): string {
  // Find region around "Supplement Facts" in the HTML text.
  const lower = html.toLowerCase();
  const idx = lower.indexOf("supplement facts");
  if (idx < 0) return "";
  // Return ±4000 chars around that region.
  const start = Math.max(0, idx - 200);
  const end = Math.min(html.length, idx + 4000);
  // Strip HTML tags for the excerpt.
  return html.slice(start, end).replace(/<[^>]+>/g, " ").replace(/\s{2,}/g, " ").trim();
}

function buildUserContent(html: string, productUrl: string): string {
  const jsonLd = extractJsonLd(html);
  const factsText = extractSupplementFacts(html);

  const parts: string[] = [`URL: ${productUrl}`];
  if (jsonLd) {
    const { name, brand, description } = jsonLd as { name?: string; brand?: { name?: string }; description?: string };
    parts.push(`Product JSON-LD: name="${name ?? ""}" brand="${brand?.name ?? ""}" description="${(description ?? "").slice(0, 500)}"`);
  }
  if (factsText) {
    parts.push(`Supplement Facts section:\n${factsText.slice(0, 6000)}`);
  } else {
    // Fall back to full page text (truncated).
    const pageText = html.replace(/<[^>]+>/g, " ").replace(/\s{2,}/g, " ").trim();
    parts.push(`Page text (truncated):\n${pageText.slice(0, 5000)}`);
  }
  return parts.join("\n\n");
}

function coerceProductImport(parsed: unknown): ProductImport | null {
  const o = parsed as Record<string, unknown>;
  if (!o || typeof o !== "object") return null;
  const brand = typeof o.brand === "string" ? o.brand.trim() : "";
  const product_name = typeof o.product_name === "string" ? o.product_name.trim() : "";
  const compound = typeof o.compound === "string" ? o.compound.trim() : "";
  if (!brand || !product_name || !compound) return null;

  const supplement_facts: SupplementFact[] = (Array.isArray(o.supplement_facts) ? o.supplement_facts : [])
    .filter((f): f is Record<string, unknown> => f && typeof f === "object")
    .map(f => ({
      nutrient: String(f.nutrient ?? "").trim().slice(0, 200),
      form: typeof f.form === "string" ? f.form.trim().toLowerCase().slice(0, 100) : null,
      amount_per_serving: typeof f.amount_per_serving === "number" ? f.amount_per_serving : 0,
      unit: String(f.unit ?? "mg").trim().slice(0, 20),
      elemental_mg: typeof f.elemental_mg === "number" ? f.elemental_mg : null,
    }))
    .filter(f => f.nutrient.length > 0)
    .slice(0, 20);

  return {
    brand,
    product_name,
    compound,
    serving_size: String(o.serving_size ?? "").trim().slice(0, 100) || "1 serving",
    supplement_facts,
    suggested_dose: String(o.suggested_dose ?? "").trim().slice(0, 50),
    suggested_label: String(o.suggested_label ?? product_name).trim().slice(0, 200),
  };
}

function parseLoose(raw: string): unknown | null {
  const cleaned = raw.replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through */ }
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

export async function importFromProductUrl(url: string): Promise<ImportResult> {
  if (!isLLMEnabled()) return { ok: false, error: "No LLM provider configured" };

  // Basic URL validation — only http/https.
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      return { ok: false, error: "Only HTTP/HTTPS URLs are supported" };
    }
  } catch {
    return { ok: false, error: "Invalid URL" };
  }

  let html: string;
  try {
    const resp = await fetch(parsedUrl.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; NüHealth supplement-info-bot/1.0)",
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status} from product URL` };
    html = await resp.text();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to fetch URL" };
  }

  const userContent = buildUserContent(html, url);

  let raw: string;
  try {
    raw = await callLLM(EXTRACT_PROMPT, userContent, { maxTokens: 2048 });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "LLM extraction failed" };
  }

  const parsed = parseLoose(raw);
  if (!parsed) return { ok: false, error: "Could not parse product data from page" };

  const data = coerceProductImport(parsed);
  if (!data) return { ok: false, error: "Incomplete product data extracted — please fill fields manually" };

  return { ok: true, data };
}
