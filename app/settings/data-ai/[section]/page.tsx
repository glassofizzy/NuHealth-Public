import { redirect } from "next/navigation";
import SettingsClient from "../../SettingsClient";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ section: string }>;
};

const DATA_AI_SECTIONS = new Set(["data", "ai", "traces"]);

export default async function DataAiSectionPage({ params }: Props) {
  const { section } = await params;
  if (!DATA_AI_SECTIONS.has(section)) {
    redirect("/settings/data-ai/data");
  }

  return (
    <SettingsClient
      activeTab="data-ai"
      dataAiSection={section as "data" | "ai" | "traces"}
    />
  );
}
