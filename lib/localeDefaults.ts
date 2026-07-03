import { getUserProfile } from "./db";

export type LatitudeBand = "tropical" | "subtropical" | "temperate" | "subpolar";

/**
 * Default ISO-3166-1 alpha-2 → latitude band mapping. Used as a relevance filter:
 * climate-dependent insights (e.g. a Vitamin D "winter dip") only make sense for
 * temperate/subpolar users and are suppressed for tropical ones. The Settings
 * profile picker can override the derived band explicitly.
 */
export const COUNTRY_TO_LATITUDE_BAND: Record<string, LatitudeBand> = {
  SG: "tropical", MY: "tropical", ID: "tropical", PH: "tropical", TH: "tropical",
  VN: "tropical", BR: "tropical", NG: "tropical", KE: "tropical", IN: "subtropical",
  US: "temperate", GB: "temperate", NZ: "temperate", JP: "temperate", KR: "temperate",
  DE: "temperate", FR: "temperate", IT: "temperate", ES: "subtropical", AU: "subtropical",
  CA: "subpolar", SE: "subpolar", NO: "subpolar", FI: "subpolar",
};

export function deriveLatitudeBand(countryCode: string | null | undefined): LatitudeBand | null {
  if (!countryCode) return null;
  return COUNTRY_TO_LATITUDE_BAND[countryCode.toUpperCase()] ?? null;
}

export interface UserLocale {
  countryCode: string | null;
  latitudeBand: LatitudeBand | null;
}

/**
 * Resolves the user's locale. An explicit latitude_band on the profile wins;
 * otherwise it is derived from country_code via the default map.
 */
export function getUserLocale(): UserLocale {
  const p = getUserProfile();
  const countryCode = p?.country_code ?? null;
  const latitudeBand = (p?.latitude_band as LatitudeBand | null) ?? deriveLatitudeBand(countryCode);
  return { countryCode, latitudeBand };
}
