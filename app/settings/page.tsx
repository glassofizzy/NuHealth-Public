import { redirect } from "next/navigation";
import { getSettingsTabPath, DEFAULT_SETTINGS_TAB } from "./settingsTabs";

export const dynamic = "force-dynamic";

export default function SettingsPage() {
  redirect(getSettingsTabPath(DEFAULT_SETTINGS_TAB));
}
