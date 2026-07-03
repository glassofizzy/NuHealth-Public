import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function DataAiIndexPage() {
  redirect("/settings/data-ai/data");
}
