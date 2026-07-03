import { redirect } from "next/navigation";
import SettingsClient from "../SettingsClient";
import { DEFAULT_SETTINGS_TAB, getSettingsTabPath, normalizeSettingsTab } from "../settingsTabs";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ tab: string }>;
};

const UPLOAD_ALIASES = new Set(["manual", "add-result", "add-results"]);

export default async function SettingsTabPage({ params }: Props) {
  const { tab: slug } = await params;

  if (UPLOAD_ALIASES.has(slug)) {
    redirect("/settings/documents");
  }

  // Legacy: the standalone Vaccines tab now lives under the Library section.
  if (slug === "vaccines") {
    redirect("/settings/library/vaccines");
  }

  // Legacy: "Data & recovery", "AI", and "Traces" merged into the "Data & AI" tab.
  // Redirect old links to the matching sub-section, preserving deep links.
  const DATA_AI_REDIRECTS: Record<string, string> = {
    "data-recovery": "/settings/data-ai/data",
    data: "/settings/data-ai/data",
    recovery: "/settings/data-ai/data",
    ai: "/settings/data-ai/ai",
    traces: "/settings/data-ai/traces",
  };
  if (DATA_AI_REDIRECTS[slug]) {
    redirect(DATA_AI_REDIRECTS[slug]);
  }

  const activeTab = normalizeSettingsTab(slug);
  if (!activeTab) {
    redirect(getSettingsTabPath(DEFAULT_SETTINGS_TAB));
  }

  const canonicalPath = getSettingsTabPath(activeTab);
  if (canonicalPath !== `/settings/${slug}`) {
    redirect(canonicalPath);
  }

  return <SettingsClient activeTab={activeTab} />;
}
