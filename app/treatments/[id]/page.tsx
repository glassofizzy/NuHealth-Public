import { getUserProfile } from "@/lib/db";
import TreatmentsClient from "../TreatmentsClient";

export default async function TreatmentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const profile = getUserProfile();
  return <TreatmentsClient initialDetailId={id} profile={profile} />;
}
