export const SETTINGS_TABS = [
  { id: "health-profile", label: "Health profile", href: "/settings/health-profile" },
  // "Life events" retired in C5 — fertility lives on /ivf (ivf_cycles), conditions/
  // infections in Health Chapters, interventions in Treatments. Stale URLs
  // (/settings/life-events, /settings/events) fall through normalizeSettingsTab
  // → null → [tab]/page.tsx redirects to the default tab.
  { id: "library", label: "Library", href: "/settings/library/biomarkers" },
  // Upload / paste / manual entry + the processed-report list. Folded out of the
  // top nav's "Documents" tab into Settings.
  { id: "documents", label: "Documents", href: "/settings/documents" },
  // System / developer tools grouped under one tab (Data & recovery + AI prompts + Traces).
  { id: "data-ai", label: "Data & AI", href: "/settings/data-ai/data" },
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

export const DEFAULT_SETTINGS_TAB: SettingsTabId = "health-profile";

const TAB_BY_ID = Object.fromEntries(SETTINGS_TABS.map(tab => [tab.id, tab])) as Record<SettingsTabId, (typeof SETTINGS_TABS)[number]>;

const SETTINGS_TAB_ALIASES: Record<string, SettingsTabId> = {
  // Legacy: "My profile" and "Health context" merged into one "Health profile" tab.
  // These aliases keep old bookmarks/links working — [tab]/page.tsx redirects them
  // to the canonical /settings/health-profile.
  profile: "health-profile",
  "health-context": "health-profile",
  context: "health-profile",
  health: "health-profile",
  // Legacy: "Data & recovery", "AI", and "Traces" merged into the "Data & AI" tab.
  // [tab]/page.tsx redirects these to the matching /settings/data-ai/<section>.
  "data-recovery": "data-ai",
  data: "data-ai",
  recovery: "data-ai",
  ai: "data-ai",
  traces: "data-ai",
  // Legacy: the standalone Vaccines tab is now a Library sub-section. The
  // [tab]/page.tsx handler redirects /settings/vaccines → /settings/library/vaccines.
  vaccines: "library",
  // The top-nav "Documents" tab (→ /upload) folded into Settings → Documents.
  upload: "documents",
};

export function normalizeSettingsTab(slug: string | null | undefined): SettingsTabId | null {
  if (!slug) return DEFAULT_SETTINGS_TAB;
  const normalized = slug.toLowerCase();
  if (normalized in TAB_BY_ID) return normalized as SettingsTabId;
  return SETTINGS_TAB_ALIASES[normalized] ?? null;
}

export function getSettingsTabPath(tab: SettingsTabId) {
  return TAB_BY_ID[tab].href;
}
