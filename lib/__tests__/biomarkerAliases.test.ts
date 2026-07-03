import { describe, it, expect } from "vitest";
import { BIOMARKER_ALIASES, normalizeBiomarkerName, aliasKeyCandidates } from "../biomarkerAliases";

/** Resolve a raw name through the same candidate order the reports/suggest routes use. */
function resolveViaCandidates(rawName: string): string | undefined {
  for (const key of aliasKeyCandidates(rawName)) {
    const id = BIOMARKER_ALIASES[key];
    if (id) return id;
  }
  return undefined;
}

describe("BIOMARKER_ALIASES — structural invariants", () => {
  it("all alias keys are lowercase (caller normalises with .toLowerCase() once)", () => {
    for (const key of Object.keys(BIOMARKER_ALIASES))
      expect(key, `key "${key}"`).toBe(key.toLowerCase());
  });
  it("all alias values are non-empty strings", () => {
    for (const [alias, id] of Object.entries(BIOMARKER_ALIASES)) {
      expect(typeof id, `alias "${alias}"`).toBe("string");
      expect(id.length, `alias "${alias}"`).toBeGreaterThan(0);
    }
  });
  it("returns undefined for unknown biomarker", () =>
    expect(BIOMARKER_ALIASES["some completely unknown test"]).toBeUndefined());
});

describe("BIOMARKER_ALIASES — hormone naming standard", () => {
  it("'Luteinising Hormone' (British) → lh",       () => expect(BIOMARKER_ALIASES["luteinising hormone"]).toBe("lh"));
  it("'Luteinizing Hormone' (American) → lh",      () => expect(BIOMARKER_ALIASES["luteinizing hormone"]).toBe("lh"));
  it("'Luteinising Hormone (LH)' (standard) → lh", () => expect(BIOMARKER_ALIASES["luteinising hormone (lh)"]).toBe("lh"));
  it("'LH' (shorthand) → lh",                      () => expect(BIOMARKER_ALIASES["lh"]).toBe("lh"));
  it("'Follicular Stimulating Hormone' → fsh",      () => expect(BIOMARKER_ALIASES["follicular stimulating hormone"]).toBe("fsh"));
  it("'Follicle-Stimulating Hormone' → fsh",        () => expect(BIOMARKER_ALIASES["follicle-stimulating hormone"]).toBe("fsh"));
  it("'Follicle Stimulating Hormone (FSH)' → fsh",  () => expect(BIOMARKER_ALIASES["follicle stimulating hormone (fsh)"]).toBe("fsh"));
  it("'Estradiol' → e2",                            () => expect(BIOMARKER_ALIASES["estradiol"]).toBe("e2"));
  it("'Estradiol (E2)' → e2",                       () => expect(BIOMARKER_ALIASES["estradiol (e2)"]).toBe("e2"));
  it("'Oestradiol' (British) → e2",                 () => expect(BIOMARKER_ALIASES["oestradiol"]).toBe("e2"));
  it("'SGPT' (legacy ALT name) → alt",              () => expect(BIOMARKER_ALIASES["sgpt"]).toBe("alt"));
  it("'SGOT' (legacy AST name) → ast",              () => expect(BIOMARKER_ALIASES["sgot"]).toBe("ast"));
  it("'Haemoglobin' (British) → hgb",               () => expect(BIOMARKER_ALIASES["haemoglobin"]).toBe("hgb"));
  it("'Haematocrit' (British) → hct",               () => expect(BIOMARKER_ALIASES["haematocrit"]).toBe("hct"));
  it("'PCV' (packed cell volume = haematocrit) → hct", () => expect(BIOMARKER_ALIASES["pcv"]).toBe("hct"));
  it("'BUN' → urea",                                () => expect(BIOMARKER_ALIASES["bun"]).toBe("urea"));
  it("'25(OH)D' → vd",                              () => expect(BIOMARKER_ALIASES["25(oh)d"]).toBe("vd"));
  it("'HOMA-IR' → homa",                            () => expect(BIOMARKER_ALIASES["homa-ir"]).toBe("homa"));
  it("'LDL-C' → ldl",                               () => expect(BIOMARKER_ALIASES["ldl-c"]).toBe("ldl"));
  it("'Triglycerides' → trig",                      () => expect(BIOMARKER_ALIASES["triglycerides"]).toBe("trig"));
  it("'Transferrin Saturation' → isat",             () => expect(BIOMARKER_ALIASES["transferrin saturation"]).toBe("isat"));
  it("'A/G Ratio' → agr",                           () => expect(BIOMARKER_ALIASES["a/g ratio"]).toBe("agr"));
  it("'FIB-4' → fib4",                              () => expect(BIOMARKER_ALIASES["fib-4"]).toBe("fib4"));
  it("'Thyrotropin' → tsh",                         () => expect(BIOMARKER_ALIASES["thyrotropin"]).toBe("tsh"));
  it("'Lp(a)' → lpa",                               () => expect(BIOMARKER_ALIASES["lp(a)"]).toBe("lpa"));
});

describe("BIOMARKER_ALIASES — ⚠ critical cross-biomarker edge cases", () => {
  // WBC percentage vs absolute — pdfParser outputs "Neutrophils %" (with space)
  it("'Neutrophils %' → neut_pct (NOT neut)",  () => expect(BIOMARKER_ALIASES["neutrophils %"]).toBe("neut_pct"));
  it("'Neutrophils' → neut (NOT neut_pct)",    () => expect(BIOMARKER_ALIASES["neutrophils"]).toBe("neut"));
  it("'Lymphocytes %' → lymph_pct",            () => expect(BIOMARKER_ALIASES["lymphocytes %"]).toBe("lymph_pct"));
  it("'Lymphocytes' → lymph (NOT lymph_pct)",  () => expect(BIOMARKER_ALIASES["lymphocytes"]).toBe("lymph"));
  it("'Monocytes %' → mono_pct (NOT mono)",    () => expect(BIOMARKER_ALIASES["monocytes %"]).toBe("mono_pct"));
  it("'Eosinophils %' → eosi_pct",             () => expect(BIOMARKER_ALIASES["eosinophils %"]).toBe("eosi_pct"));
  it("'Basophils %' → baso_pct",               () => expect(BIOMARKER_ALIASES["basophils %"]).toBe("baso_pct"));

  // eGFR variants — pdfParser dedup renames second eGFR to "eGFR (Cystatin C)"
  it("'egfr (cystatin c)' → egfrc (NOT egfr)", () => expect(BIOMARKER_ALIASES["egfr (cystatin c)"]).toBe("egfrc"));
  it("'egfr (ckd-epi)' → egfr (NOT egfrc)",   () => expect(BIOMARKER_ALIASES["egfr (ckd-epi)"]).toBe("egfr"));
  it("'egfr' → egfr",                          () => expect(BIOMARKER_ALIASES["egfr"]).toBe("egfr"));
  it("'cystatin c' → cysc (not egfrc)",        () => expect(BIOMARKER_ALIASES["cystatin c"]).toBe("cysc"));

  // Calcium variants
  it("'corrected calcium' → cca (NOT ca)",     () => expect(BIOMARKER_ALIASES["corrected calcium"]).toBe("cca"));
  it("'calcium' → ca (NOT cca)",               () => expect(BIOMARKER_ALIASES["calcium"]).toBe("ca"));
  it("'adjusted calcium' → cca",               () => expect(BIOMARKER_ALIASES["adjusted calcium"]).toBe("cca"));

  // Urine vs blood — critical: urine markers must NOT map to blood biomarker IDs
  it("'urine wbc' → uwbc_u (NOT wbc)",         () => expect(BIOMARKER_ALIASES["urine wbc"]).toBe("uwbc_u"));
  it("'wbc' → wbc (blood, NOT uwbc_u)",        () => expect(BIOMARKER_ALIASES["wbc"]).toBe("wbc"));
  it("'urine rbc' → urbc_u (NOT rbc)",         () => expect(BIOMARKER_ALIASES["urine rbc"]).toBe("urbc_u"));
  it("'rbc' → rbc (blood, NOT urbc_u)",        () => expect(BIOMARKER_ALIASES["rbc"]).toBe("rbc"));
});

describe("normalizeBiomarkerName", () => {
  it("lowercases, trims, and collapses internal whitespace", () =>
    expect(normalizeBiomarkerName("  Hepatitis  C   Antibody ")).toBe("hepatitis c antibody"));
});

describe("aliasKeyCandidates — parenthetical-abbreviation resolution (dup prevention)", () => {
  it("emits the full name first", () =>
    expect(aliasKeyCandidates("Hepatitis C Antibody (Anti-HCV)")[0]).toBe("hepatitis c antibody (anti-hcv)"));

  it("also emits the parenthetical content (the abbreviation) as a candidate", () =>
    expect(aliasKeyCandidates("Hepatitis C Antibody (Anti-HCV)")).toContain("anti-hcv"));

  it("does NOT emit the parenthetical-stripped core (avoids Free/Total collisions)", () =>
    expect(aliasKeyCandidates("Testosterone (Free)")).not.toContain("testosterone"));

  it("emits only the full name when there is no parenthetical", () =>
    expect(aliasKeyCandidates("Neutrophils %")).toEqual(["neutrophils %"]));

  // The actual regression: this exact raw name spawned a duplicate HCV Ab marker because
  // its full string isn't an exact alias key. Via the abbreviation candidate it now resolves.
  it("'Hepatitis C Antibody (Anti-HCV)' resolves to the existing HCV Ab marker", () =>
    expect(resolveViaCandidates("Hepatitis C Antibody (Anti-HCV)"))
      .toBe("c706e811-e0b2-40cf-bd26-8584654fd06a"));

  it("'Estradiol (E2)' still resolves to e2 via the full-name key", () =>
    expect(resolveViaCandidates("Estradiol (E2)")).toBe("e2"));

  // Safety: a parenthetical *qualifier* (not an abbreviation) must NOT resolve to the base
  // marker — "free" isn't a curated alias, so this correctly stays unresolved (→ new marker).
  it("'Testosterone (Free)' does NOT resolve to Total Testosterone", () =>
    expect(resolveViaCandidates("Testosterone (Free)")).toBeUndefined());
});
