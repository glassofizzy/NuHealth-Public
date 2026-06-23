import { redirect } from "next/navigation";
import { getTopLevelEvents } from "@/lib/db";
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
    redirect("/upload");
  }

  const activeTab = normalizeSettingsTab(slug);
  if (!activeTab) {
    redirect(getSettingsTabPath(DEFAULT_SETTINGS_TAB));
  }

  const canonicalPath = getSettingsTabPath(activeTab);
  if (canonicalPath !== `/settings/${slug}`) {
    redirect(canonicalPath);
  }

  const lifeEvents = getTopLevelEvents();
  return <SettingsClient activeTab={activeTab} lifeEvents={lifeEvents} />;
}
