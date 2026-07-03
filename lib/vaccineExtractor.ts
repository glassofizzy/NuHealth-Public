export type { VaccineDoseExtraction } from "./vaccineTypes";
import type { VaccineDoseExtraction } from "./vaccineTypes";

export const VACCINE_SYSTEM_PROMPT = `You are a medical records parser specialising in vaccination and immunization records.
Extract every administered vaccine dose from the document. The document may be a vaccination certificate,
immunization record, medical visit summary, or clinical note — any format.

For each dose return a JSON object with these exact keys:
{
  "vaccineName": "vaccine name as written in the document",
  "doseNum": dose number as integer or null if not specified,
  "date": "YYYY-MM-DD (convert any date format to ISO 8601 — e.g. 1/31/2019 becomes 2019-01-31)",
  "brand": "manufacturer or brand name or null",
  "lotNumber": "lot/batch number or null",
  "provider": "administering provider, clinic, or nurse name, or null",
  "site": "injection site e.g. left deltoid, right arm, or null",
  "confidence": 0.0-1.0
}

Look for sections labelled Immunizations, Vaccinations, Administered, or similar.
Each vaccine listing is one dose record. Convert all dates to YYYY-MM-DD format.
IMPORTANT: Do NOT include patient name, date of birth, ID numbers, or any other patient identifiers.
Return ONLY a JSON array of dose objects, nothing else. If no doses found return [].`;

function fuzzyMatchVaccine(name: string, knownNames: string[]): string | null {
  const lower = name.toLowerCase();
  for (const known of knownNames) {
    if (known.toLowerCase().includes(lower) || lower.includes(known.toLowerCase())) {
      return known;
    }
  }
  return null;
}

const VACCINE_ALIASES: Record<string, string> = {
  influenza: "flu", "flu shot": "flu", "influenza a/b": "flu",
  "hepatitis b": "hepb", hepb: "hepb", "hep b": "hepb",
  "hepatitis a": "hepa", hepa: "hepa", "hep a": "hepa",
  covid: "covid", "covid-19": "covid", "covid19": "covid", sars: "covid",
  mmr: "mmr", "measles mumps rubella": "mmr",
  varicella: "var", chickenpox: "var", vzv: "var",
  hpv: "hpv", "human papillomavirus": "hpv", "gardasil": "hpv", "cervarix": "hpv",
  pneumococcal: "pcv", "prevnar": "pcv", ppsv: "pcv", "pneumovax": "pcv",
  "tdap": "tdap", tetanus: "tdap", diphtheria: "tdap", pertussis: "tdap", "boostrix": "tdap",
  shingles: "zoster", "herpes zoster": "zoster", shingrix: "zoster", "zostavax": "zoster",
  typhoid: "typhoid", "typhoid fever": "typhoid", typherix: "typhoid", vivotif: "typhoid",
  "salmonella typhi": "typhoid", "vi polysaccharide": "typhoid", vips: "typhoid", ty21a: "typhoid",
};

function resolveVaccineId(name: string, knownVaccineNames: string[]): string | null {
  const lower = name.toLowerCase().trim();
  // Direct alias lookup
  for (const [alias, id] of Object.entries(VACCINE_ALIASES)) {
    if (lower.includes(alias)) return id;
  }
  // Fuzzy match against catalog names
  const matched = fuzzyMatchVaccine(lower, knownVaccineNames);
  return matched ?? null;
}

function inferFlagged(dose: Omit<VaccineDoseExtraction, "flagged">): string[] {
  const flagged: string[] = [];
  if (!dose.date) flagged.push("date");
  if (!dose.vaccineName) flagged.push("vaccineName");
  if (dose.confidence < 0.7) flagged.push("confidence");
  return flagged;
}

/**
 * Map a parsed LLM response (array of dose objects) into validated VaccineDoseExtraction[].
 * Used as the `coerce` step of the shared extractStructured pipeline. The shared pipeline
 * owns the vision call, JSON parsing, and the PII consent gate.
 */
export function mapVaccineDoses(parsed: unknown, knownVaccineNames: string[]): VaccineDoseExtraction[] {
  if (!Array.isArray(parsed)) return [];

  return (parsed as Record<string, unknown>[]).map(item => {
    const vaccineName = String(item.vaccineName ?? "");
    const vaccineId = resolveVaccineId(vaccineName, knownVaccineNames);
    const partial: Omit<VaccineDoseExtraction, "flagged"> = {
      vaccineName,
      vaccineId,
      doseNum: typeof item.doseNum === "number" ? item.doseNum : null,
      date: typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : null,
      brand: typeof item.brand === "string" ? item.brand : null,
      lotNumber: typeof item.lotNumber === "string" ? item.lotNumber : null,
      provider: typeof item.provider === "string" ? item.provider : null,
      site: typeof item.site === "string" ? item.site : null,
      confidence: typeof item.confidence === "number" ? item.confidence : 0.5,
    };
    return { ...partial, flagged: inferFlagged(partial) };
  });
}
