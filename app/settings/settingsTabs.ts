export const SETTINGS_TABS = [
  { id: "profile", label: "My profile", href: "/settings/profile" },
  { id: "health-context", label: "Health context", href: "/settings/health-context" },
  { id: "life-events", label: "Life events", href: "/settings/life-events" },
  { id: "data-recovery", label: "Data & recovery", href: "/settings/data-recovery" },
  { id: "library", label: "Library", href: "/settings/library" },
  { id: "ai", label: "AI", href: "/settings/ai" },
  { id: "traces", label: "Traces", href: "/settings/traces" },
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

export const DEFAULT_SETTINGS_TAB: SettingsTabId = "profile";

const TAB_BY_ID = Object.fromEntries(SETTINGS_TABS.map(tab => [tab.id, tab])) as Record<SettingsTabId, (typeof SETTINGS_TABS)[number]>;

const SETTINGS_TAB_ALIASES: Record<string, SettingsTabId> = {
  context: "health-context",
  health: "health-context",
  events: "life-events",
  data: "data-recovery",
  recovery: "data-recovery",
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
