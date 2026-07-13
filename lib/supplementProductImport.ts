import "server-only";
import { callLLM, callLLMVision, isLLMEnabled } from "./aiProvider";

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

/** Which tier produced the data. `page` = direct fetch (highest fidelity); the rest are fallbacks
 *  the user should glance at before saving. */
export type ImportSource = "page" | "url_context" | "image";

export type ImportResult =
  | { ok: true; data: ProductImport; source: ImportSource; needsVerify: boolean }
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

// url_context variant: the model is given a URL (not HTML) and fetches it on Google's infra —
// bypasses site WAFs that block our datacenter fetch. Same output schema as EXTRACT_PROMPT.
const EXTRACT_PROMPT_URL = EXTRACT_PROMPT.replace(
  "Given the HTML text from a supplement product page",
  "You are given a supplement product page URL. Fetch it and",
);

// Vision variant: extract from a photo of the Supplement Facts label. brand/product_name may be
// absent from the back label — return null for those; the caller fills them from the URL slug.
const VISION_EXTRACT_PROMPT = EXTRACT_PROMPT.replace(
  "Given the HTML text from a supplement product page, extract the product details from the Supplement Facts panel and product title.",
  "Given a photo of a supplement label, extract the Supplement Facts panel. If brand or product name is not visible, return null for them.",
);

const BROWSER_HEADERS: Record<string, string> = {
  // A real Chrome UA + the headers a browser sends. The old self-identifying bot UA was 400'd by WAFs.
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Upgrade-Insecure-Requests": "1",
};

/** Best-effort brand + product name from an iHerb/Amazon-style slug, e.g.
 *  `/pr/tru-niagen-nicotinamide-riboside-chloride-120-vegetarian-capsules-150-mg-per-capsule/125877`.
 *  Used to fill brand/product_name for the image path where the back label omits them. */
function deriveSlugName(u: URL): { brand: string; product_name: string } {
  const seg = u.pathname.split("/").filter(Boolean);
  const prIdx = seg.indexOf("pr");
  const slug = (prIdx >= 0 && seg[prIdx + 1]) ? seg[prIdx + 1] : (seg.find(s => s.includes("-")) ?? "");
  const cleaned = slug
    .replace(/-/g, " ")
    .replace(/\b\d+\s*(mg|mcg|iu|g|ct|count|capsules?|caps?|tablets?|softgels?|servings?|per|vegetarian|vegan)\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  const title = cleaned.split(" ").filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return { brand: title.split(" ").slice(0, 2).join(" "), product_name: title };
}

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

/** Fill brand/product_name from the URL slug when the model left them blank (image/label path). */
function withSlugFallback(parsed: unknown, u: URL): Record<string, unknown> {
  const o = (parsed && typeof parsed === "object") ? { ...(parsed as Record<string, unknown>) } : {};
  if (!o.brand || !o.product_name) {
    const slug = deriveSlugName(u);
    if (!o.brand) o.brand = slug.brand;
    if (!o.product_name) o.product_name = slug.product_name;
  }
  return o;
}

/**
 * Import supplement facts from a product URL.
 *
 * Tiers (all free, no proxy): (1) direct fetch with real browser headers → JSON-LD + facts panel;
 * (2) Gemini url_context — Google fetches the page, bypassing the site WAF (primary for iHerb/Amazon).
 * If both miss, the caller shows a soft on-page prompt; pass `opts.imageUrl` (a back-label photo the
 * user supplies) to run (3) single-image vision extraction.
 */
export async function importFromProductUrl(url: string, opts?: { imageUrl?: string }): Promise<ImportResult> {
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

  // Manual path: the user supplied a back-label image URL → vision extraction (Tier 3).
  if (opts?.imageUrl) {
    const viaImage = await extractViaImage(opts.imageUrl, parsedUrl);
    if (viaImage) return { ok: true, data: viaImage, source: "image", needsVerify: true };
    return { ok: false, error: "Could not read Supplement Facts from that image" };
  }

  // Tier 1 — direct fetch with real browser headers.
  let html: string | null = null;
  try {
    const resp = await fetch(parsedUrl.toString(), { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(15_000) });
    if (resp.ok) html = await resp.text();
  } catch { /* blocked / network — fall through to url_context */ }

  if (html) {
    const data = await extractViaText(EXTRACT_PROMPT, buildUserContent(html, url), parsedUrl, false);
    if (data) return { ok: true, data, source: "page", needsVerify: false };
  }

  // Tier 2 — url_context: Google fetches the page server-side (bypasses the WAF).
  const viaUrlCtx = await extractViaText(EXTRACT_PROMPT_URL, url, parsedUrl, true);
  if (viaUrlCtx) return { ok: true, data: viaUrlCtx, source: "url_context", needsVerify: true };

  return { ok: false, error: "Couldn't auto-read this product page. Paste the back-label image URL or upload a photo of the Supplement Facts label." };
}

/** Text-extraction tier (direct HTML or url_context). Returns null on any failure so the caller falls through. */
async function extractViaText(prompt: string, content: string, u: URL, useUrlContext: boolean): Promise<ProductImport | null> {
  try {
    const raw = await callLLM(prompt, content, { jsonMode: true, maxTokens: 4096, ...(useUrlContext && { useUrlContext: true }) });
    const parsed = parseLoose(raw);
    if (!parsed) return null;
    return coerceProductImport(withSlugFallback(parsed, u));
  } catch {
    return null;
  }
}

/** Vision tier: fetch the label image and OCR the Supplement Facts panel. */
async function extractViaImage(imageUrl: string, u: URL): Promise<ProductImport | null> {
  try {
    const resp = await fetch(imageUrl, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!resp.ok) return null;
    const ct = resp.headers.get("content-type") ?? "";
    const mimeType = /png/i.test(ct) ? "image/png" : /webp/i.test(ct) ? "image/webp" : "image/jpeg";
    const base64 = Buffer.from(await resp.arrayBuffer()).toString("base64");
    const raw = await callLLMVision(base64, mimeType, VISION_EXTRACT_PROMPT);
    if (!raw) return null;
    const parsed = parseLoose(raw);
    if (!parsed) return null;
    return coerceProductImport(withSlugFallback(parsed, u));
  } catch {
    return null;
  }
}
