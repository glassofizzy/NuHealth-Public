import { redirect } from "next/navigation";
import SettingsClient from "../../SettingsClient";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ section: string }>;
};

const LIBRARY_SECTIONS = new Set(["biomarkers", "vaccines", "treatments", "nutrition", "procedures"]);

export default async function LibrarySectionPage({ params }: Props) {
  const { section } = await params;
  if (!LIBRARY_SECTIONS.has(section)) {
    redirect("/settings/library/biomarkers");
  }

  return (
    <SettingsClient
      activeTab="library"
      librarySection={section as "biomarkers" | "vaccines" | "treatments" | "nutrition" | "procedures"}
    />
  );
}
